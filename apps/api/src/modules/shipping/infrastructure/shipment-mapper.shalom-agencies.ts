/**
 * Catálogo REAL de agencias Shalom (556 agencias) y asignación de agencia de
 * destino — módulo extraído de `shipment-mapper.service.ts` (G-06): origen
 * oficial FUSE, lectura del JSON de agencias, helpers de texto/geografía y
 * asignación por distrito/provincia. Sin Prisma: el servicio delega aquí.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { OLVA_ORIGIN_DISPLAY_LABEL } from '../../../shared/adapters/olva/olva-shipping.adapter';

/** Normaliza tildes/mayúsculas para comparar texto libre (S34-API). */
export const stripAccents = (value: unknown): string =>
  String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');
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

export const FUSE_STORE_ORIGIN = {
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
export const normalizeAgencyText = (value: unknown): string =>
  String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();

/** Sucursal "principal" del catálogo (PRINCIPAL · CENTRAL · MATRIZ · CABECERA). */
export const isPrincipalBranch = (normalizedName: string): boolean =>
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

export interface ShalomDestinationInput {
  agencyHint?: string | null;
  street?: string | null;
  city?: string | null;
  province?: string | null;
  deliveryAddress?: string | null;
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
