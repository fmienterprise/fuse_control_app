import { Injectable, Logger } from '@nestjs/common';
import { createDecipheriv, randomBytes, randomInt } from 'node:crypto';
import {
  IShippingPort,
  PickupCodeContext,
  ShalomCustomerIdentity,
  ShippingAgency,
  ShippingQuoteInput,
  ShippingQuoteResult,
  CreateShipmentInput,
  CreateShipmentResult,
} from '../../ports/shipping.port';
import { ShalomHttpClient, ShalomApiResponse, ShalomSession } from './shalom-http.client';
import {
  resolveSenderIdentity,
  senderConfigErrorMessage,
} from '../../config/fuse-sender-identity';
import {
  isHonestQuoteError,
  missingQuoteDimensions,
  quoteMissingDimensionsError,
  quoteUnavailableError,
} from '../honest-quote.errors';

export { ShalomHttpClient, ShalomApiResponse, ShalomSession } from './shalom-http.client';

/**
 * S36-PHONE — Normaliza celulares de Perú a 9 dígitos sin prefijo +51/51 ni
 * caracteres no numéricos (Shalom exige 9 dígitos comenzando en 9).
 */
export function normalizePeruMobilePhone(raw: string | null | undefined): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('519')) {
    return digits.slice(2);
  }
  if (digits.length === 10 && digits.startsWith('09')) {
    return digits.slice(1);
  }
  return digits;
}

/**
 * Default sworn declaration option accepted by Shalom Pro (`pro.shalom.pe`)
 * when neither sender nor receiver uses an 11-digit RUC.
 */
export const SHALOM_DEFAULT_SWORN_DECLARATION = 'Ropa (Uso personal)';

/**
 * Resolves `declaracion_jurada` for `/envia_ya/service_order/save`.
 * Shalom Pro requires a non-empty sworn declaration whenever neither the sender
 * nor the receiver has an 11-digit RUC; otherwise it expects an empty string.
 */
export function resolveShalomSwornDeclaration(
  senderDocument: string,
  receiverDocument: string,
): string {
  const senderDoc = String(senderDocument ?? '').trim();
  const receiverDoc = String(receiverDocument ?? '').trim();
  if (senderDoc.length !== 11 && receiverDoc.length !== 11) {
    return SHALOM_DEFAULT_SWORN_DECLARATION;
  }
  return '';
}

/**
 * Regla de PIN Shalom (revisión técnica externa): todo PIN/securityCode que
 * GENERA el adaptador debe ser de 4 dígitos, no todos iguales, no consecutivo
 * (asc/desc) y no un año 1900-2100.
 */
export function isValidShalomPin(pin: unknown): boolean {
  const s = String(pin ?? '');
  if (!/^\d{4}$/.test(s)) return false;
  if (new Set(s).size === 1) return false; // todos iguales: 1111
  const d = s.split('').map(Number);
  const asc = d[1] === d[0] + 1 && d[2] === d[1] + 1 && d[3] === d[2] + 1; // 1234
  const desc = d[1] === d[0] - 1 && d[2] === d[1] - 1 && d[3] === d[2] - 1; // 4321
  if (asc || desc) return false;
  const n = Number(s);
  if (n >= 1900 && n <= 2100) return false; // año
  return true;
}

/** Genera un PIN aleatorio que SIEMPRE cumple la regla. */
export function generateShalomPin(): string {
  for (let i = 0; i < 256; i++) {
    const pin = String(randomInt(0, 10000)).padStart(4, '0');
    if (isValidShalomPin(pin)) return pin;
  }
  // Fallback determinista válido (no repetido, no consecutivo, no año)
  return '4827';
}

/**
 * PIN de origen → PIN que se envía al portal: si el de origen no cumple la
 * regla se regenera (nunca se envía un PIN inválido); si no hay, no se genera
 * nada (comportamiento existente intacto).
 */
function resolveShalomPin(pin?: string | null): string | undefined {
  if (pin === undefined || pin === null || String(pin).trim() === '') return undefined;
  const s = String(pin).trim();
  return isValidShalomPin(s) ? s : generateShalomPin();
}

/**
 * T18d — descripción de FORMA de una respuesta del portal (claves + tipos).
 * Los strings quedan como `str(n)` y los números como `num`: los logs de
 * diagnóstico jamás volcarán datos personales, cookies ni tokens.
 */
export function describeShape(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return String(value);
  if (Array.isArray(value)) {
    return {
      type: 'array',
      length: value.length,
      first: value.length > 0 ? describeShape(value[0], depth + 1) : null,
    };
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = depth >= 4 ? typeof v : describeShape(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string') return `str(${value.length})`;
  if (typeof value === 'number') return 'num';
  if (typeof value === 'boolean') return 'bool';
  return typeof value;
}

/**
 * T18d — el portal envuelve TODAS las respuestas en {success, message,
 * data:{…}} y a veces con DOS capas (captura en vivo: recipients/search →
 * data.data.uuid; products → data.data[…]). Desenvuelve hasta el objeto de
 * negocio (máx. 4 capas). Compatibles con la forma simple de una sola capa.
 */
export function unwrapData(value: any): any {
  let v = value;
  for (let i = 0; i < 4; i++) {
    if (
      v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      'success' in v &&
      'data' in v &&
      v.data &&
      typeof v.data === 'object'
    ) {
      v = v.data;
    } else {
      break;
    }
  }
  return v;
}

/** Búsqueda recursiva de un campo por nombre (p. ej. guia/codigo) en la forma real. */
export function findFieldBy(value: any, re: RegExp, depth = 0): any {
  if (!value || typeof value !== 'object' || depth > 5) return undefined;
  for (const [k, v] of Object.entries(value)) {
    if (re.test(k) && (typeof v === 'string' || typeof v === 'number')) return v;
  }
  for (const v of Object.values(value)) {
    const hit = findFieldBy(v, re, depth + 1);
    if (hit !== undefined && hit !== null && hit !== '') return hit;
  }
  return undefined;
}

/**
 * T26 (S22) — Descifra la respuesta `{ encrypted: true, data: base64 }` de
 * `https://shalom.com.pe/api/v1/web/rastrea/estados`.
 * Formato real del portal web: AES-256-CBC con clave de 32 bytes (Base64 en
 * `X-Session-Key`), IV en los primeros 16 bytes del payload Base64 y padding PKCS7.
 */
export function decryptShalomRastreaPayload(
  encryptedBase64: string,
  sessionKeyBase64: string,
): unknown {
  const key = Buffer.from(String(sessionKeyBase64 || '').trim(), 'base64');
  if (key.length !== 32) {
    throw new Error('SHALOM_RASTREA_INVALID_KEY: sessionKey must decode to 32 bytes');
  }
  const raw = Buffer.from(String(encryptedBase64 || '').trim(), 'base64');
  if (raw.length <= 16) {
    throw new Error('SHALOM_RASTREA_INVALID_PAYLOAD: encrypted payload is too short');
  }
  const iv = raw.subarray(0, 16);
  const ciphertext = raw.subarray(16);
  const decipher = createDecipheriv('aes-256-cbc', key, iv);
  const utf8 = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  try {
    return JSON.parse(utf8);
  } catch {
    return utf8;
  }
}

/**
 * Desenvuelve una respuesta de `shalom.com.pe/api/v1/web/rastrea/*`:
 * si viene cifrada `{ encrypted: true, data: "..." }`, la descifra con la clave
 * de sesión vigente; si ya viene en JSON plano, la devuelve tal cual.
 */
export function unwrapRastreaResponse(
  payload: unknown,
  sessionKeyBase64?: string | null,
): any {
  if (
    payload &&
    typeof payload === 'object' &&
    !Array.isArray(payload) &&
    (payload as Record<string, unknown>).encrypted === true &&
    typeof (payload as Record<string, unknown>).data === 'string'
  ) {
    if (!sessionKeyBase64) return null;
    return decryptShalomRastreaPayload(
      (payload as Record<string, unknown>).data as string,
      sessionKeyBase64,
    );
  }
  return payload;
}

const DEFAULT_SHALOM_RASTREA_ESTADOS_URL =
  'https://shalom.com.pe/api/v1/web/rastrea/estados';

function extractSetCookies(headers: Headers): string[] {
  const getter = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof getter === 'function') {
    return getter.call(headers).map((c) => c.split(';')[0].trim()).filter(Boolean);
  }
  const single = headers.get('set-cookie');
  if (!single) return [];
  return single
    .split(/,(?=[^ ;]+=)/)
    .map((part) => part.split(';')[0].trim())
    .filter(Boolean);
}

/**
 * T26 (S22) — Tracking autenticado contra
 * `POST https://shalom.com.pe/api/v1/web/rastrea/estados` con `{ ose_id }` y
 * credenciales de sesión desde variables de entorno o `ShalomHttpClient`
 * (nunca secretos hardcodeados). Descifra `{ encrypted: true, data }` si aplica.
 */
export async function fetchAuthenticatedRastreaEstados(
  oseId: number | string,
  options?: {
    httpClient?: { getSession?: () => ShalomSession | null } | null;
    fetchImpl?: typeof fetch;
    env?: NodeJS.ProcessEnv;
    logger?: { warn?: (msg: string) => void; error?: (msg: string) => void };
  },
): Promise<any | null> {
  const cleanOse = String(oseId ?? '').trim();
  if (!cleanOse) return null;
  const oseValue = /^\d+$/.test(cleanOse) ? Number(cleanOse) : cleanOse;

  const env = options?.env ?? process.env;
  const fetchFn = options?.fetchImpl ?? fetch;
  const logger = options?.logger;

  const rastreaUrl = (
    env.SHALOM_RASTREA_ESTADOS_URL || DEFAULT_SHALOM_RASTREA_ESTADOS_URL
  ).trim();
  const origin = new URL(rastreaUrl).origin;
  const sessionUrl = (env.SHALOM_RASTREA_SESSION_URL || `${origin}/api/local/session`).trim();

  const sessionKey =
    (env.SHALOM_RASTREA_SESSION_KEY || '').trim() || randomBytes(32).toString('base64');
  let proxyToken = (env.SHALOM_RASTREA_PROXY_TOKEN || '').trim();
  const authToken = (
    env.SHALOM_RASTREA_TOKEN ||
    env.SHALOM_WEB_AUTH_TOKEN ||
    ''
  ).trim();
  const clientSession = options?.httpClient?.getSession?.() ?? null;
  const cookieParts: string[] = [];
  const envCookie = (env.SHALOM_RASTREA_COOKIE || '').trim();
  if (envCookie) cookieParts.push(envCookie);
  if (clientSession?.sessionCookie) cookieParts.push(clientSession.sessionCookie);

  try {
    if (!proxyToken) {
      const sessionRes = await fetchFn(sessionUrl, {
        method: 'GET',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          'X-Session-Key': sessionKey,
          Origin: origin,
          Referer: `${origin}/rastrea/`,
        },
        signal: AbortSignal.timeout(15_000),
      });
      if (sessionRes.ok) {
        const sessionJson = (await sessionRes.json().catch(() => null)) as Record<
          string,
          unknown
        > | null;
        if (typeof sessionJson?.csrf === 'string' && sessionJson.csrf.trim()) {
          proxyToken = sessionJson.csrf.trim();
        }
        cookieParts.push(...extractSetCookies(sessionRes.headers));
      } else {
        logger?.warn?.(
          `[SHALOM] Handshake /api/local/session devolvió HTTP ${sessionRes.status}`,
        );
        if (!authToken && cookieParts.length === 0) {
          return null;
        }
      }
    }

    const cookieHeader = cookieParts.filter(Boolean).join('; ');
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: origin,
      Referer: `${origin}/rastrea/`,
      'X-Requested-With': 'XMLHttpRequest',
      'X-Session-Key': sessionKey,
      ...(proxyToken ? { 'X-Proxy-Token': proxyToken } : {}),
      ...(authToken ? { 'X-Auth-Token': authToken } : {}),
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...(clientSession?.xsrfToken ? { 'X-XSRF-TOKEN': clientSession.xsrfToken } : {}),
    };

    const res = await fetchFn(rastreaUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ose_id: oseValue }),
      signal: AbortSignal.timeout(20_000),
    });

    const rawJson = await res.json().catch(() => null);
    const unwrapped = rawJson ? unwrapRastreaResponse(rawJson, sessionKey) : null;

    if (!res.ok || !unwrapped || unwrapped?.success === false) {
      logger?.warn?.(
        `[SHALOM] /web/rastrea/estados OSE ${cleanOse} → HTTP ${res.status}` +
          (unwrapped?.message ? ` (${String(unwrapped.message)})` : ''),
      );
      return null;
    }

    return unwrapped;
  } catch (err: any) {
    logger?.error?.(
      `[SHALOM] Error en tracking autenticado /web/rastrea/estados: ${err?.message || err}`,
    );
    return null;
  }
}

