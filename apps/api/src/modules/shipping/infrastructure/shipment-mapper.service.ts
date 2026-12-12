import { BadRequestException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import {
  ORDER_DESTINATION_SOURCE,
  OrderDestination,
  OrderDestinationSource,
} from '../flow-actions/emission-details.provider';
import { OLVA_ORIGIN_DISPLAY_LABEL } from '../../../shared/adapters/olva/olva-shipping.adapter';
import { resolveBsaleAddress } from '../../../shared/adapters/bsale/bsale-address';
import { isPickupDocumentType } from '../../../shared/utils/bsale-document-type';

// Punto de origen oficial: TIENDA FUSE (Almacén Lima Norte · Oficina 3)
// Calle Manuel Ascencio Segura 307, Los Olivos, Lima 39 (Coordenadas Google Maps)
//
// Agencia Shalom de origen por defecto = MegaPlaza Independencia (id 532 del
// catálogo oficial de agencias: "LIMA / LIMA / INDEPENDENCIA / MEGAPLAZA INDEPENDENCIA",
// isOrigin:true). Alternativa fija de Samir: Calle A con Av. Industrial (#588).
// Se puede sobreescribir por entorno con SHALOM_ORIGIN_AGENCY_ID.
const DEFAULT_SHALOM_ORIGIN_AGENCY_ID = 532;

export const SHALOM_ORIGIN_AGENCIES = [
  {
    id: 532,
    name: 'MEGAPLAZA INDEPENDENCIA',
    label: 'MegaPlaza Independencia (#532)',
  },
  {
    id: 588,
    name: 'CALLE A CON AV INDUSTRIAL',
    label: 'Calle A con Av. Industrial (#588)',
  },
] as const;

/**
 * Id de agencia de origen Shalom para FUSE.
 * Default 532 (MegaPlaza Independencia) · override SHALOM_ORIGIN_AGENCY_ID.
 * Un valor no entero o no positivo se ignora y se usa el default (nunca NaN).
 */
export function resolveShalomOriginAgencyId(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = Number(env.SHALOM_ORIGIN_AGENCY_ID);
  return Number.isInteger(raw) && raw > 0 ? raw : DEFAULT_SHALOM_ORIGIN_AGENCY_ID;
}

const FUSE_STORE_ORIGIN = {
  name: 'Tienda FUSE · Los Olivos (Oficina 3)',
  address: 'Calle Manuel Ascencio Segura 307, Los Olivos, Lima 39',
  coords: [-11.996476, -77.064876] as [number, number],
  agencyId: resolveShalomOriginAgencyId(),
};

/**
 * Origen visible y metadatos de despacho para Olva Courier (S4):
 * Independencia (ubigeo 150112 — OLVA LIMA), jamás Lurín.
 */
export const FUSE_OLVA_ORIGIN = {
  name: OLVA_ORIGIN_DISPLAY_LABEL,
  ubigeo: '150112',
  coords: [-11.9906, -77.0575] as [number, number],
};

/** Agencia de origen FUSE usada al emitir guías (MegaPlaza Independencia, id 532). */
export const FUSE_ORIGIN_AGENCY_ID = FUSE_STORE_ORIGIN.agencyId;

// ---------------------------------------------------------------------------
// Catálogo REAL de agencias Shalom (556 agencias).
//
// Se reutiliza el JSON que ya vive en el repo
// (apps/web/src/lib/shipping/data/shalom-agencies.json): NUNCA se copia ni se
// duplican los datos. Se lee en tiempo de ejecución con fs.readFileSync
// buscando el archivo subiendo desde el módulo compilado (apps/api/dist/…)
// o desde el fuente (jest), así funciona igual en dev, test y producción.
// ---------------------------------------------------------------------------
export interface ShalomAgency {
  id: number;
  name: string;
  fullName?: string;
  department?: string;
  province?: string;
  district?: string;
  address?: string;
  lat?: number;
  lng?: number;
  isOrigin?: boolean;
  isDestination?: boolean;
}

const SHALOM_AGENCIES_RELATIVE_PATH = path.join(
  'apps',
  'web',
  'src',
  'lib',
  'shipping',
  'data',
  'shalom-agencies.json',
);

function findShalomAgenciesFile(): string {
  const fromEnv = process.env.SHALOM_AGENCIES_JSON;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  let dir = __dirname;
  for (let i = 0; i < 12; i++) {
    const candidate = path.join(dir, SHALOM_AGENCIES_RELATIVE_PATH);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(
    `SHALOM_AGENCIES_NOT_FOUND: no se encontró ${SHALOM_AGENCIES_RELATIVE_PATH} ` +
      `(buscado desde ${__dirname}). Sin el catálogo real no se resuelven agencias.`,
  );
}

let shalomAgenciesCache: ShalomAgency[] | null = null;

/** Catálogo real de agencias Shalom (leído una vez y cacheado). */
export function loadShalomAgencies(): ShalomAgency[] {
  if (!shalomAgenciesCache) {
    shalomAgenciesCache = JSON.parse(
      fs.readFileSync(findShalomAgenciesFile(), 'utf8'),
    ) as ShalomAgency[];
  }
  return shalomAgenciesCache;
}

/** Normaliza para comparar: sin acentos, sin puntuación, mayúsculas, espacios simples. */
const normalizeAgencyText = (value: unknown): string =>
  String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();

/** Sucursal "principal" del catálogo (PRINCIPAL · CENTRAL · MATRIZ · CABECERA). */
const isPrincipalBranch = (normalizedName: string): boolean =>
  /^(PRINCIPAL|CENTRAL|MATRIZ|CABECERA)$/.test(normalizedName);

/**
 * Agencia Shalom de DESTINO para un texto de destino real (distrito/ciudad
 * que devuelve Shopify: `city` y, en su defecto, `province`).
 *
 * T20 — sustituye a la resolución vieja por ÍNDICE de lista (que asignaba
 * «Chiclayo» a un pedido cuyo destino real era Chincha / id 23). Reglas:
 *  1. solo agencias con isDestination:true;
 *  2. coincidencia EXACTA primero: distrito → provincia → departamento → nombre;
 *  3. si no, coincidencia difusa (única) como último recurso;
 *  4. con empate: sucursal homónima (el nombre contiene el destino) →
 *     sucursal principal (PRO/PRINCIPAL/…);
 *  5. empate de DISTRITO: todas las candidatas están en el mismo distrito
 *     (misma ciudad) → se elige de forma determinista (menor id): jamás cambia
 *     de ciudad y la misma entrada da siempre la misma agencia;
 *  6. empate a nivel provincia/departamento (no se sabe el distrito) o sin
 *     ninguna coincidencia → null: NUNCA se adivina y la emisión falla
 *     honestamente con 400.
 */
const STOP_WORDS = new Set(['DE', 'DEL', 'LA', 'LAS', 'LO', 'LOS', 'EL', 'EN', 'Y', 'PROVINCIA']);

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Agencia Shalom de destino geográficamente más cercana a unas coordenadas
 * reales (lat, lng) devueltas por Shopify. Si ninguna agencia está dentro de
 * `maxDistanceKm` (25 km por defecto), devuelve null para jamás asignar otra ciudad.
 */
export function findNearestShalomAgencyByCoords(
  lat: number,
  lng: number,
  maxDistanceKm = 25,
  provinceHint?: string | null,
): ShalomAgency | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
    return null;
  }
  const normalizedHint = normalizeAgencyText(provinceHint)
    .split(' ')
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t))
    .join(' ');

  const pool = loadShalomAgencies().filter(
    (a) =>
      a.isDestination === true &&
      typeof a.lat === 'number' &&
      typeof a.lng === 'number' &&
      Number.isFinite(a.lat) &&
      Number.isFinite(a.lng) &&
      !(a.lat === 0 && a.lng === 0) &&
      (!normalizedHint ||
        normalizeAgencyText(a.department).includes(normalizedHint) ||
        normalizeAgencyText(a.province).includes(normalizedHint) ||
        normalizedHint.includes(normalizeAgencyText(a.department))),
  );

  let best: ShalomAgency | null = null;
  let bestDist = Infinity;
  for (const agency of pool) {
    const dist = haversineKm(lat, lng, agency.lat as number, agency.lng as number);
    if (dist < bestDist) {
      bestDist = dist;
      best = agency;
    }
  }
  return best && bestDist <= maxDistanceKm ? best : null;
}

