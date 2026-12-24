/**
 * Paridad de precios entre BSale y Shopify (G-04: lógica de negocio que
 * vivía en `inventory.controller.ts`, ahora en dominio puro — ADR-008).
 * Solo lectura: nunca inventa precios; calcula la diferencia al centavo.
 */
export interface InventoryBsalePriceStatus {
  price: number | null;
  netPrice: number | null;
  ok: boolean;
  available: boolean;
  reason?: string;
}

export interface InventoryShopifyPriceStatus {
  price: number | null;
  compareAtPrice: number | null;
  ok: boolean;
  available: boolean;
  reason?: string;
}

export interface InventoryPriceParity {
  aligned: boolean;
  difference: number | null;
}

/**
 * Compara el precio comparable de BSale (price o netPrice) contra el precio
 * publicado de Shopify en centavos enteros para evitar errores de punto
 * flotante. Devuelve `null` cuando alguno de los lados no tiene precio
 * honesto: la ausencia de paridad nunca se disfraza de "alineado".
 */
export function calculatePriceParity(
  bsale: InventoryBsalePriceStatus,
  shopify: InventoryShopifyPriceStatus,
): InventoryPriceParity | null {
  const bsaleComparable = bsale.price ?? bsale.netPrice;
  if (!bsale.ok || !shopify.ok || bsaleComparable === null || shopify.price === null) {
    return null;
  }
  if (!Number.isFinite(bsaleComparable) || !Number.isFinite(shopify.price)) {
    return null;
  }
  const bsaleCents = Math.round(bsaleComparable * 100);
  const shopifyCents = Math.round(shopify.price * 100);
  const diffCents = shopifyCents - bsaleCents;
  const aligned = diffCents === 0;
  const difference = aligned ? 0 : Number((diffCents / 100).toFixed(2));
  return {
    aligned,
    difference,
  };
}
