/**
 * Orden de exhibición y paginación del listado de ventas (panel /sales):
 *
 * 1. Entre pedidos SHOPIFY con número web (`#1747`) manda el correlativo
 *    descendente, no la fecha de ingesta.
 * 2. Después manda la fecha de emisión/venta descendente
 *    (emissionDate → shopifyCreatedAt → paidAt → createdAt).
 * 3. El desempate vuelve al correlativo Shopify descendente.
 *
 * La paginación corta el arreglo YA ordenado: `page`/`limit` se parsean
 * igual que antes (limit ausente o no positivo = sin corte).
 */

type OrderDisplayRow = Record<string, any>;

function parseShopifyOrderNum(order: OrderDisplayRow): number {
  if (
    (order.source && order.source !== 'SHOPIFY') ||
    !String(order.orderNumber ?? '')
      .trim()
      .startsWith('#')
  ) {
    return 0;
  }
  const n = Number(String(order.orderNumber ?? '').replace(/\D/g, ''));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function resolveOrderTimestamp(order: OrderDisplayRow): number {
  const rawDate =
    order.emissionDate || order.shopifyCreatedAt || order.paidAt || order.createdAt || 0;
  const ms = new Date(rawDate).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

/** Comparador de exhibición (descendente) del listado de ventas. */
export function compareOrdersForDisplay(
  a: OrderDisplayRow,
  b: OrderDisplayRow,
): number {
  const bothShopify =
    (a.source ?? 'SHOPIFY') === 'SHOPIFY' && (b.source ?? 'SHOPIFY') === 'SHOPIFY';
  if (bothShopify) {
    const na = parseShopifyOrderNum(a);
    const nb = parseShopifyOrderNum(b);
    if (na > 0 && nb > 0 && na !== nb) return nb - na;
  }
  const ta = resolveOrderTimestamp(a);
  const tb = resolveOrderTimestamp(b);
  if (ta !== tb) return tb - ta;
  return parseShopifyOrderNum(b) - parseShopifyOrderNum(a);
}

/** Aplica el orden de exhibición sin mutar el arreglo original. */
export function sortOrdersForDisplay<T extends OrderDisplayRow>(items: readonly T[]): T[] {
  return [...items].sort(compareOrdersForDisplay);
}

/** Corta la página pedida; sin `limit` válido devuelve el arreglo completo. */
export function paginateOrderList<T>(
  items: readonly T[],
  page?: string,
  limit?: string,
): T[] {
  const parsedLimit = limit ? Number(limit) : NaN;
  const parsedPage = page ? Number(page) : 1;
  if (!(Number.isFinite(parsedLimit) && parsedLimit > 0)) return [...items];
  const pageNumber = Math.max(1, Number.isFinite(parsedPage) ? parsedPage : 1);
  return items.slice((pageNumber - 1) * parsedLimit, pageNumber * parsedLimit);
}
