/** Límite INT4 de Postgres: los ids de variante de BSale deben caber en él. */
export const PG_INT4_MAX = 2_147_483_647;

/**
 * Parsea un id crudo de variante BSale a entero acotado a INT4 positivo.
 * `null` cuando no es un entero seguro dentro del rango (p. ej. un id
 * Shopify de 64 bits): el caller no debe filtrar `bsaleVariantId` con él.
 */
export function parseBsaleInt4Id(rawId: string): number | null {
  if (!rawId || !/^\d+$/.test(rawId)) return null;
  const n = Number(rawId);
  if (!Number.isSafeInteger(n) || n <= 0 || n > PG_INT4_MAX) return null;
  return n;
}

/**
 * Normaliza el id de variante de Shopify: recorta espacios y elimina el
 * prefijo `gid://shopify/ProductVariant/` cuando existe.
 */
export function cleanShopifyVariantId(rawId: string | null | undefined): string {
  const trimmed = String(rawId ?? '').trim();
  const prefix = 'gid://shopify/ProductVariant/';
  return trimmed.startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed;
}