/**
 * Cuenta cuántas agencias Shalom activas de destino existen para un distrito
 * o provincia exactos (normalizados). Sirve para detectar ciudades multi-sede
 * (ej. Huaraz: 2, Lima: 143) y mostrar una etiqueta honesta sin adivinar sede.
 */
export function countShalomDestinationAgencies(locationText?: string | null): number {
  const query = normalizeAgencyText(locationText);
  if (!query) return 0;
  return loadShalomAgencies().filter(
    (a) =>
      a.isDestination === true &&
      (normalizeAgencyText(a.district) === query || normalizeAgencyText(a.province) === query),
  ).length;
}

export function assignShalomAgencyId(destinationText?: string | null): number | null {
  const query = normalizeAgencyText(destinationText);
  if (!query) return null;

  const pool = loadShalomAgencies().filter((a) => a.isDestination === true);

  const tiers: Array<[string, (a: ShalomAgency) => boolean]> = [
    ['district', (a) => normalizeAgencyText(a.district) === query],
    ['province', (a) => normalizeAgencyText(a.province) === query],
    ['department', (a) => normalizeAgencyText(a.department) === query],
    ['name', (a) => normalizeAgencyText(a.name) === query],
  ];

  let tier = '';
  let matched: ShalomAgency[] = [];
  for (const [name, test] of tiers) {
    matched = pool.filter(test);
    if (matched.length > 0) {
      tier = name;
      break;
    }
  }

  if (matched.length === 0) {
    // Fuzzy 1: el texto aparece completo en nombre/distrito/provincia/departamento.
    const fuzzy = pool.filter((a) => {
      const haystack = [a.name, a.district, a.province, a.department]
        .map(normalizeAgencyText)
        .join(' ');
      return haystack.includes(query);
    });
    if (fuzzy.length === 1) return fuzzy[0].id;

    // Fuzzy 2: coincidencia por palabras independientes (ej. "Ate Santa Clara"
    // contra "SANTA CLARA" + "ATE-VITARTE"). Solo se acepta si es única o si
    // todas las candidatas pertenecen al mismo distrito.
    const queryTokens = query
      .split(' ')
      .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
    if (queryTokens.length >= 2) {
      const tokenMatches = pool.filter((a) => {
        const words = [a.name, a.district, a.province, a.department]
          .map(normalizeAgencyText)
          .join(' ')
          .split(' ')
          .filter(Boolean);
        return queryTokens.every((qt) => words.some((w) => w === qt || w.startsWith(qt)));
      });
      if (tokenMatches.length === 1) return tokenMatches[0].id;
      if (tokenMatches.length > 1) {
        const distinctDistricts = new Set(tokenMatches.map((a) => normalizeAgencyText(a.district)));
        if (distinctDistricts.size === 1) {
          return tokenMatches.map((a) => a.id).sort((a, b) => a - b)[0];
        }
      }
    }
    return null;
  }

  // Si la consulta coincide con un distrito único que también es nombre de
  // provincia con múltiples agencias destino (ej. Huaraz: 125 en HUARAZ y 732
  // en INDEPENDENCIA), la ciudad es ambigua: no se auto-elige una sede.
  if (tier === 'district' && matched.length === 1) {
    const provinceMatches = pool.filter((a) => normalizeAgencyText(a.province) === query);
    if (provinceMatches.length > 1) return null;
    return matched[0].id;
  }

  if (matched.length === 1) return matched[0].id;

  const homonym = matched.filter((a) => normalizeAgencyText(a.name).includes(query));
  if (homonym.length === 1) return homonym[0].id;

  const principal = matched.filter((a) => isPrincipalBranch(normalizeAgencyText(a.name)));
  if (principal.length === 1) return principal[0].id;

  // Múltiples agencias en el mismo distrito/provincia/departamento sin
  // desambiguador único (homónima ni principal) → null: jamás se adivina.
  return null;
}

