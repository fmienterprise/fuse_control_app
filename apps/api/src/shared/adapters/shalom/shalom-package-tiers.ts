import { ShalomCategoryLimits, ShalomPackage } from './shalom-shipping.adapter';

// ---------------------------------------------------------------------------
// T26 — Bulto POR ENVÍO (criterio del equipo).
//
// El paquete que FUSE emite NO es una constante global: sale de la categoría
// COTIZADA del pedido («Caja XS|S|M|L» en `orders_journal.quote_bulto`).
// Cada tier se traduce a una caja que (a) está CONTENIDA por los límites
// reales de SU categoría y (b) NO cabe en ninguna categoría menor: así
// `selectShalomProduct` la clasifica exactamente en la tier cotizada (y jamás
// se emite algo «más chico» de lo que el equipo cotizó).
//
// Límites REALES del catálogo /envia_ya/products (medidas del portal, ya
// capturadas; ver apps/api/docs/shalom-endpoints-catalogo.md):
//   Sobre/XXS 15×10×10 / 0.25 · XS 15×20×20 / 0.5 · S 20×30×12 / 2
//   M 24×30×20 / 5 · L 42×30×23 / 10   (cm / kg)
//
// Sin tier cotizada (sobre, recojo, vacío, cualquier valor desconocido) →
// null: la llamante cae en SHALOM_PACKAGE (la constante actual, sin cambio de
// comportamiento). SHALOM_PRODUCT_ID sigue siendo el override explícito.
// ---------------------------------------------------------------------------

export type ShalomTierKey = 'xs' | 's' | 'm' | 'l';

/** Orden «de menor a mayor» de las tiers de caja. */
export const SHALOM_TIER_KEYS: readonly ShalomTierKey[] = ['xs', 's', 'm', 'l'];

/** Límites REALES de cada categoría del catálogo Shalom (cm / kg). */
export const SHALOM_TIER_LIMITS: Record<ShalomTierKey, ShalomCategoryLimits> = {
  xs: { widthCm: 15, heightCm: 20, lengthCm: 20, weightKg: 0.5 },
  s: { widthCm: 20, heightCm: 30, lengthCm: 12, weightKg: 2 },
  m: { widthCm: 24, heightCm: 30, lengthCm: 20, weightKg: 5 },
  l: { widthCm: 42, heightCm: 30, lengthCm: 23, weightKg: 10 },
};

/**
 * La caja que se emite para cada tier (cm / kg): dentro de los límites de su
 * categoría y fuera de toda categoría menor.
 *
 *  · XS 14×16×18 / 0.4 → no cabe en Sobre/XXS (18 > 15) ni en S (14 > 12)
 *  · S  20×25×12 / 1.5 → no cabe en XS (25 > 20)
 *  · M  20×25×15 / 0.8 → no cabe en S (15 > 12) — criterio verificado en test
 *  · L  35×28×22 / 6   → no cabe en M (35 > 30) ni por peso (6 > 5)
 */
export const SHALOM_TIER_BOXES: Record<ShalomTierKey, ShalomPackage> = {
  xs: { width: 14, height: 16, length: 18, weight: 0.4 },
  s: { width: 20, height: 25, length: 12, weight: 1.5 },
  m: { width: 20, height: 25, length: 15, weight: 0.8 },
  l: { width: 35, height: 28, length: 22, weight: 6 },
};

/** Normaliza el tier cotizado (id de la calculadora o etiqueta) a su clave. */
export function normalizeShalomTierKey(tier?: string | null): ShalomTierKey | null {
  const raw = String(tier ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return null;

  // «caja xs» · «caja paquete m» · «caja_xs» · «xs» (categorías sin caja, p.
  // ej. «Caja Paquete XXS», NO se recortan a una tier que no son).
  const match = raw.match(
    /^(?:(?:caja|paquete)(?:\s+paquete)?\s+)?(xxs|xs|s|m|l)$/,
  );
  const key = match?.[1];
  if (!key || key === 'xxs') return null;
  return key as ShalomTierKey;
}

/** Etiqueta de negocio del tier («Caja M») para mostrar; null si no es tier. */
export function shalomTierLabel(tier?: string | null): string | null {
  const key = normalizeShalomTierKey(tier);
  return key ? `Caja ${key.toUpperCase()}` : null;
}

/**
 * Caja del envío para la tier cotizada: copia aislada (el caller puede
 * orientarla/girarla sin tocar el catálogo). null → sin tier → constante actual.
 */
export function resolveShalomPackageForTier(tier?: string | null): ShalomPackage | null {
  const key = normalizeShalomTierKey(tier);
  return key ? { ...SHALOM_TIER_BOXES[key] } : null;
}

/**
 * Etiqueta amable de una categoría del catálogo para los mensajes del equipo:
 * «Caja Paquete M» → «Caja M» (el mismo nombre con el que el equipo cotiza);
 * lo que no es caja («Sobre») conserva su nombre.
 */
export function shalomCategoryLabel(title?: string | null): string {
  const raw = String(title ?? '').trim();
  if (!raw) return '';
  const key = normalizeShalomTierKey(raw);
  if (key) return `Caja ${key.toUpperCase()}`;
  // «Caja Paquete XXS» NO es una tier de caja, pero sí conserva su etiqueta.
  const normalized = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (/^(?:(?:caja|paquete)(?:\s+paquete)?\s+)?xxs$/.test(normalized)) return 'Caja XXS';
  return raw;
}
