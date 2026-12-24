/**
 * Selección de categoría del catálogo `/envia_ya/products` (G-06, T21/T20):
 * límites en cm/kg, orientación del bulto a los ejes de la categoría y
 * restricciones POR AGENCIA del portal — nunca una categoría que la courier
 * rechazaría.
 */
import { unwrapData } from './shalom-response';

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