// ---------------------------------------------------------------------------
// Padrón de agencias usado SOLO por el listado (GET /shipping/shipments) para
// pintar la ficha del envío: el journal no guarda la dirección del
// destinatario, así que el listado no puede resolverla. NUNCA se usa para
// emitir guías: la emisión resuelve el destino con assignShalomAgencyId
// (catálogo real).
// ---------------------------------------------------------------------------
const PROVINCIA_AGENCIES = [
  { id: 102, name: 'Chiclayo · Bolognesi 456', dept: 'LAMBAYEQUE', lat: -6.7714, lng: -79.8409 },
  { id: 23, name: 'Trujillo · Mansiche 320', dept: 'LA LIBERTAD', lat: -8.1116, lng: -79.0287 },
  { id: 35, name: 'Arequipa · Parra 210', dept: 'AREQUIPA', lat: -16.4090, lng: -71.5375 },
  { id: 27, name: 'Piura · Sánchez Cerro 1120', dept: 'PIURA', lat: -5.1945, lng: -80.6328 },
  { id: 58, name: 'Cusco · Terminal Huancaro', dept: 'CUSCO', lat: -13.5319, lng: -71.9675 },
  { id: 75, name: 'Huancayo · Terminal Real 890', dept: 'JUNIN', lat: -12.0651, lng: -75.2049 },
  { id: 85, name: 'Tacna · Terminal Leguía 412', dept: 'TACNA', lat: -18.0146, lng: -70.2536 },
  { id: 19, name: 'Huaura · Salaverry Huacho', dept: 'LIMA', lat: -11.1067, lng: -77.6050 },
  { id: 22, name: 'Cañete · San Vicente', dept: 'LIMA', lat: -13.0769, lng: -76.3869 },
];

const LIMA_AGENCIES = [
  { id: 45, name: 'Lima · Las Conchitas', dept: 'LIMA', lat: -12.0125, lng: -77.0850 },
  { id: 60, name: 'Lima · Huaycán Entrada', dept: 'LIMA', lat: -12.0160, lng: -76.8450 },
  { id: 43, name: 'Lima · Jr. Raymondi 113', dept: 'LIMA', lat: -12.061098, lng: -77.034431 },
  { id: 55, name: 'Lima · Gamarra Centro', dept: 'LIMA', lat: -12.0655, lng: -77.0140 },
  { id: 71, name: 'Lima · Los Olivos Mayolo', dept: 'LIMA', lat: -11.9920, lng: -77.0720 },
];

/**
 * Resolución de courier compartida entre GET /shipping/shipments y
 * POST /shipping/shipments/:orderNumber/{emit-guide,register-guide}.
 *
 * T19b — regla de consistencia del usuario («Emitir guía con Olva» jamás
 * puede emitir con Shalom). Orden de preferencia, NUNCA el índice de la lista:
 *   a) `shipping_carrier` persistido en el pedido (lo escribe confirm-quote con
 *      el courier ELEGIDO en la fase 1);
 *   b) el courier que el llamador pide explícitamente en el request;
 *   c) la modalidad real del pedido (doc 49 → recojo · variante 454 → Shalom ·
 *      453 u otra → Olva).
 * Si (a) y (b) CONFLICTAN → 400 con mensaje honesto: nunca se elige uno en
 * silencio.
 */
type CarrierValue = 'shalom' | 'olva' | 'recojo';

export interface CarrierResolutionOrder {
  orderNumber?: string;
  documentTypeId: number | null;
  shippingServiceVariantId?: number | null;
  /** Columna shipping_carrier (ADD ONLY con SQL plano); null si nunca se cotizó. */
  shipping_carrier?: string | null;
  /** Título del método de envío en Shopify (ej. "LIMA Y CALLAO (SHALOM)"). */
  shippingTitle?: string | null;
}

const normalizeCarrier = (value: unknown): 'shalom' | 'olva' | null => {
  const v = String(value ?? '').trim().toLowerCase();
  return v === 'shalom' || v === 'olva' ? v : null;
};

/** Nombre de negocio del courier (para mensajes honestos). */
export function courierDisplayName(carrier: unknown): string {
  if (carrier === 'olva') return 'Olva Courier';
  if (carrier === 'shalom') return 'Shalom Pro';
  if (carrier === 'recojo') return 'Recojo en Tienda';
  return '—';
}

/**
 * Etiqueta de origen visible en FUSE Control según el courier:
 * - Olva: OLVA LIMA (Independencia) — ubigeo 150112 (nunca LURIN).
 * - Shalom / Recojo: Tienda FUSE · Los Olivos (Oficina 3).
 */
export function resolveShipmentOriginLabel(carrier: CarrierValue): string {
  return carrier === 'olva' ? FUSE_OLVA_ORIGIN.name : FUSE_STORE_ORIGIN.name;
}

const stripAccents = (value: unknown): string =>
  String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');