// ---------------------------------------------------------------------------
// T21 — Paquete FUSE real y selección de categoría del catálogo /envia_ya/products.
//
// Regla de la categoría: la más pequeña cuyos límites CONTIENEN el paquete
// real (25 × 8 × 30 cm, 0.8 kg). Si ninguna lo contiene → error honesto que
// nombra el paquete vs. los límites del catálogo: JAMÁS se elige una categoría
// que el portal rechazaría («Supera las dimensiones de la categoría de la
// agencia»). Nunca hay un id fijo: el id sale del catálogo vivo del portal.
// ---------------------------------------------------------------------------

/** Paquete FUSE real (centímetros / kilogramos): 1-3 prendas. */
export const SHALOM_PACKAGE = { width: 25, height: 8, length: 30, weight: 0.8 };

export interface ShalomPackage {
  width: number;
  height: number;
  length: number;
  weight: number;
}

/** Límites de una categoría del catálogo, SIEMPRE normalizados a cm y kg. */
export interface ShalomCategoryLimits {
  widthCm: number;
  heightCm: number;
  lengthCm: number;
  weightKg: number;
}

export interface ShalomCatalogProduct {
  id: number;
  title: string;
  content?: string;
  measurements?: unknown;
}

export type ShalomProductSelection =
  | {
      product: { id: number; title: string; content?: string };
      limits: ShalomCategoryLimits | null;
      method: 'env_override' | 'smallest_containing';
    }
  | { product: null; error: string };

/** Contexto de RUTA (agencias de origen/destino) para elegir la categoría. */
export interface ShalomSelectionContext {
  /**
   * Ids de categoría que las agencias de origen/destino admiten según
   * `GET /envia_ya/service_order/restricciones-categorias` (null = sin datos:
   * no se filtra y el portal decide).
   */
  allowedIds?: number[] | null;
  /** Veredicto de las restricciones de agencia (dimensiones/peso/volumen). */
  agencyCheck?: (product: ShalomCatalogProduct, limits: ShalomCategoryLimits | null) => {
    ok: boolean;
    reason?: string;
  };
}

const SHALOM_DIM_KEYS = {
  width: ['width', 'ancho', 'w'],
  height: ['height', 'alto', 'h'],
  length: ['length', 'largo', 'longitud', 'long', 'lenght', 'l'],
  weight: ['weight', 'peso', 'kg', 'weight_kg', 'peso_kg'],
} as const;

