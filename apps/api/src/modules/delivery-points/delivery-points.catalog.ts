import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { DeliveryCourier } from './domain/courier-param';

// El vocabulario de couriers pertenece al dominio; se reexporta aquí para
// que la API pública de este módulo no cambie para sus consumidores.
export type { DeliveryCourier };

/**
 * P1/P4 — Catálogo público de puntos de entrega (Olva + Shalom).
 *
 * Fuente única operativa (la misma que ya usan el mapper de envíos y la UI):
 *  - Shalom: `apps/web/src/lib/shipping/data/shalom-agencies.json` (556).
 *    Su `id` ES el `ter_id` oficial de Shalom (`shalom-terminals-official.json`,
 *    569 terminales): el catálogo web excluye las 13 sin coordenadas.
 *  - Olva: `apps/web/src/lib/shipping/data/olva-agencies.json` (412).
 *    Su `id` es el id público de agencia Olva.
 * Ambos ids son únicos y estables entre regeneraciones porque son los ids
 * propios de cada courier (P4). Quien regenere un JSON debe preservar `id`
 * por punto; si un punto desaparece, las órdenes viejas con ese branch_id se
 * conservan con aviso visible (nunca se descartan en silencio).
 */

export interface DeliveryPoint {
  courier: DeliveryCourier;
  id: string;
  name: string;
  address: string;
  department: string;
  province: string;
  district: string;
  lat: number;
  lng: number;
  schedule: string | null;
  ubigeo: string | null;
}

export interface DeliveryPointsCatalog {
  catalogVersion: string;
  counts: { shalom: number; olva: number };
  shalom: DeliveryPoint[];
  olva: DeliveryPoint[];
}

export const DELIVERY_POINTS_RELATIVE_DIR = path.join(
  'apps',
  'web',
  'src',
  'lib',
  'shipping',
  'data',
);

const SHALOM_FILE = 'shalom-agencies.json';
const OLVA_FILE = 'olva-agencies.json';

function findCatalogFile(envKeys: string[], fileName: string): string {
  for (const key of envKeys) {
    const fromEnv = process.env[key];
    if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  }
  let dir = __dirname;
  for (let i = 0; i < 12; i++) {
    const candidate = path.join(dir, DELIVERY_POINTS_RELATIVE_DIR, fileName);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(
    `DELIVERY_POINTS_NOT_FOUND: no se encontró ${fileName} bajo ${DELIVERY_POINTS_RELATIVE_DIR} (buscado desde ${__dirname}). Sin el catálogo real no se publican puntos de entrega.`,
  );
}

function toFiniteNumber(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function cleanText(value: unknown): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeShalom(raw: any): DeliveryPoint | null {
  const lat = toFiniteNumber(raw?.lat);
  const lng = toFiniteNumber(raw?.lng);
  if (lat === null || lng === null || (lat === 0 && lng === 0)) return null;
  return {
    courier: 'shalom',
    id: String(raw.id),
    name: cleanText(raw.name),
    address: cleanText(raw.address),
    department: cleanText(raw.department),
    province: cleanText(raw.province),
    district: cleanText(raw.district),
    lat,
    lng,
    schedule: cleanText(raw.openingHours) || null,
    ubigeo: raw.ubigeo ? String(raw.ubigeo) : null,
  };
}

function normalizeOlva(raw: any): DeliveryPoint | null {
  const lat = toFiniteNumber(raw?.lat);
  const lng = toFiniteNumber(raw?.lng);
  if (lat === null || lng === null || (lat === 0 && lng === 0)) return null;
  return {
    courier: 'olva',
    id: String(raw.id),
    name: cleanText(raw.name),
    address: cleanText(raw.address),
    department: cleanText(raw.department),
    province: cleanText(raw.province),
    district: cleanText(raw.district),
    lat,
    lng,
    schedule: null,
    ubigeo: raw.ubigeo ? String(raw.ubigeo) : null,
  };
}

let catalogCache: DeliveryPointsCatalog | null = null;

export function loadDeliveryPointsCatalog(): DeliveryPointsCatalog {
  if (catalogCache) return catalogCache;

  const shalomPath = findCatalogFile(
    ['DELIVERY_POINTS_SHALOM_JSON', 'SHALOM_AGENCIES_JSON'],
    SHALOM_FILE,
  );
  const olvaPath = findCatalogFile(
    ['DELIVERY_POINTS_OLVA_JSON', 'OLVA_AGENCIES_JSON'],
    OLVA_FILE,
  );

  const shalomRawText = fs.readFileSync(shalomPath, 'utf8');
  const olvaRawText = fs.readFileSync(olvaPath, 'utf8');

  const shalom = (JSON.parse(shalomRawText) as any[])
    .map(normalizeShalom)
    .filter((p): p is DeliveryPoint => p !== null)
    .sort((a, b) => Number(a.id) - Number(b.id) || a.id.localeCompare(b.id));
  const olva = (JSON.parse(olvaRawText) as any[])
    .map(normalizeOlva)
    .filter((p): p is DeliveryPoint => p !== null)
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));

  // catalog_version: hash corto y estable del contenido fuente. Cambia solo
  // cuando cambia algún JSON del catálogo (detecta actualizaciones en el tema).
  const hash = crypto
    .createHash('sha256')
    .update(shalomRawText)
    .update('\n---OLVA---\n')
    .update(olvaRawText)
    .digest('hex')
    .slice(0, 16);

  catalogCache = {
    catalogVersion: hash,
    counts: { shalom: shalom.length, olva: olva.length },
    shalom,
    olva,
  };
  return catalogCache;
}

/**
 * Resuelve un branch_id del cliente contra el catálogo vigente (P2/P3/P4).
 * Nunca lanza: si el catálogo no puede leerse devuelve null y la elección se
 * conserva sin validar (branchFound queda desconocido, no "inexistente").
 */
export function findDeliveryPoint(
  courier: string | null | undefined,
  branchId: string | null | undefined,
): DeliveryPoint | null {
  const c = String(courier ?? '')
    .trim()
    .toLowerCase();
  const id = String(branchId ?? '').trim();
  if ((c !== 'shalom' && c !== 'olva') || !id) return null;
  try {
    const catalog = loadDeliveryPointsCatalog();
    return catalog[c].find((p) => p.id === id) ?? null;
  } catch {
    return null;
  }
}