/**
 * S34-API — Detección defensiva de courier (`shalom` | `olva`) en texto libre
 * (`customerCarrierHint` persistido, `customerAddress`).
 * Address2 de Shopify NO se pasa aquí: es la línea 2 de la dirección.
 * Nunca clasifica "(Recojo en agencia)" como recojo en tienda cuando existe un
 * token explícito de courier (`SHALOM` / `OLVA`).
 */
export function detectCarrierFromFreeText(
  ...texts: Array<string | null | undefined>
): 'shalom' | 'olva' | null {
  for (const raw of texts) {
    const normalized = stripAccents(raw).trim();
    if (!normalized) continue;
    if (/\bSHALOM\b/i.test(normalized)) return 'shalom';
    if (/\bOLVA\b/i.test(normalized)) return 'olva';
  }
  return null;
}

/**
 * S34-API — Extrae la referencia de agencia escrita después de `SHALOM` en texto
 * libre (ej. `"Santa Beatriz C-1 SHALOM AV.PACHACUTEC (Recojo en agencia) WANCHAQ · Cuzco"`
 * -> `"AV.PACHACUTEC WANCHAQ"`), eliminando ruido como `(Recojo en agencia)`.
 */
export function extractShalomAgencyHint(
  ...texts: Array<string | null | undefined>
): string | null {
  for (const raw of texts) {
    const text = String(raw ?? '').trim();
    if (!text) continue;
    const match = /\bSHALOM\b/i.exec(stripAccents(text));
    if (!match) continue;
    let tail = text.slice(match.index + match[0].length);
    tail = tail.replace(/^[\s:,\-·•|/]+/, '');
    tail = tail.replace(/\(\s*recojo\s+en\s+(?:agencia|tienda)\s*\)/gi, ' ');
    tail = tail.replace(/\brecojo\s+en\s+(?:agencia|tienda)\b/gi, ' ');
    tail = tail.replace(/\s+/g, ' ').trim();
    if (/\s+[·•|]\s+/.test(tail)) {
      const beforeSep = tail.split(/\s+[·•|]\s+/)[0].trim();
      if (beforeSep) tail = beforeSep;
    }
    tail = tail.replace(/^[\s:,\-·•|/]+|[\s:,\-·•|/]+$/g, '').replace(/\s+/g, ' ').trim();
    if (tail) return tail;
  }
  return null;
}

/** Modalidad real de Shopify (último recurso de la resolución). */
export function modalityCarrier(order: CarrierResolutionOrder): CarrierValue {
  if (isPickupDocumentType(order.documentTypeId)) return 'recojo';
  const title = normalizeAgencyText(order.shippingTitle);
  if (title) {
    if (/\bSHALOM\b/.test(title)) return 'shalom';
    if (/\bOLVA\b/.test(title)) return 'olva';
    if (/\bRECOJO\b/.test(title)) return 'recojo';
  }
  return order.shippingServiceVariantId === 454 ? 'shalom' : 'olva';
}

/**
 * Resuelve el courier de las acciones de guía (ver contrato arriba).
 * Lanza BadRequestException (400) ante un conflicto persistido vs. solicitado.
 */
export function assignCarrier(
  order: CarrierResolutionOrder,
  requested?: string | null,
): CarrierValue {
  // Recojo en tienda no lleva courier de paquetería: manda el documento.
  if (isPickupDocumentType(order.documentTypeId)) return 'recojo';

  const persisted = normalizeCarrier(order.shipping_carrier);
  const ask = normalizeCarrier(requested);
  if (persisted && ask && persisted !== ask) {
    throw new BadRequestException(
      `${order.orderNumber ?? 'Este pedido'} ya está cotizado como ${courierDisplayName(persisted)} ` +
        `y la solicitud pide ${courierDisplayName(ask)}: FUSE no cambia el courier a escondidas. ` +
        `Para usar ${courierDisplayName(ask)} hay que volver a cotizar el pedido con esa courier.`,
    );
  }

  return persisted ?? ask ?? modalityCarrier(order);
}

@Injectable()
export class ShipmentMapperService {
  private readonly logger = new Logger(ShipmentMapperService.name);

  constructor(
    private readonly prisma: PrismaService,
    /** Fuente del destino REAL por pedido (T23). Sin ella → «Destino: pendiente». */
    @Optional()
    @Inject(ORDER_DESTINATION_SOURCE)
    private readonly destinationSource?: OrderDestinationSource,
  ) {}

  /**
   * T23 — destino real de un lote de pedidos (UNA sola consulta a la fuente).
   * Cualquier fallo → mapa vacío: el listado muestra «Destino: pendiente»
   * en lugar de un destino inventado por posición de lista.
   */
  private async loadRealDestinations(
    orderNumbers: string[],
  ): Promise<Record<string, OrderDestination>> {
    try {
      return (await this.destinationSource?.getDestinations(orderNumbers)) ?? {};
    } catch (err: any) {
      this.logger.warn(`[SHIPMENTS] Destino real no disponible: ${err.message}`);
      return {}; 
    }
  }

  /**
   * Mapea órdenes reales del journal a su envío (courier, guía, timeline).
   * Lógica compartida: la usa GET /api/shipping/shipments y el historial
   * de la venta (GET /api/sales/orders/:orderId/history).
   */
  /**
   * Guías reales ya emitidas (columnas shipping_* añadidas con SQL plano).
   * El listado muestra lo que la courier devolvió, no el guión calculado.
   */
  private async loadPersistedGuides(): Promise<Map<string, any>> {
    try {
      const rows: any[] = await this.prisma.$queryRaw`
        SELECT id, shipping_carrier, shipping_guide_number, shipping_security_code,
               shipping_flow_state
          FROM orders_journal
         WHERE shipping_guide_number IS NOT NULL
      `;
      return new Map(rows.map((r) => [r.id, r]));
    } catch {
      return new Map();
    }
  }