/** Lee la primera clave presente con valor numérico finite (o string numérico). */
function readNumber(sources: unknown[], keys: readonly string[]): number | null {
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue;
    const obj = source as Record<string, unknown>;
    for (const key of keys) {
      if (!(key in obj)) continue;
      const raw = obj[key];
      const n =
        typeof raw === 'number'
          ? raw
          : typeof raw === 'string' && raw.trim() !== ''
            ? Number(raw)
            : NaN;
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

/**
 * Normaliza `measurements` de una categoría a cm/kg.
 *
 * Unidades (forma real capturada del portal: {width:0.15, height:0.1,
 * length:0.1, weight:0.25}): las dimensiones del catálogo están en METROS
 * salvo que ya vengan en cm. La regla es por categoría y usa el umbral del
 * propio portal (valida ancho ≤ 1.5 m): máximo ≤ 10 → metros (×100); > 10 →
 * ya son centímetros. Así una categoría de 1.5 m NO se lee como «1.5 cm»
 * (la regla vieja «máx < 1 → ×100» justamente rechazaba esas categorías).
 * Si falta cualquier dimensión → null: sin límites completos no se juzga
 * (cero datos inventados).
 */
export function parseShalomMeasurements(measurements: unknown): ShalomCategoryLimits | null {
  if (!measurements || typeof measurements !== 'object') return null;
  const m = measurements as Record<string, unknown>;
  const nested = [m.dimensions, m.medidas, m.size, m.tamano].filter(
    (v) => v && typeof v === 'object',
  );
  const sources = [m, ...nested];

  const width = readNumber(sources, SHALOM_DIM_KEYS.width);
  const height = readNumber(sources, SHALOM_DIM_KEYS.height);
  const length = readNumber(sources, SHALOM_DIM_KEYS.length);
  const weight = readNumber(sources, SHALOM_DIM_KEYS.weight);
  if (width === null || height === null || length === null || weight === null) return null;
  if (width <= 0 || height <= 0 || length <= 0 || weight <= 0) return null;

  const scale = Math.max(width, height, length) > 10 ? 1 : 100; // >10 ya es cm
  const weightKg = weight > 1000 ? weight / 1000 : weight; // gramos → kg

  return {
    widthCm: round(width * scale),
    heightCm: round(height * scale),
    lengthCm: round(length * scale),
    weightKg: round(weightKg),
  };
}

const round = (n: number): number => Math.round(n * 100) / 100;

/** Lista plana del catálogo sin importar el envoltorio real (1 o 2 capas). */
export function extractProductList(response: unknown): any[] {
  const res = response as any;
  const raw = unwrapData(res?.data ?? res);
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return [];
  for (const key of ['data', 'Map', 'items', 'products', 'rows']) {
    const value = (raw as Record<string, unknown>)[key];
    if (Array.isArray(value)) return value;
    if (value && typeof value === 'object') {
      for (const innerKey of ['data', 'Map', 'items', 'products']) {
        const inner = (value as Record<string, unknown>)[innerKey];
        if (Array.isArray(inner)) return inner;
      }
    }
  }
  return [];
}

function toProduct(p: ShalomCatalogProduct): { id: number; title: string; content?: string } {
  return { id: Number(p.id), title: String(p.title || ''), ...(p.content ? { content: p.content } : {}) };
}

function formatLimits(l: ShalomCategoryLimits): string {
  return `${round(l.widthCm)}×${round(l.heightCm)}×${round(l.lengthCm)} cm / ${round(l.weightKg)} kg`;
}

/** Igual que `formatLimits` pero exportado: lo usan los DTOs de advertencia. */
export { formatLimits };

/** ¿La categoría contiene al paquete (girando el bulto si hace falta)? */
export function containsPackage(limits: ShalomCategoryLimits, pkg: ShalomPackage): boolean {
  const pkgDims = [pkg.width, pkg.height, pkg.length].sort((a, b) => b - a);
  const limDims = [limits.widthCm, limits.heightCm, limits.lengthCm].sort((a, b) => b - a);
  return limDims.every((value, i) => value >= pkgDims[i]) && limits.weightKg >= pkg.weight;
}

const volumeOf = (l: ShalomCategoryLimits): number => l.widthCm * l.heightCm * l.lengthCm;

/** Permutaciones fijas (deterministas) de una terna. */
function permutations(values: number[]): number[][] {
  const [a, b, c] = values;
  return [
    [a, b, c],
    [a, c, b],
    [b, a, c],
    [b, c, a],
    [c, a, b],
    [c, b, a],
  ];
}

/**
 * Orienta el bulto real a los EJES de la categoría elegida (el mismo paquete,
 * girado — nunca se cambian sus medidas).
 *
 * El portal valida ancho/alto/largo POR EJE contra la categoría (p. ej. la
 * Caja Paquete L es 42×30×23 cm: un bulto de 30 cm de largo NO cabe en el
 * eje «largo» de 23 cm, pero SÍ cabe girado con ese canto en «ancho»). Si la
 * orientación natural ya cabe, se conserva tal cual.
 */
export function orientPackageToLimits(
  pkg: ShalomPackage,
  limits: ShalomCategoryLimits,
): { width: number; height: number; length: number } {
  const natural = { width: pkg.width, height: pkg.height, length: pkg.length };
  const naturalFits =
    natural.width <= limits.widthCm &&
    natural.height <= limits.heightCm &&
    natural.length <= limits.lengthCm;
  if (naturalFits) return natural;

  const candidates = permutations([pkg.width, pkg.height, pkg.length]).filter(
    ([width, height, length]) =>
      width <= limits.widthCm && height <= limits.heightCm && length <= limits.lengthCm,
  );
  if (candidates.length === 0) {
    // Sin giro posible (no ocurre cuando la categoría contiene el paquete).
    return natural;
  }

  // Mejor margen: primero el eje más apretado (evita declarar un eje EXACTO
  // en el límite), luego la suma de márgenes; empate → orden fijo.
  let best = candidates[0];
  let bestMin = -Infinity;
  let bestSum = -Infinity;
  for (const perm of candidates) {
    const margins = [
      limits.widthCm - perm[0],
      limits.heightCm - perm[1],
      limits.lengthCm - perm[2],
    ];
    const min = Math.min(...margins);
    const sum = margins.reduce((acc, v) => acc + v, 0);
    if (min > bestMin || (min === bestMin && sum > bestSum)) {
      best = perm;
      bestMin = min;
      bestSum = sum;
    }
  }
  return { width: best[0], height: best[1], length: best[2] };
}

// ---------------------------------------------------------------------------
// Restricciones POR AGENCIA (la regla REAL del portal).
//
// El mensaje «Supera las dimensiones de la categoría de la agencia» NO viene
// de comparar el paquete con la categoría: viene de que el ID de la categoría
// elegida no está en la lista que las agencias de ORIGEN y DESTINO admiten.
// Réplica exacta de la validación del portal (assets/FormEnvio):
//   Y = origen.envia.length === 0 ? destino.recibe : origen.envia
//   B = destino.recibe.length === 0 ? origen.envia : destino.recibe
//   L = Y ∩ B   ·   F = números de L  ·  si L vacío → F = números de Y
//   F.includes(id)  si no → «Supera las dimensiones de la categoría de la agencia»
// ---------------------------------------------------------------------------

const toIdList = (value: unknown): number[] =>
  (Array.isArray(value) ? value : [])
    .map((v) => Number(v))
    .filter((n) => Number.isFinite(n));

/**
 * Ids de categoría permitidos por la ruta (agencia de origen + destino).
 * Devuelve null cuando las restricciones no cubren esas agencias (sin datos:
 * no se inventa una lista permitida).
 */
export function allowedCategoryIds(
  restrictions: Record<string, any> | null | undefined,
  originAgencyId: number | string,
  destinationAgencyId: number | string,
): { ids: number[]; originIds: number[]; destinationIds: number[] } | null {
  if (!restrictions) return null;
  const d = String(Number(originAgencyId));
  const g = String(Number(destinationAgencyId));
  const origin = restrictions[d];
  const dest = restrictions[g];

  const originIds =
    origin?.envia?.nombre && origin?.paquetes ? toIdList(origin.paquetes.envia) : [];
  const destinationIds =
    dest?.recibe?.nombre && dest?.paquetes ? toIdList(dest.paquetes.recibe) : [];

  const Y = originIds.length === 0 ? destinationIds : originIds;
  const B = destinationIds.length === 0 ? originIds : destinationIds;
  const L = Y.filter((id) => B.includes(id));
  const F = L.length === 0 ? Y : L;
  return { ids: F, originIds, destinationIds };
}

/**
 * Réplica de la validación por agencia del portal (`Me`): dimensiones
 * (alto/largo/ancho), rango de peso (desde/hasta kg) y rango de volumen
 * (desde/hasta m3) de la SUCURSAL. `dimsM`/`weightKg` son los que usa el
 * portal para el candidato: los de la CATEGORÍA (si la tiene) o los del
 * paquete. Sin restricción publicada para esa agencia → pasa (igual que el
 * portal, que solo valida si la agencia aparece en el catálogo).
 */
export function checkAgencyPackageRestriction(
  restrictions: Record<string, any> | null | undefined,
  agencyId: number | string,
  side: 'origen' | 'destino',
  dimsM: { width: number; height: number; length: number },
  weightKg: number,
): { ok: boolean; reason?: string } {
  if (!restrictions) return { ok: true };
  const entry = restrictions[String(Number(agencyId))];
  if (!entry) return { ok: true };

  const dir = side === 'origen' ? 'envia' : 'recibe';
  const pack = side === 'origen' ? entry.envia : entry.recibe;
  if (!pack || !pack.nombre) return { ok: true }; // sin restricción publicada

  const prefix = `La sucursal de ${side} solo ${side === 'origen' ? 'envía' : 'recibe'} ${pack.nombre}`;

  const dims = entry.dimensiones?.[dir];
  if (dims) {
    const alto = Number(dims.alto);
    const largo = Number(dims.largo);
    const ancho = Number(dims.ancho);
    if (alto > 0 && dimsM.height > alto) return { ok: false, reason: `${prefix} (alto ${dimsM.height} m > ${alto} m)` };
    if (largo > 0 && dimsM.length > largo) return { ok: false, reason: `${prefix} (largo ${dimsM.length} m > ${largo} m)` };
    if (ancho > 0 && dimsM.width > ancho) return { ok: false, reason: `${prefix} (ancho ${dimsM.width} m > ${ancho} m)` };
  }

  const desdeKg = Number(pack?.desde?.kg);
  const hastaKg = Number(pack?.hasta?.kg);
  const desdeM3 = Number(pack?.desde?.m3);
  const hastaM3 = Number(pack?.hasta?.m3);
  const volume = dimsM.width * dimsM.height * dimsM.length;
  // Mismas comparaciones que el portal (NaN → no restringe)
  if (desdeKg >= 0 && weightKg < desdeKg) return { ok: false, reason: `${prefix} (peso ${weightKg} kg < ${desdeKg} kg)` };
  if (hastaKg > 0 && weightKg > hastaKg) return { ok: false, reason: `${prefix} (peso ${weightKg} kg > ${hastaKg} kg)` };
  if (desdeM3 >= 0 && volume < desdeM3) return { ok: false, reason: `${prefix} (volumen ${volume} m³ < ${desdeM3} m³)` };
  if (hastaM3 > 0 && volume > hastaM3) return { ok: false, reason: `${prefix} (volumen ${volume} m³ > ${hastaM3} m³)` };

  return { ok: true };
}

/**
 * Elige la categoría del catálogo.
 *
 * · `envProductId` (SHALOM_PRODUCT_ID): override explícito del operador.
 *   Solo se acepta si ese id EXISTE en el catálogo vivo; si no → error
 *   honesto (nunca se emite con una categoría que el portal no conoce).
 * · Sin override: la categoría más pequeña que contiene el paquete
 *   (volumen ↑ desempate por peso y id, siempre determinista).
 * · Si ninguna contiene el paquete → error con el paquete vs. los límites.
 */
export function selectShalomProduct(
  products: unknown,
  pkg: ShalomPackage = SHALOM_PACKAGE,
  envProductId?: string | number | null,
  context?: ShalomSelectionContext,
): ShalomProductSelection {
  const list: any[] = Array.isArray(products) ? products : [];
  const usable = list
    .filter(
      (p) =>
        p &&
        Number(p.id) > 0 &&
        p.measurements &&
        !/otra medida/i.test(String(p.title || '')),
    )
    .map((raw) => ({ raw, limits: parseShalomMeasurements(raw.measurements) }));

  if (usable.length === 0) {
    return {
      product: null,
      error:
        'SHALOM_PRODUCTS_UNAVAILABLE: el catálogo /envia_ya/products no expone medidas utilizables',
    };
  }

  const allowedIds = context?.allowedIds ?? null;
  const agencyCheck = context?.agencyCheck;
  const isAllowed = (id: number): boolean =>
    allowedIds === null || allowedIds.includes(id);

  const envRaw = String(envProductId ?? '').trim();
  if (envRaw) {
    const envId = Number(envRaw);
    const hit = usable.find((u) => Number(u.raw.id) === envId);
    if (!hit) {
      return {
        product: null,
        error:
          `SHALOM_PRODUCT_ID=${envRaw} no existe en el catálogo Shalom (${usable.length} categorías): ` +
          'FUSE no emite con una categoría desconocida. Usa un id del catálogo o quita la variable.',
      };
    }
    const verdict = agencyCheck?.(hit.raw, hit.limits);
    if (!isAllowed(Number(hit.raw.id)) || (verdict && !verdict.ok)) {
      return {
        product: null,
        error: categoryNotAllowedError(
          'SHALOM_CATEGORY_NOT_ALLOWED',
          pkg,
          usable,
          `SHALOM_PRODUCT_ID=${envRaw} no está permitido para esta ruta`,
          allowedIds,
          verdict?.reason,
        ),
      };
    }
    return { product: toProduct(hit.raw), limits: hit.limits, method: 'env_override' };
  }

  const sortedBySize = usable
    .filter((u) => u.limits !== null && containsPackage(u.limits, pkg))
    .sort(
      (a, b) =>
        volumeOf(a.limits!) - volumeOf(b.limits!) ||
        a.limits!.weightKg - b.limits!.weightKg ||
        Number(a.raw.id) - Number(b.raw.id),
    );

  const candidates = sortedBySize.filter((u) => {
    const id = Number(u.raw.id);
    if (!isAllowed(id)) return false;
    const verdict = agencyCheck?.(u.raw, u.limits);
    return !verdict || verdict.ok;
  });

  if (candidates.length === 0) {
    // Sin categoría utilizable: la honesta nombra el paquete vs. los límites
    // del catálogo Y el motivo real (agencia que no la admite / restricción).
    const containingButRejected =
      sortedBySize.length > 0 && sortedBySize.some((u) => !isAllowed(Number(u.raw.id)));
    const agencyReason = sortedBySize
      .map((u) => agencyCheck?.(u.raw, u.limits))
      .find((v) => v && !v.ok)?.reason;
    const headline =
      sortedBySize.length === 0
        ? undefined
        : containingButRejected
          ? 'las agencias de origen/destino no admiten ninguna de las categorías que contienen el paquete'
          : agencyReason || 'las restricciones de la ruta impiden esas categorías';
    return {
      product: null,
      error: categoryNotAllowedError(
        sortedBySize.length === 0 ? 'SHALOM_PACKAGE_EXCEEDS_CATALOG' : 'SHALOM_CATEGORY_NOT_ALLOWED',
        pkg,
        usable,
        headline,
        allowedIds,
        agencyReason,
      ),
    };
  }

  const chosen = candidates[0];
  return { product: toProduct(chosen.raw), limits: chosen.limits, method: 'smallest_containing' };
}

/**
 * Error honesto cuando no hay categoría utilizable: paquete real + límites del
 * catálogo + lo que las agencias permiten/restringen (nunca una categoría que
 * el portal rechazará). `SHALOM_PACKAGE_EXCEEDS_CATALOG` → no contiene el
 * paquete; `SHALOM_CATEGORY_NOT_ALLOWED` → lo contiene pero la ruta no lo admite.
 */
function categoryNotAllowedError(
  prefix: 'SHALOM_PACKAGE_EXCEEDS_CATALOG' | 'SHALOM_CATEGORY_NOT_ALLOWED',
  pkg: ShalomPackage,
  usable: Array<{ raw: any; limits: ShalomCategoryLimits | null }>,
  headline: string | undefined,
  allowedIds: number[] | null,
  agencyReason?: string,
): string {
  const catalog = usable
    .map((u) =>
      u.limits
        ? `«${String(u.raw.title || u.raw.id)}» ${formatLimits(u.limits)}`
        : `«${String(u.raw.title || u.raw.id)}» sin medidas utilizables`,
    )
    .sort()
    .slice(0, 12)
    .join(' · ');
  const allowed =
    allowedIds && allowedIds.length > 0
      ? ` Las agencias de la ruta admiten: ${allowedIds.join(', ')}.`
      : allowedIds && allowedIds.length === 0
        ? ' Las agencias de la ruta no admiten NINGUNA categoría para envíos.'
        : '';
  return (
    `${prefix}: el paquete FUSE mide ${pkg.width} × ${pkg.height} × ${pkg.length} cm y pesa ` +
    `${pkg.weight} kg. ` +
    (headline ? `${headline.charAt(0).toUpperCase()}${headline.slice(1)}. ` : '') +
    (agencyReason ? `${agencyReason}. ` : '') +
    `Límites del catálogo Shalom: ${catalog}.${allowed} ` +
    'FUSE no emite con una categoría que la courier rechazaría: usa otra courier, ' +
    'otra agencia de la misma ciudad o registra la guía manualmente.'
  );
}

@Injectable()
export class ShalomShippingAdapter implements IShippingPort {
  private readonly logger = new Logger(ShalomShippingAdapter.name);

  constructor(private readonly httpClient: ShalomHttpClient) {}

  /** T18d — log de diagnóstico de forma (opt-in: SHALOM_EMISSION_DEBUG=1). */
  private dbg(step: string, info: Record<string, unknown>): void {
    if (process.env.SHALOM_EMISSION_DEBUG !== '1') return;
    this.logger.log(`[SHALOM][DIAG] ${step} ${JSON.stringify(info)}`);
  }

  async searchPerson(
    documentType: string,
    documentNumber: string,
  ): Promise<ShalomCustomerIdentity | null> {
    try {
      const response = await this.httpClient.post<any>('/person/search', {
        type_document: documentType.toUpperCase(),
        document: documentNumber.trim(),
      });

      if (!response.success || !response.data) {
        this.logger.warn(`[SHALOM] Persona no encontrada: ${documentNumber}`);
        return null;
      }

      const d = response.data;
      return {
        id: Number(d.id),
        documentType: d.type_document,
        documentNumber: d.document,
        fullName: d.full_name || `${d.name} ${d.lastname} ${d.surname}`.trim(),
        name: d.name,
        lastName: d.lastname,
        surname: d.surname,
        phone: String(d.phone || ''),
      };
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error buscando persona ${documentNumber}: ${err.message}`);
      return null;
    }
  }

  async listAgencies(department?: string): Promise<ShippingAgency[]> {
    try {
      const response = await this.httpClient.get<any[]>('/agencies');
      
      if (!response.success || !Array.isArray(response.data)) {
        this.logger.warn('[SHALOM] Respuesta inválida al listar agencias');
        return [];
      }

      let agencies: ShippingAgency[] = response.data.map((a: any) => ({
        id: Number(a.ter_id),
        name: a.ter_nombre || a.zona || 'Agencia Shalom',
        code: a.ter_abrebiatura || '',
        department: a.departamento || '',
        province: a.provincia || '',
        district: a.distrito || '',
        address: a.direccion || '',
        ubigeo: String(a.ubi_id || ''),
      }));

      if (department) {
        const depNorm = department.toUpperCase().trim();
        agencies = agencies.filter((a) => a.department.toUpperCase().includes(depNorm));
      }

      return agencies;
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error listando agencias: ${err.message}`);
      return [];
    }
  }

  async listAgenciesNear(lat: number, lng: number, radiusKm: number = 50): Promise<ShippingAgency[]> {
    try {
      const response = await this.httpClient.get<any[]>(`/agencies/near?lat=${lat}&lng=${lng}&radius_km=${radiusKm}`);
      
      if (!response.success || !Array.isArray(response.data)) {
        return [];
      }

      return response.data.map((a: any) => ({
        id: Number(a.ter_id),
        name: a.ter_nombre || 'Agencia Shalom',
        code: '',
        department: a.departamento || '',
        province: '',
        district: '',
        address: a.direccion || '',
        ubigeo: '',
      }));
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error buscando agencias cercanas: ${err.message}`);
      return [];
    }
  }

  async getUbigeos(): Promise<Array<{ ubi_id: string; departamento: string; provincia: string; distrito: string }>> {
    try {
      const response = await this.httpClient.get<any[]>('/ubigeos');
      if (!response.success || !Array.isArray(response.data)) return [];
      return response.data.map((u: any) => ({
        ubi_id: String(u.ubi_id),
        departamento: u.departamento,
        provincia: u.provincia,
        distrito: u.distrito,
      }));
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error obteniendo ubigeos: ${err.message}`);
      return [];
    }
  }

  /**
   * Restricciones de categorías REALES del portal Shalom.
   * Sin catálogo utilizable → `null` (estado «no disponible» honesto):
   * antes se devolvía un catálogo inventado (500 kg / 2 m³ / categorías
   * propias) que parecía oficial y condicionaba decisiones de bulto.
   */
  async getRestrictions(): Promise<{
    peso_maximo_kg: number;
    volumen_maximo_m3: number;
    categorias_permitidas: string[];
    categorias_restringidas: string[];
    dimensiones_maximas_cm: { largo: number; ancho: number; alto: number };
  } | null> {
    try {
      const response = await this.httpClient.get<any>('/restricciones-categorias');
      if (!response?.success || !response?.data) return null;
      return response.data;
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error obteniendo restricciones: ${err.message}`);
      return null;
    }
  }

  /** Bulto por defecto (cm / kg): 1-3 prendas — solo cuando el envío NO trae tier. */
  private static readonly PACKAGE = SHALOM_PACKAGE;

  /** Catálogo /envia_ya/products en crudo (lista plana, sea cual sea el envoltorio). */
  async getProductCatalog(): Promise<{ success: boolean; products: any[]; message?: string }> {
    try {
      const res = await this.httpClient.post<any>('/envia_ya/products', {});
      const list = extractProductList(res);
      this.dbg('envia_ya/products', {
        success: res?.success,
        message: String(res?.message ?? ''),
        data: describeShape(list),
      });
      return {
        success: Boolean(res?.success) && list.length > 0,
        products: list,
        ...(res?.success === false
          ? { message: String(res?.message ?? res?.error ?? '') }
          : {}),
      };
    } catch (err: any) {
      return { success: false, products: [], message: err.message };
    }
  }

  private fail(error: string): CreateShipmentResult {
    return { success: false, trackingNumber: '', guideNumber: '', costPen: 0, error };
  }

  /**
   * Emisión REAL — pro.shalom.pe POST /api/v1/envia_ya/service_order/save
   * (flujo "Envía Ya" del portal; payload mapeado del bundle del portal:
   * destinatario_uuid obligatorio, tipo_producto = id del catálogo del
   * servidor y costo = tarifa real de la courier).
   *
   * RÉGIMEN DE PAGO PREPAGADO (regla FUSE 21/11/2026):
   *   tipo_pago = 'REMITENTE' → el remitente (empresa) paga el flete;
   *   servicio_cobranza = false → NUNCA cobro en destino.
   */
  async createShipment(input: CreateShipmentInput): Promise<CreateShipmentResult> {
    // Remitente REAL (FUSE_SENDER_*): guard ANTES de la primera llamada al
    // portal — sin configurar no se busca ni siquiera el destinatario
    // (cero llamadas a la courier con un remitente inventado).
    const sender = resolveSenderIdentity();
    if (!sender.identity) {
      return this.fail(senderConfigErrorMessage(sender.missing));
    }
    try {
      this.logger.log(
        `[SHALOM] Emitiendo guía para ${input.receiverFullName} (DNI ${input.receiverDocument}) → Agencia ${input.destinationAgencyId}`,
      );

      // 1) Destinatario: el portal exige `destinatario_uuid` (search → save)
      const recipient = await this.resolveRecipientUuid(input);
      if (!recipient.uuid) {
        return this.fail(
          recipient.error ||
            `SHALOM_RECIPIENT_REQUIRED: no se pudo resolver el destinatario ${input.receiverDocument}`,
        );
      }

      // 2) Catálogo real de productos: `tipo_producto` es un id del servidor.
      //    Regla REAL del portal (assets/FormEnvio): la categoría DEBE contener
      //    el paquete Y estar en la lista que las agencias de origen/destino
      //    admiten (restricciones-categorias) — si no, el portal responde
      //    «Supera las dimensiones de la categoría de la agencia».
      const restrictions = await this.getAgencyRestrictions();
      const selection = await this.resolveProduct(input, restrictions);
      if ('error' in selection) {
        return this.fail(
          selection.error ||
            'SHALOM_PRODUCTS_UNAVAILABLE: el catálogo /envia_ya/products no devolvió productos válidos',
        );
      }
      const product = selection.product;

      // 3) Tarifa real: `costo` = flete que cobra la courier (prepagado)
      const price = await this.resolveTariff(input, product);
      if (!(price > 0)) {
        return this.fail(
          `SHALOM_TARIFF_UNAVAILABLE: sin tarifa para ${input.originAgencyId}→${input.destinationAgencyId}`,
        );
      }

      const pkg = input.package ?? ShalomShippingAdapter.PACKAGE;
      this.logger.log(
        `[SHALOM] Bulto del envío: ${pkg.width} × ${pkg.height} × ${pkg.length} cm / ${pkg.weight} kg → categoría «${product.title}» (tipo ${product.id})`,
      );
      // El bulto se declara GIRADO a la categoría elegida cuando hace falta
      // (mismas medidas, otro eje): el portal valida por eje y con la
      // orientación natural respondía «Supera las dimensiones de la
      // categoría de la agencia».
      const oriented = selection.limits
        ? orientPackageToLimits(pkg, selection.limits)
        : { width: pkg.width, height: pkg.height, length: pkg.length };
      // PIN de recojo: si el de origen incumple la regla se regenera (nunca
      // se envía al portal un PIN inválido)
      const pickupPin = resolveShalomPin(input.pickupCode);
      const payload: Record<string, any> = {
        origen: input.originAgencyId,
        destino: input.destinationAgencyId,
        tipo_pago: input.paymentType === 'DESTINO' ? 'DESTINO' : 'REMITENTE',
        tipo_producto: product.id,
        tipo_producto_json: {
          value: price,
          name: product.title,
          detalle: product.content || product.title,
        },
        cantidad: input.packageCount,
        peso: pkg.weight, // KILOGRAMOS
        // T20 — el portal espera METROS en la guía (igual que la tarifa):
        // con los cm tal cual (8/30/25) respondía
        // «El ancho no puede ser mayor a 1.5m.» y la emisión se caía.
        alto: oriented.height / 100,
        largo: oriented.length / 100,
        ancho: oriented.width / 100,
        costo: price,
        destinatario_uuid: recipient.uuid,
        destinatario_doc: input.receiverDocument,
        destinatario_nombre: input.receiverFullName,
        destinatario_telefono: normalizePeruMobilePhone(input.receiverPhone),
        remitente_telefono: normalizePeruMobilePhone(sender.identity.phone),
        remitente_documento: sender.identity.document,
        remitente_nombre: sender.identity.name,
        remitente_apellido_paterno: sender.identity.lastName,
        remitente_apellido_materno: sender.identity.middleName,
        garantia: 0,
        garantia_costo: 0,
        garantia_monto: 0,
        garantia_porcentaje: 0,
        contact_extra_uuid: null,
        contacto_doc: '',
        grrs: '[]',
        clave: pickupPin,
        aereo: 0,
        servicio_cobranza: false,
        servicio_cobranza_costo: 0,
        // Required by Shalom Pro when neither sender nor receiver has an 11-digit RUC
        declaracion_jurada: resolveShalomSwornDeclaration(
          sender.identity.document,
          input.receiverDocument,
        ),
      };
      // Solo presente en pago en destino — fuera del flujo prepagado FUSE
      if (input.paymentType && input.paymentType !== 'REMITENTE') {
        payload.payment_type = input.paymentType;
      }

      let response = await this.httpClient.post<any>('/envia_ya/service_order/save', payload);
      this.dbg('envia_ya/service_order/save', {
        success: response?.success,
        message: String(response?.message ?? response?.error ?? ''),
        data: describeShape(response?.data ?? null),
      });

      // Fallback when FUSE_SENDER_DOCUMENT is an 11-digit RUC but the active
      // pro.shalom.pe session still requires a sworn declaration (e.g. DNI account).
      if (
        !response?.success &&
        !payload.declaracion_jurada &&
        /declaraci[oó]n\s+jurada/i.test(String(response?.message ?? response?.error ?? ''))
      ) {
        payload.declaracion_jurada = SHALOM_DEFAULT_SWORN_DECLARATION;
        this.logger.warn(
          `[SHALOM] El portal exigió declaración jurada; reintentando con «${SHALOM_DEFAULT_SWORN_DECLARATION}».`,
        );
        response = await this.httpClient.post<any>('/envia_ya/service_order/save', payload);
        this.dbg('envia_ya/service_order/save (retry sworn declaration)', {
          success: response?.success,
          message: String(response?.message ?? response?.error ?? ''),
          data: describeShape(response?.data ?? null),
        });
      }

      if (response?.success) {
        // Forma real (T18d): envuelta en una o dos capas {success, data}.
        const d = unwrapData(response.data ?? response);
        // Forma documentada en bruno/spec: { tracking_number, guide_number, cost }
        // Forma real del portal: { guia, codigo, serie, ose_id, precio }
        const guideNumber = String(
          d?.guide_number ??
            d?.guia ??
            d?.numero_guia ??
            d?.nro_guia ??
            findFieldBy(d, /^(guia|guide_number|numero_guia|nro_guia)$/i) ??
            '',
        );
        const code =
          d?.security_code ??
          d?.codigo ??
          findFieldBy(d, /^(security_code|codigo)$/i);
        if (!guideNumber) {
          // Sin número de guía NO hay éxito (jamás se persiste una guía vacía)
          this.dbg('service_order/save → SIN guía en la respuesta', {
            data: describeShape(d),
            message: String(d?.message ?? response?.message ?? ''),
          });
          return this.fail(
            String(
              d?.message ??
                response?.message ??
                'SHALOM_GUIDE_MISSING: la courier no devolvió número de guía',
            ),
          );
        }
        return {
          success: true,
          trackingNumber: String(d?.tracking_number ?? d?.guia ?? guideNumber),
          guideNumber,
          costPen: Number(d?.precio ?? d?.cost ?? 0),
          voucherUrl: d?.voucher_url,
          labelUrl: d?.label_url,
          securityCode: String(code || pickupPin || ''),
          oseId: d?.ose_id ? Number(d.ose_id) : undefined,
          series: String(d?.series ?? d?.serie ?? ''),
        };
      }

      return this.fail(
        response?.message || response?.error || 'Error al emitir guía en Shalom',
      );
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error emitiendo guía: ${err.message}`);
      return this.fail(err.message);
    }
  }

  /** Destinatario: search (¿ya existe?) → save (lo crea) → uuid. */
  private async resolveRecipientUuid(
    input: CreateShipmentInput,
  ): Promise<{ uuid?: string; error?: string }> {
    try {
      const search = await this.httpClient.post<any>('/service-orders/recipients/search', {
        document: input.receiverDocument,
      });
      this.dbg('service-orders/recipients/search', {
        success: search?.success,
        message: String(search?.message ?? ''),
        data: describeShape(search?.data ?? null),
      });
      // Forma real (T18d): data.data.uuid (doble envoltura)
      const searchPayload = unwrapData(search?.data ?? search);
      const found =
        searchPayload?.uuid ||
        (Array.isArray(searchPayload) ? searchPayload[0]?.uuid : undefined);
      if (found) return { uuid: String(found) };

      const [first, ...rest] = input.receiverFullName.trim().split(/\s+/);
      const save = await this.httpClient.post<any>('/service-orders/recipients/save', {
        document: input.receiverDocument,
        first_name: first || input.receiverFullName,
        last_name: rest[0] || '',
        surname: rest.slice(1).join(' '),
        email: '',
        phone: normalizePeruMobilePhone(input.receiverPhone),
      });
      this.dbg('service-orders/recipients/save', {
        success: save?.success,
        message: String(save?.message ?? ''),
        data: describeShape(save?.data ?? null),
      });
      const savePayload = unwrapData(save?.data ?? save);
      const uuid = savePayload?.uuid;
      if (uuid) return { uuid: String(uuid) };
      return {
        error:
          save?.message ||
          search?.message ||
          `SHALOM_RECIPIENT_REQUIRED: el destinatario ${input.receiverDocument} no tiene uuid en Shalom`,
      };
    } catch (err: any) {
      return { error: err.message };
    }
  }

  /**
   * Restricciones POR AGENCIA del portal
   * (`GET /envia_ya/service_order/restricciones-categorias`): forma real
   * `{ [idAgencia]: { envia, recibe, paquetes: { envia, recibe }, dimensiones } }`.
   * Sin lectura honesta → null (la selección no se filtra y el portal decide).
   */
  async getAgencyRestrictions(): Promise<Record<string, any> | null> {
    try {
      const res = await this.httpClient.get<any>('/envia_ya/service_order/restricciones-categorias');
      // El portal envuelve esta respuesta en {valor, msn, data:{…}} (además del
      // {success,data} habitual): se desenvuelve hasta el mapa por agencia.
      let data: any = res?.data ?? res;
      for (let i = 0; i < 4; i++) {
        if (
          data &&
          typeof data === 'object' &&
          !Array.isArray(data) &&
          data.data &&
          typeof data.data === 'object' &&
          ('valor' in data || 'msn' in data || 'success' in data || 'message' in data)
        ) {
          data = data.data;
        } else {
          break;
        }
      }
      this.dbg('envia_ya/service_order/restricciones-categorias', {
        success: res?.success,
        message: String(res?.message ?? ''),
        data: describeShape(data),
      });
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        return data as Record<string, any>;
      }
      if (Array.isArray(data)) {
        // Forma lista: se indexa por el id de sucursal (ter_id/id).
        const byId: Record<string, any> = {};
        for (const entry of data) {
          const id = Number(entry?.ter_id ?? entry?.id);
          if (Number.isFinite(id)) byId[String(id)] = entry;
        }
        return Object.keys(byId).length > 0 ? byId : null;
      }
      return null;
    } catch (err: any) {
      this.dbg('restricciones-categorias → sin datos', { error: err.message });
      return null;
    }
  }

  /**
   * Catálogo /envia_ya/products → la categoría más pequeña cuyos límites
   * CONTIENEN el paquete FUSE real (25 × 8 × 30 cm / 0.8 kg) y que las
   * agencias de la ruta admiten (restricciones del portal).
   *
   * Nunca hace caer en una categoría que el portal rechazaría: sin candidato
   * → error honesto con el paquete vs. los límites y lo que la ruta admite.
   * Override explícito del operador: SHALOM_PRODUCT_ID (solo si ese id existe
   * en el catálogo Y la ruta lo admite).
   */
  private async resolveProduct(
    input?: {
      originAgencyId?: number;
      destinationAgencyId?: number;
      /** Bulto por envío (tier cotizada); sin él → la constante actual. */
      package?: ShalomPackage;
    },
    restrictions?: Record<string, any> | null,
  ): Promise<ShalomProductSelection> {
    try {
      const catalog = await this.getProductCatalog();
      if (catalog.products.length === 0) {
        return {
          product: null,
          error:
            'SHALOM_PRODUCTS_UNAVAILABLE: el catálogo /envia_ya/products no devolvió productos válidos' +
            (catalog.message ? ` (${catalog.message})` : ''),
        };
      }
      const pkg = input?.package ?? ShalomShippingAdapter.PACKAGE;
      const originId = Number(input?.originAgencyId);
      const destinationId = Number(input?.destinationAgencyId);
      const route =
        restrictions && Number.isFinite(originId) && Number.isFinite(destinationId)
          ? allowedCategoryIds(restrictions, originId, destinationId)
          : null;

      const selection = selectShalomProduct(
        catalog.products,
        pkg,
        process.env.SHALOM_PRODUCT_ID,
        restrictions && route
          ? {
              allowedIds: route.ids,
              agencyCheck: (product, limits) => {
                const dimsM = limits
                  ? {
                      width: limits.widthCm / 100,
                      height: limits.heightCm / 100,
                      length: limits.lengthCm / 100,
                    }
                  : { width: pkg.width / 100, height: pkg.height / 100, length: pkg.length / 100 };
                // Como el portal: para una categoría del catálogo el peso
                // evaluado es el TOPE de la categoría; sin medidas (rara) el del paquete.
                const weightKg = limits ? limits.weightKg : pkg.weight;
                const originVerdict = checkAgencyPackageRestriction(
                  restrictions,
                  originId,
                  'origen',
                  dimsM,
                  weightKg,
                );
                if (!originVerdict.ok) return originVerdict;
                return checkAgencyPackageRestriction(
                  restrictions,
                  destinationId,
                  'destino',
                  dimsM,
                  weightKg,
                );
              },
            }
          : undefined,
      );
      if (!('error' in selection)) {
        this.dbg('envia_ya/products → elegido', {
          id: selection.product.id,
          title: selection.product.title,
          limits: selection.limits,
          method: selection.method,
        });
      }
      return selection;
    } catch (err: any) {
      return {
        product: null,
        error: `SHALOM_PRODUCTS_UNAVAILABLE: no se pudo leer el catálogo /envia_ya/products (${err.message})`,
      };
    }
  }

  /** Clave de tarifa del catálogo según el título del producto. */
  private tariffKeyFor(title: string): string {
    const t = String(title || '').toLowerCase();
    if (t.includes('sobre')) return 'sobre';
    const m = t.match(/\b(xs|s|m|l)\b/);
    if (m) return `cajapaquete${m[1]}`;
    return 'cajapaquetexs';
  }

  /** Tarifa real del destino (la cobra la courier: flete prepagado). */
  private async resolveTariff(
    input: CreateShipmentInput,
    product: { id: number; title: string },
  ): Promise<number> {
    try {
      const pkg = input.package ?? ShalomShippingAdapter.PACKAGE;
      // T18d — el portal espera METROS (rechaza >1.5m: «El ancho no puede
      // ser mayor a 1.5m.»); el paquete FUSE está en cm → /100.
      const req = {
        origin: input.originAgencyId,
        destiny: input.destinationAgencyId,
        width: pkg.width / 100,
        height: pkg.height / 100,
        length: pkg.length / 100,
        weight: pkg.weight,
      };
      const res = await this.httpClient.post<any>('/envia_ya/tariff/calculate', req);
      const data = unwrapData(res?.data ?? res);
      this.dbg('envia_ya/tariff/calculate', {
        request: req,
        success: res?.success,
        message: String(res?.message ?? ''),
        data: describeShape(data),
        price: Number((data as any)?.price ?? (data as any)?.costo ?? 0),
        tariff: (data as any)?.tariff,
      });
      if (!data) return 0;
      const price = Number((data as any).price ?? (data as any).costo ?? 0);
      const tariff = (data as any).tariff;
      if (tariff && typeof tariff === 'object') {
        const preferred = Number((tariff as any)[this.tariffKeyFor(product.title)]);
        if (preferred > 0) return preferred;
        for (const key of [
          'cajapaquetexs',
          'cajapaquetexxs',
          'cajapaquetes',
          'cajapaquetem',
          'cajapaquetel',
          'sobre',
        ]) {
          const v = Number((tariff as any)[key]);
          if (v > 0) return v;
        }
      }
      return price;
    } catch {
      return 0;
    }
  }

  async createShipmentBulk(orders: CreateShipmentInput[]): Promise<{
    success: boolean;
    total: number;
    successful: number;
    failed: number;
    orders: Array<{
      index: number;
      success: boolean;
      guideNumber?: string;
      trackingNumber?: string;
      securityCode?: string;
      oseId?: number;
      error?: string;
    }>;
  }> {
    try {
      // Mismo guard de remitente que createShipment: sin config NO se llama
      // al portal (cero peticiones, cero guías de relleno).
      const { identity: senderIdentity, missing } = resolveSenderIdentity();
      if (!senderIdentity) {
        const error = senderConfigErrorMessage(missing);
        return {
          success: false,
          total: orders.length,
          successful: 0,
          failed: orders.length,
          orders: orders.map((_, index) => ({ index, success: false, error })),
        };
      }
      const payload = { orders: orders.map(o => ({
        sender_document: senderIdentity.document,
        sender_phone: senderIdentity.phone,
        receiver_document: o.receiverDocument,
        receiver_name: o.receiverFullName,
        receiver_phone: o.receiverPhone,
        origin_agency_id: o.originAgencyId,
        destination_agency_id: o.destinationAgencyId,
        content: o.contentDescription,
        declared_value: o.declaredValuePen,
        packages: o.packageCount,
        service_type: o.serviceType || 'EXPRESS',
        payment_type: o.paymentType || 'CONTRAENTREGA',
        insurance: o.insurance ?? true,
        pickup_code: o.pickupCode,
      })) };

      const response = await this.httpClient.post<any>('/account/register-bulk', payload);

      if (!response.success || !response.data) {
        return { success: false, total: orders.length, successful: 0, failed: orders.length, orders: [] };
      }

      return {
        success: true,
        total: response.data.total,
        successful: response.data.successful,
        failed: response.data.failed,
        orders: response.data.orders.map((o: any, i: number) => ({
          index: i,
          success: o.success,
          guideNumber: o.guide_number,
          trackingNumber: o.tracking_number,
          securityCode: o.security_code,
          oseId: o.ose_id,
          error: o.error,
        })),
      };
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error en emisión masiva: ${err.message}`);
      return { success: false, total: orders.length, successful: 0, failed: orders.length, orders: [] };
    }
  }

  async trackShipment(trackingCode: string, orderCode?: string): Promise<any> {
    try {
      const response = await this.httpClient.post<any>('/tracking-shipment', {
        tracking_code: trackingCode.trim(),
        order_code: orderCode || '',
      });
      return response.data || response;
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error en tracking: ${err.message}`);
      return null;
    }
  }

  async trackBatch(trackingCodes: string[]): Promise<Array<{
    trackingNumber: string;
    status: string;
    currentLocation: string;
    lastEvent: string;
  }>> {
    try {
      const response = await this.httpClient.post<any>('/track/batch', {
        tracking_codes: trackingCodes,
      });
      return response.data || [];
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error en tracking batch: ${err.message}`);
      return [];
    }
  }

  async fetchRastreaEstados(oseId: number | string): Promise<any | null> {
    return fetchAuthenticatedRastreaEstados(oseId, {
      httpClient: this.httpClient,
      logger: this.logger,
    });
  }

  async trackByOse(oseId: number | string): Promise<{
    oseId: number;
    trackingNumber: string;
    guideNumber: string;
    status: string;
  } | null> {
    const response = await this.fetchRastreaEstados(oseId);
    if (!response) return null;

    const data = unwrapData(response?.data ?? response);
    const guide = String(
      data?.numero_orden ??
        data?.guia ??
        data?.guide_number ??
        data?.tracking_number ??
        findFieldBy(data, /^(numero_orden|guia|guide_number|tracking_number)$/i) ??
        '',
    ).trim();
    const status = String(
      response?.message ??
        data?.estado ??
        data?.status ??
        (data?.entregado
          ? 'Entregado'
          : data?.reparto
            ? 'En reparto'
            : data?.destino
              ? 'En destino'
              : data?.transito
                ? 'En tránsito'
                : data?.origen
                  ? 'En origen'
                  : data?.registrado
                    ? 'Registrado'
                    : ''),
    ).trim();

    if (!status && !guide) return null;
    return {
      oseId: Number(oseId),
      trackingNumber: guide,
      guideNumber: guide,
      status,
    };
  }

  /**
   * Cotización REAL contra el portal Shalom.
   *   · sin medidas REALES del bulto → 400 (nunca 0.30 × 0.10 × 0.35 de relleno);
   *   · la courier no devuelve tarifa → 502 «La courier no devolvió tarifa:
   *     cotiza manualmente o reintenta» (antes: S/ 12.00 inventado).
   */
  async quoteTariff(input: ShippingQuoteInput): Promise<ShippingQuoteResult> {
    const missing = missingQuoteDimensions(input);
    if (missing.length > 0) throw quoteMissingDimensionsError('Shalom', missing);

    let response: any;
    try {
      response = await this.httpClient.post<any>('/envia_ya/tariff/calculate', {
        origin: input.originAgencyId,
        destiny: input.destinationAgencyId,
        weight: input.weightKg,
        width: input.widthM,
        height: input.heightM,
        length: input.lengthM,
      });
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error cotizando tarifa: ${err.message}`);
      throw quoteUnavailableError('SHALOM_QUOTE_UNAVAILABLE', err.message);
    }

    if (!response?.success || !response?.data?.tariff) {
      const detail = String(response?.message ?? response?.error ?? 'respuesta sin tarifa');
      this.logger.warn(`[SHALOM] Sin tarifa real de la courier: ${detail}`);
      throw quoteUnavailableError('SHALOM_QUOTE_NO_TARIFF', detail);
    }

    const tariff = response.data.tariff;
    // Auto-detectar tipo de bulto por dimensiones/peso (lógica FUSE) sobre las
    // medidas REALES del input: sin medida no se llega hasta aquí.
    const amount = this.detectPackageTypeAndGetRate(tariff, input);

    return {
      amountPen: amount,
      estimatedDeliveryHours: 48,
      tariffBreakdown: tariff, // Para debug/UI
    };
  }

  private detectPackageTypeAndGetRate(tariff: any, input: ShippingQuoteInput): number {
    // Lógica de auto-detección FUSE basada en dimensiones y peso REALES
    const w = Number(input.widthM) * 100; // cm
    const h = Number(input.heightM) * 100;
    const l = Number(input.lengthM) * 100;
    const weight = input.weightKg;
    const maxDim = Math.max(w, h, l);

    let packageType: keyof typeof tariff = 'cajapaquetexs';

    if (maxDim <= 25 && weight <= 0.5) packageType = 'sobre';
    else if (maxDim <= 30 && weight <= 1) packageType = 'cajapaquetexxs';
    else if (maxDim <= 35 && weight <= 2) packageType = 'cajapaquetexs';
    else if (maxDim <= 45 && weight <= 5) packageType = 'cajapaquetes';
    else if (maxDim <= 60 && weight <= 15) packageType = 'cajapaquetem';
    else packageType = 'cajapaquetel';

    const amount = Number(tariff[packageType] || tariff.cajapaquetexs);
    if (!Number.isFinite(amount) || amount <= 0) {
      // La courier devolvió un tarifario SIN la categoría del bulto: no hay
      // tarifa real → 502 honesto (antes caía en S/ 12.00 por defecto).
      throw quoteUnavailableError(
        'SHALOM_QUOTE_NO_TARIFF',
        `el tarifario no trae la categoría «${packageType}» del bulto`,
      );
    }
    return amount;
  }

  /**
   * Cambia la clave de recojo de 4 dígitos de una guía Shalom.
   *
   * El endpoint que existía antes (`POST /shipments/pickup-code`) ya no está
   * en el portal (devolvía 404 y el botón «Registrar clave» fallaba siempre).
   * El flujo REAL documentado en el bundle del portal es
   * `self-management/actualiza-clave`:
   *
   *   1. `orden/validar` — con un destino deliberadamente inválido el portal
   *      responde «Datos inválidos» PERO trae en `data.data` los datos
   *      canónicos de la orden (`idos`, remitente, agencias, teléfonos y fecha
   *      de emisión). Esa respuesta es la única fuente fiable de esos valores.
   *   2. `orden/validar` otra vez con los canónicos → devuelve el OSE id.
   *   3. `clave/actualizar` → guarda la clave en Shalom.
   *
   * Sin OTP ni reCAPTCHA: esos pasos solo existen en el flujo público
   * (`/actualizaclave/validar` de shalom.com.pe) para clientes externos.
   * Cualquier fallo devuelve `false` sin tocar nada (la llamante decide).
   */
  async updatePickupCode(
    guideNumber: string,
    securityCode: string,
    newPin: string,
    context?: PickupCodeContext,
  ): Promise<boolean> {
    // Regla de PIN: jamás se envía al portal un PIN que la incumple
    if (!isValidShalomPin(newPin)) {
      this.logger.error(
        '[SHALOM] PIN de recojo rechazado (no cumple la regla: 4 dígitos, no todos iguales, no consecutivos, no año 1900-2100).',
      );
      return false;
    }

    const base = '/self-management/actualiza-clave';
    const digits = (value?: string | null): string => String(value ?? '').replace(/\D/g, '');

    try {
      const probe = {
        guia: guideNumber,
        codigo: securityCode,
        remitente: digits(context?.remitenteDocument),
        remitente_telefono: digits(context?.remitentePhone),
        destinatario: digits(context?.destinatarioDocument),
        destinatario_telefono: digits(context?.destinatarioPhone),
        fecha:
          String(context?.emissionDate ?? '').trim() ||
          // Sin fecha conocida se manda la de hoy SOLO para que el portal
          // responda con el eco canónico (una fecha vacía corta el flujo en
          // «Ingrese una fecha» sin devolver datos). El valor canónico que
          // llega después reemplaza a este.
          new Date().toISOString().slice(0, 10),
        origen: 0,
        // Destino inexistente a propósito: obliga al portal a devolver el eco
        // canónico en lugar de un error de campo sin datos.
        destino: 999999,
      };

      const first = await this.httpClient.post<any>(`${base}/orden/validar`, probe);
      const inner = first?.data?.data;

      let payload = probe;
      let idose: number | null = null;

      if (typeof inner === 'number' && inner > 0) {
        idose = inner;
      } else if (inner && typeof inner === 'object' && Number(inner.idos) > 0) {
        payload = {
          guia: guideNumber,
          codigo: securityCode,
          remitente: String(inner.remitente ?? ''),
          remitente_telefono: String(inner.telefono_remitente ?? ''),
          destinatario: String(inner.destinatario ?? ''),
          destinatario_telefono: String(inner.telefono_destinatario ?? ''),
          fecha: String(inner.fecha ?? '').slice(0, 10),
          origen: Number(inner.origen),
          destino: Number(inner.destino),
        };
        const second = await this.httpClient.post<any>(`${base}/orden/validar`, payload);
        const secondInner = second?.data?.data;
        idose =
          typeof secondInner === 'number' && secondInner > 0
            ? Number(secondInner)
            : Number(inner.idos);
      }

      if (!idose || !Number.isFinite(idose)) {
        this.logger.error(
          `[SHALOM] Actualización de clave cancelada: el portal no devolvió el OSE id de la guía ${guideNumber} (${String(first?.message || 'sin datos canónicos')}).`,
        );
        return false;
      }

      const saved = await this.httpClient.post<any>(`${base}/clave/actualizar`, {
        idose,
        ...payload,
        clave: newPin,
      });

      if (saved?.success !== true) {
        this.logger.error(
          `[SHALOM] El portal rechazó la nueva clave de la guía ${guideNumber}: ${String(saved?.message || saved?.error || 'respuesta sin success')}.`,
        );
        return false;
      }

      this.logger.log(`[SHALOM] Clave de recojo actualizada en Shalom para la guía ${guideNumber}.`);
      return true;
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error cambiando PIN recojo: ${err.message}`);
      return false;
    }
  }

  async holdShipment(guideNumber: string, securityCode: string): Promise<boolean> {
    try {
      const response = await this.httpClient.post<any>('/shipments/self-management', {
        guia: guideNumber,
        codigo: securityCode,
        tipo: 'retencion_entrega',
      });
      return !!response?.success;
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error reteniendo entrega: ${err.message}`);
      return false;
    }
  }

  async releaseShipment(guideNumber: string, securityCode: string): Promise<boolean> {
    try {
      const response = await this.httpClient.post<any>('/shipments/self-management', {
        guia: guideNumber,
        codigo: securityCode,
        tipo: 'liberacion_carga',
      });
      return !!response?.success;
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error liberando carga: ${err.message}`);
      return false;
    }
  }

  async changeDestination(guideNumber: string, securityCode: string, newDestinationAgencyId: number): Promise<boolean> {
    try {
      const response = await this.httpClient.post<any>('/shipments/self-management', {
        guia: guideNumber,
        codigo: securityCode,
        tipo: 'cambio_destino',
        nuevo_destino_id: newDestinationAgencyId,
      });
      return !!response?.success;
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error cambiando destino: ${err.message}`);
      return false;
    }
  }

  async getLabelUrl(oseId: number | string): Promise<string | null> {
    try {
      const response = await this.httpClient.post<any>('/rotulo/token', {
        ose_id: Number(oseId),
      });
      return response.data?.url || response.url || null;
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error obteniendo URL de rótulo: ${err.message}`);
      return null;
    }
  }

  async getVoucherUrl(oseId: number | string): Promise<string | null> {
    try {
      const response = await this.httpClient.post<any>('/ticket-pdf/token', {
        ose_id: Number(oseId),
      });
      return response.data?.url || response.url || null;
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error obteniendo URL de voucher: ${err.message}`);
      return null;
    }
  }

  async cancelShipment(guideNumberOrOseId: string | number): Promise<boolean> {
    try {
      const response = await this.httpClient.delete<any>(`/account/orders/${guideNumberOrOseId}`);
      return !!response?.success;
    } catch (err: any) {
      this.logger.error(`[SHALOM] Error anulando guía: ${err.message}`);
      return false;
    }
  }

  async checkSessionHealth(): Promise<{ healthy: boolean; ttlSeconds?: number }> {
    try {
      const response = await this.httpClient.checkSessionStatus();
      return { healthy: response.success, ttlSeconds: response.data?.ttlRemainingSeconds };
    } catch {
      return { healthy: false };
    }
  }
}