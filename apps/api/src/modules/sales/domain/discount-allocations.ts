/**
 * Captura REAL de descuentos de checkout de Shopify (HU-004 — decisión del
 * usuario: capturarlos de verdad).
 *
 * Sin esto, `order_lines.allocatedDiscountPen` queda en 0 y cualquier pedido con
 * descuento termina en ORDER_TOTAL_NOT_REPRESENTABLE (el total emitible no
 * representa el total cobrado).
 */

export interface LocalDiscountLine {
  lineId: string;
  shopifyOrderId: string;
  shopifyVariantId: string;
  quantity: number;
  allocatedDiscountPen: number | string | null;
}

export interface DiscountUpdate {
  lineId: string;
  discountPen: number;
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function normalizeId(value: unknown, prefix: string): string {
  const raw = String(value ?? '').trim();
  return raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
}

/** Suma de `discountAllocations` en una línea del GraphQL del poller. */
export function sumGraphqlDiscountAllocations(lineItem: any): number {
  const allocations = Array.isArray(lineItem?.discountAllocations)
    ? lineItem.discountAllocations
    : [];
  const total = allocations.reduce(
    (sum: number, allocation: any) => sum + Number(allocation?.allocatedAmount?.amount ?? 0),
    0,
  );
  return round2(total);
}

/** Suma de `discount_allocations` del webhook (fallback: `total_discount`). */
export function sumWebhookDiscountAllocations(item: any): number {
  const allocations = Array.isArray(item?.discount_allocations) ? item.discount_allocations : [];
  if (allocations.length > 0) {
    const total = allocations.reduce(
      (sum: number, allocation: any) => sum + Number(allocation?.amount ?? 0),
      0,
    );
    return round2(total);
  }
  return round2(Number(item?.total_discount ?? 0));
}

/**
 * Backfill de líneas legadas: cruza las órdenes de Shopify contra
 * `order_lines` por shopifyOrderId + variante + cantidad y devuelve los
 * updates solo para líneas cuyo descuento local todavía es 0.
 * Cada línea local se consume una sola vez (evita aplicar el mismo descuento
 * dos veces cuando hay líneas repetidas).
 */
export function mapDiscountUpdates(
  shopifyOrders: any[],
  localLines: LocalDiscountLine[],
): DiscountUpdate[] {
  const available = localLines.filter(
    (line) => Number(line.allocatedDiscountPen ?? 0) === 0,
  );
  const consumed = new Set<string>();
  const updates: DiscountUpdate[] = [];

  for (const order of shopifyOrders ?? []) {
    const shopifyOrderId = normalizeId(order?.id, 'gid://shopify/Order/');
    const nodes = Array.isArray(order?.lineItems)
      ? order.lineItems
      : order?.lineItems?.nodes ?? [];

    for (const line of nodes) {
      const discountPen = sumGraphqlDiscountAllocations(line);
      if (!(discountPen > 0)) continue;

      const shopifyVariantId = normalizeId(
        line?.variant?.id ?? line?.variantId,
        'gid://shopify/ProductVariant/',
      );
      const quantity = Number(line?.quantity ?? 0);

      const target = available.find(
        (local) =>
          !consumed.has(local.lineId) &&
          local.shopifyOrderId === shopifyOrderId &&
          local.shopifyVariantId === shopifyVariantId &&
          Number(local.quantity) === quantity,
      );
      if (!target) continue;

      consumed.add(target.lineId);
      updates.push({ lineId: target.lineId, discountPen });
    }
  }

  return updates;
}