  /**
   * Couriers ya elegidos/confirmados en el pedido (confirm-quote o emisión).
   * Sin esta lectura el listado volvería a adivinar por posición.
   */
  private async loadPersistedCarriers(): Promise<Map<string, string>> {
    try {
      const rows: any[] = await this.prisma.$queryRaw`
        SELECT id, shipping_carrier
          FROM orders_journal
         WHERE shipping_carrier IS NOT NULL
      `;
      return new Map(rows.map((r) => [r.id, r.shipping_carrier]));
    } catch {
      return new Map();
    }
  }

  private async loadPersistedContacts(): Promise<
    Map<
      string,
      { address: string | null; district: string | null; phone: string | null; carrierHint: string | null }
    >
  > {
    try {
      const rows: any[] = await this.prisma.$queryRaw`
        SELECT id, customer_address, customer_district, customer_phone, customer_carrier_hint
          FROM orders_journal
         WHERE customer_address IS NOT NULL
            OR customer_district IS NOT NULL
            OR customer_phone IS NOT NULL
            OR customer_carrier_hint IS NOT NULL
      `;
      return new Map(
        rows.map((r) => [
          r.id,
          {
            address: r.customer_address ?? null,
            district: r.customer_district ?? null,
            phone: r.customer_phone ?? null,
            carrierHint: r.customer_carrier_hint ?? null,
          },
        ]),
      );
    } catch {
      return new Map();
    }
  }

  /**
   * HU-007 CA-5 — retención por contracargo de cada pedido del listado
   * (columna AÑADIDA con SQL plano; si la base no la tiene → sin retención).
   */
  private async loadFraudHolds(): Promise<
    Map<string, { held: boolean; reason: string | null }>
  > {
    try {
      const rows: any[] = await this.prisma.$queryRaw`
        SELECT id, fraud_hold, fraud_hold_reason
          FROM orders_journal
      `;
      return new Map(
        rows.map((r) => [
          r.id,
          { held: r.fraud_hold === true, reason: r.fraud_hold_reason ?? null },
        ]),
      );
    } catch {
      return new Map();
    }
  }

  /**
   * Petición P2/P3 — elección de entrega del cliente persistida en la ingesta
   * (columnas delivery_* añadidas con SQL plano). Manda sobre el hint legado:
   * precarga courier/agencia y marca conflicto o agencia no encontrada.
   */
  private async loadDeliveryChoices(): Promise<
    Map<
      string,
      {
        deliveryMode: string | null;
        courier: 'shalom' | 'olva' | null;
        branchId: string | null;
        branchName: string | null;
        branchAddress: string | null;
        branchDepartment: string | null;
        conflict: boolean;
        branchFound: boolean | null;
      }
    >
  > {
    try {
      const rows: any[] = await this.prisma.$queryRaw`
        SELECT id, delivery_mode, delivery_courier, delivery_branch_id,
               delivery_branch_name, delivery_branch_address,
               delivery_branch_department, delivery_choice_conflict,
               delivery_branch_found
          FROM orders_journal
         WHERE delivery_mode IS NOT NULL
      `;
      return new Map(
        rows.map((r) => [
          r.id,
          {
            deliveryMode: r.delivery_mode ?? null,
            courier:
              r.delivery_courier === 'shalom' || r.delivery_courier === 'olva'
                ? r.delivery_courier
                : null,
            branchId: r.delivery_branch_id ?? null,
            branchName: r.delivery_branch_name ?? null,
            branchAddress: r.delivery_branch_address ?? null,
            branchDepartment: r.delivery_branch_department ?? null,
            conflict: r.delivery_choice_conflict === true,
            branchFound: r.delivery_branch_found ?? null,
          },
        ]),
      );
    } catch {
      return new Map();
    }
  }

  /**
   * T28 — eventos de COURIER reales (audit_logs): la ÚNICA fuente del
   * timeline del listado. Sin emisión real → sin eventos (vacío honesto):
   * el timeline viejo era un guión de 6 pasos inventado («DNI Validado en
   * Padrón Nacional», «Guía Shalom Pro Emitida»…) para pedidos sin guía.
   */
  private async loadRealGuideEvents(): Promise<
    Map<string, Array<{ actionCode: string; createdAt: Date; guideNumber: string | null }>>
  > {
    try {
      const rows: any[] = await this.prisma.$queryRaw`
        SELECT "targetRef", "actionCode", "createdAt",
               "payloadDiff"->>'guideNumber' AS "guideNumber"
          FROM audit_logs
         WHERE "actionCode" IN ('GUIDE_EMITTED', 'GUIDE_REGISTERED_MANUALLY')
         ORDER BY "createdAt" ASC
      `;
      const map = new Map<
        string,
        Array<{ actionCode: string; createdAt: Date; guideNumber: string | null }>
      >();
      for (const row of rows ?? []) {
        const list = map.get(row.targetRef) ?? [];
        list.push({
          actionCode: String(row.actionCode),
          createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt),
          guideNumber: row.guideNumber ?? null,
        });
        map.set(row.targetRef, list);
      }
      return map;
    } catch (err: any) {
      this.logger.warn(`[SHIPMENTS] Timeline courier real no disponible: ${err.message}`);
      return new Map();
    }
  }

  async listShipments(orderNumber?: string) {
    // 1. Consultar órdenes reales desde la base de datos PostgreSQL
    const rawDbOrders = await this.prisma.orderJournal.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const targetOrderNumber = String(orderNumber ?? '').trim();
    let scopedOrders = rawDbOrders;
    if (targetOrderNumber) {
      const matches = rawDbOrders.filter(
        (o: any) =>
          o.orderNumber === targetOrderNumber || o.bsaleSerialNumber === targetOrderNumber,
      );
      if (matches.length > 0) {
        scopedOrders = matches;
      } else {
        let direct: any = null;
        const oj = this.prisma.orderJournal as any;
        if (typeof oj.findFirst === 'function') {
          direct =
            (await oj.findFirst({
              where: { orderNumber: targetOrderNumber },
              orderBy: { createdAt: 'desc' },
            })) ??
            (await oj.findFirst({
              where: { bsaleSerialNumber: targetOrderNumber },
              orderBy: { createdAt: 'desc' },
            }));
        }
        scopedOrders = direct ? [direct] : [];
      }
      if (scopedOrders.length === 0) {
        return { total: 0, items: [] };
      }
    }
    const parseOrderNum = (num: unknown): number => {
      const n = Number(String(num ?? '').replace(/\D/g, ''));
      return Number.isFinite(n) && n > 0 ? n : 0;
    };
    const dbOrders = [...scopedOrders].sort((a: any, b: any) => {
      const na = parseOrderNum(a.orderNumber);
      const nb = parseOrderNum(b.orderNumber);
      if (na !== nb) return nb - na;
      const ta = new Date(a.shopifyCreatedAt || a.paidAt || a.createdAt || 0).getTime();
      const tb = new Date(b.shopifyCreatedAt || b.paidAt || b.createdAt || 0).getTime();
      return tb - ta;
    });
    // Guías reales emitidas por la courier (si existen, mandan sobre el cálculo)
    const realGuides = await this.loadPersistedGuides();
    // Couriers elegidos/confirmados en el pedido (T19b: la resolución es la
    // MISMA que usan emit-guide/register-guide — el listado nunca contradice a
    // las acciones de guía)
    const persistedCarriers = await this.loadPersistedCarriers();
    // HU-007 CA-5 — retención por contracargo (columna fraud_hold, SQL plano):
    // el listado muestra el estado RETENIDO real, no un estado local de UI.
    const fraudHolds = await this.loadFraudHolds();
    // Petición P2/P3 — elección de entrega del cliente (atributos/Address2).
    const deliveryChoices = await this.loadDeliveryChoices();
    // Contacto/dirección real persistida en BD como respaldo ante fallas de Shopify.
    const persistedContacts = await this.loadPersistedContacts();
    // T28 — eventos de courier REALES (audit_logs): único timeline posible
    const guideEvents = await this.loadRealGuideEvents();
    // T23 — destino REAL de todos los pedidos del listado (dirección de la
    // orden). Sin destino real → «Destino: pendiente» (cero destinos deducidos).
    const destinations = await this.loadRealDestinations(
      dbOrders.map((o) => o.orderNumber),
    );

    // 2. Mapear cada orden real con su transportista asignado (Shalom vs Olva vs Recojo)
    const shipments = dbOrders.map((order) => {
      const isProvincia = order.shippingServiceVariantId === 454;
      const isLimaEnvio = order.shippingServiceVariantId === 453;
      const isRecojo = isPickupDocumentType(order.documentTypeId);

      const destinationInfo = destinations[order.orderNumber] ?? {};
      const persistedContact = persistedContacts.get(order.id);
      const rawAddress = String(destinationInfo.address ?? persistedContact?.address ?? '').trim();
      const rawDistrict = String(destinationInfo.city ?? persistedContact?.district ?? '').trim();
      // BSale rows may already store the attributes reversed. Resolve them at
      // read time so existing orders benefit without a database backfill.
      const bsaleAddress =
        String(order.source ?? '').toUpperCase() === 'BSALE'
          ? resolveBsaleAddress({ address: rawAddress, district: rawDistrict })
          : null;
      const bsaleDeliveryAddress = bsaleAddress?.deliveryAddress ?? null;
      const streetAddress = bsaleAddress ? (bsaleAddress.street ?? '') : rawAddress;
      const city = bsaleAddress ? (bsaleAddress.district ?? '') : rawDistrict;
      const province = bsaleAddress
        ? (bsaleAddress.province ?? '')
        : String(destinationInfo.province ?? '').trim();
      const hasCustomerCoords =
        typeof destinationInfo.latitude === 'number' &&
        typeof destinationInfo.longitude === 'number' &&
        Number.isFinite(destinationInfo.latitude) &&
        Number.isFinite(destinationInfo.longitude);

      // Elección del cliente en la pantalla intermedia (P2 atributos >
      // P3 Address2 estricto), persistida en la ingesta: manda sobre el hint
      // legado. Sin elección → hint de siempre (AGENCIA BSale/texto libre).
      const deliveryChoice = deliveryChoices.get(order.id) ?? null;
      const customerCarrierHint = persistedContact?.carrierHint || null;
      const preferredCarrier =
        deliveryChoice?.courier ??
        detectCarrierFromFreeText(customerCarrierHint, rawAddress, bsaleDeliveryAddress);

      // Asignación de Courier: la elegida en la cotización → elección del cliente/hint persistido
      // → método real de Shopify → variante 453/454.
      const realGuide = realGuides.get(order.id);
      const hasRealGuide = Boolean(realGuide?.shipping_guide_number);
      const persistedCarrier = persistedCarriers.get(order.id) ?? null;
      const carrier = assignCarrier({
        ...order,
        shipping_carrier: persistedCarrier ?? (!isRecojo ? preferredCarrier : null),
        shippingTitle: destinationInfo.shippingTitle ?? null,
      });

      const shalomAgencyHint =
        !isRecojo && carrier === 'shalom'
          ? extractShalomAgencyHint(customerCarrierHint, rawAddress, bsaleDeliveryAddress)
          : null;

      // Teléfono REAL de la orden (Shopify o respaldo persistido). Sin él → null:
      // FUSE jamás deriva un número del DNI.
      const phone = String(destinationInfo.phone ?? persistedContact?.phone ?? '').trim();

      const shalomLocationLabel = city || province;
      const shalomAgencyCount =
        !isRecojo && carrier === 'shalom'
          ? countShalomDestinationAgencies(shalomLocationLabel)
          : 0;

      let realAgency: ShalomAgency | null = null;
      if (!isRecojo) {
        const realAgencyId =
          (shalomAgencyHint ? assignShalomAgencyId(shalomAgencyHint) : null) ??
          (city ? assignShalomAgencyId(city) : null) ??
          (province ? assignShalomAgencyId(province) : null);
        realAgency =
          realAgencyId !== null
            ? loadShalomAgencies().find((a) => a.id === realAgencyId) ?? null
            : hasCustomerCoords && !(carrier === 'shalom' && shalomAgencyCount > 1)
              ? findNearestShalomAgencyByCoords(
                  destinationInfo.latitude as number,
                  destinationInfo.longitude as number,
                  25,
                  province || null,
                )
              : null;
      }

      // P2.3 — precarga de la agencia elegida por el cliente (Shalom): si el
      // catálogo la resuelve, manda sobre la deducida por ciudad/coordenadas.
      // Si no existe (branchFound=false) NO se pisa nada: la elección queda
      // visible para el operador vía los campos delivery* del retorno.
      if (
        !isRecojo &&
        carrier === 'shalom' &&
        deliveryChoice?.deliveryMode === 'courier_branch' &&
        deliveryChoice.branchId
      ) {
        const chosen = loadShalomAgencies().find(
          (a) => String(a.id) === String(deliveryChoice.branchId),
        );
        if (chosen) realAgency = chosen;
      }

      const locationLine = [city, province && province !== city ? province : null]
        .filter(Boolean)
        .join(' · ');
      const homeDestination =
        bsaleDeliveryAddress || [streetAddress, locationLine].filter(Boolean).join(' · ');

      const destination = isRecojo
        ? 'Tienda FUSE · Los Olivos (Oficina 3)'
        : carrier === 'shalom' && realAgency
          ? `${realAgency.name} · ${city || province || realAgency.district} (agencia ${realAgency.id})`
          : carrier === 'shalom' && shalomAgencyCount > 1
            ? `Sede por confirmar · ${shalomLocationLabel} (${shalomAgencyCount} sedes Shalom)`
            : homeDestination || 'Destino: pendiente';

      // Estado REAL — solo el flujo real manda:
      //   · sin guía emitida (envío) → PENDIENTE honesto («por emitir»),
      //     aunque la venta esté COMPLETED: el listado jamás pinta pasos de
      //     courier que no ocurrieron (bug T28: #1731 salía ENTREGADO con la
      //     guía «#103141731» inventada);
      //   · retención de pago (estado fiscal real) → RETENIDO (no se oculta);
      //   · con GUÍA REAL emitida → «GUÍA EMITIDA» (o EN TRÁNSITO si el flujo
      //     real ya despachó): la venta NUNCA declara una entrega de courier
      //     que solo la courier puede confirmar (el estado real está en el
      //     seguimiento de la courier, no en el estado fiscal de la venta);
      //   · recojo en tienda → el estado de la venta (el mostrador es el flujo).
      let status: 'pending' | 'in_transit' | 'delivered' | 'held' = 'pending';
      let statusLabel = 'PENDIENTE';
      let step = 2;
      const flowState = String(realGuide?.shipping_flow_state ?? '').trim();
      const fraudHold = fraudHolds.get(order.id) ?? { held: false, reason: null };

      if (fraudHold.held) {
        // Retención por contracargo (HU-007 CA-5): manda sobre cualquier otro
        // estado — no se emite guía ni se despacha hasta liberarla.
        status = 'held';
        statusLabel = 'RETENIDO';
        step = 6;
      } else if (order.state === 'RECONCILING' || order.state === 'REVIEW_REQUIRED') {
        status = 'held';
        statusLabel = 'RETENIDO';
        step = 6;
      } else if (isRecojo) {
        if (order.state === 'COMPLETED') {
          status = 'delivered';
          statusLabel = 'ENTREGADO';
          step = 6;
        } else if (order.state === 'RECEIVED') {
          status = 'pending';
          statusLabel = 'PENDIENTE';
          step = 2;
        } else {
          status = 'in_transit';
          statusLabel = 'EN TRÁNSITO';
          step = 5;
        }
      } else if (hasRealGuide) {
        status = 'in_transit';
        statusLabel = flowState === 'DISPATCHED' ? 'EN TRÁNSITO' : 'GUÍA EMITIDA';
        step = flowState === 'DISPATCHED' ? 5 : 3;
      }

      // Tarifas oficiales de los 4 métodos de envío configurados en Shopify
      const orderTotalNum = Number(order.grossTotalPen) || 0;
      const isFreeByThreshold = orderTotalNum >= 500;
      let freightPen = 12.0;
      let packageType = 'Caja/Paquete XS';

      if (isRecojo) {
        freightPen = 0.0;
        packageType = 'Recojo en Tienda FUSE (Gratis)';
      } else if (isLimaEnvio) {
        freightPen = isFreeByThreshold ? 0.0 : 12.0;
        packageType = `Lima y Callao (${carrier === 'olva' ? 'Olva' : 'Shalom'})${isFreeByThreshold ? ' · Gratis' : ''}`;
      } else if (isProvincia) {
        freightPen = isFreeByThreshold ? 0.0 : 17.0;
        packageType = `Envío Provincia (${carrier === 'olva' ? 'Olva' : 'Shalom'})${isFreeByThreshold ? ' · Gratis' : ''}`;
      }

      // PIN de recojo — SOLO datos reales y SOLO donde EXISTE:
      //   · guía emitida → el PIN que Shalom devolvió (nunca derivado);
      //   · recojo en tienda → clave de presentación por DNI (dato real del
      //     cliente; es la convención del mostrador, no un dato de courier);
      //   · envío sin guía → null: «PIN: se genera con la guía»;
      //   · OLVA (envío a domicilio) → SIEMPRE null: no existe PIN en Olva,
      //     ni aunque una fila vieja guarde un security_code.
      const cleanDoc = (order.customerDniRuc || '').replace(/\D/g, '');
      const securityCodeRaw: string | null = hasRealGuide
        ? realGuide.shipping_security_code || null
        : isRecojo
          ? cleanDoc.slice(-4) || null
          : null;
      const securityCode: string | null = carrier === 'olva' ? null : securityCodeRaw;

      // Número de guía — SOLO el real. Sin guía → null (la tarjeta muestra
      // «Guía: pendiente de emisión»). El formato derivado del NÚMERO DEL
      // PEDIDO era datos falsos (bug T28: #1731 → «#103141731» de Shalom y
      // «01431731-26» de Olva, guías que nunca existieron).
      const guideNumber: string | null = hasRealGuide
        ? realGuide.shipping_guide_number
        : isRecojo
          ? `REC-${order.orderNumber.replace(/\D/g, '')}`
          : null;

      // ETA — la única real es la de la courier (endpoint de seguimiento);
      // el listado jamás pinta una hora inventada («Mañana 08:30 AM»).
      const eta: string | null = isRecojo ? 'Disponible en Tienda' : null;

      const carrierLabel = isRecojo ? 'Tienda FUSE' : courierDisplayName(carrier);

      // Timeline — SOLO eventos reales de la guía QUE ESTÁ PERSISTIDA
      // (emisión/registro auditados con ese mismo número). Las emisiones
      // anteriores que ya no son la guía del pedido no se pintan: serían
      // pasos de otra guía. Sin emisión real → vacío honesto: cero pasos
      // de courier fabricados.
      const timeline = (guideEvents.get(order.id) ?? [])
        .filter((ev) => Boolean(guideNumber) && ev.guideNumber === guideNumber)
        .map((ev, index) => ({
          step: String(index + 1),
          title:
            ev.actionCode === 'GUIDE_REGISTERED_MANUALLY'
              ? 'Guía registrada manualmente'
              : `Guía ${carrierLabel} emitida`,
          detail: `Guía ${guideNumber}${securityCode ? ` · PIN ${securityCode}` : ''}`,
          time: ev.createdAt.toLocaleTimeString('es-PE', {
            hour: '2-digit',
            minute: '2-digit',
          }),
          state: 'completed' as const,
        }));

      return {
        id: order.id,
        carrier,
        orderNumber: order.orderNumber,
        guideNumber,
        securityCode,
        customerName: order.customerName,
        customerDoc: `DNI: ${order.customerDniRuc}`,
        customerPhone: phone || null,
        origin: resolveShipmentOriginLabel(carrier),
        originAgencyId: resolveShalomOriginAgencyId(),
        originUbigeo: carrier === 'olva' ? FUSE_OLVA_ORIGIN.ubigeo : null,
        originCoords:
          carrier === 'olva' ? FUSE_OLVA_ORIGIN.coords : FUSE_STORE_ORIGIN.coords,
        destination,
        destinationAddress: bsaleDeliveryAddress || streetAddress || null,
        destinationDistrict: city || null,
        destinationProvince: province || null,
        customerCarrierHint,
        preferredCarrier,
        // Petición P2/P3 — elección del cliente (precarga editable + avisos).
        deliveryMode: deliveryChoice?.deliveryMode ?? null,
        deliveryCourier: deliveryChoice?.courier ?? null,
        deliveryBranchId: deliveryChoice?.branchId ?? null,
        deliveryBranchName: deliveryChoice?.branchName ?? null,
        deliveryBranchAddress: deliveryChoice?.branchAddress ?? null,
        deliveryBranchDepartment: deliveryChoice?.branchDepartment ?? null,
        deliveryChoiceConflict: deliveryChoice?.conflict ?? false,
        deliveryBranchFound: deliveryChoice?.branchFound ?? null,
        shalomAgencyHint,
        // El id de agencia solo aplica a envíos SHALOM (entrega en agencia):
        // en Olva (domicilio) es 0, la ciudad real es el destino.
        destinationAgencyId: carrier === 'shalom' ? realAgency?.id ?? 0 : 0,
        destCoords: isRecojo
          ? FUSE_STORE_ORIGIN.coords
          : carrier === 'shalom' &&
              typeof realAgency?.lat === 'number' &&
              typeof realAgency?.lng === 'number'
            ? [realAgency.lat, realAgency.lng]
            : hasCustomerCoords
              ? [destinationInfo.latitude as number, destinationInfo.longitude as number]
              : typeof realAgency?.lat === 'number' && typeof realAgency?.lng === 'number'
                ? [realAgency.lat, realAgency.lng]
                : FUSE_STORE_ORIGIN.coords,
        status,
        statusLabel,
        /** HU-007 CA-5 — retención por contracargo real persistida en BD. */
        fraudHold: fraudHold.held,
        fraudHoldReason: fraudHold.reason,
        eta,
        currentStep: step,
        packageType,
        amountPen: freightPen,
        orderTotalPen: Number(order.grossTotalPen) || 0.0,
        weightKg: isRecojo ? 0.0 : 0.6,
        timeline,
        createdAt: order.createdAt.toISOString(),
        updatedAt: order.updatedAt.toISOString(),
      };
    });

    return {
      total: shipments.length,
      items: shipments,
    };
  }
}
