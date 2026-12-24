/**
 * F5 hallazgo #1 — el total de un pedido lo calcula el SERVIDOR.
 *
 * Recalculo del total al resolver la revisión de stock con líneas
 * eliminadas: base (`grossTotalPen`) − bruto de las líneas eliminadas
 * (unit × qty − descuento), sin contar las líneas de servicio de envío,
 * piso en 0 y 2 decimales. Es la MISMA matemática que la cola de revisión
 * del navegador mostraba y enviaba (ahora solo previsualiza): el dígito
 * visible no cambia, pero el monto que se persiste sale de aquí y jamás
 * del body del cliente.
 *
 * Toda la aritmética se hace en centavos enteros para no arrastrar el
 * drift de punto flotante (19.99 × 3 = 59.96999999999999 en float).
 * `base − eliminadas` equivale a la suma de las sobrevivientes cuando el
 * base coincide con la suma de líneas, y preserva cualquier ajuste extra
 * que el total ya tuviera (p. ej. flete agregado antes de la revisión).
 */

/** Línea del pedido en la forma que la cola de revisión la conoce. */
export interface OrderTotalLineView {
  id?: unknown;
  isShippingService?: boolean | null;
  shopifyUnitPricePen?: unknown;
  quantity?: unknown;
  allocatedDiscountPen?: unknown;
}

/** Centavos de un importe monetario; lo no finito aporta 0. */
function toCents(value: unknown): number {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

/**
 * Bruto de una línea en centavos enteros: `max(0, unit × qty − descuento)`,
 * con los mismos guardas que el navegador (qty por defecto 0, lo no finito
 * no aporta).
 */
export function lineGrossCents(line: OrderTotalLineView): number {
  const unit = Number(line.shopifyUnitPricePen ?? 0);
  const qty = Number(line.quantity ?? 0);
  if (!Number.isFinite(unit) || !Number.isFinite(qty)) return 0;
  const disc = Number(line.allocatedDiscountPen ?? 0);
  const discCents = Number.isFinite(disc) ? Math.round(disc * 100) : 0;
  return Math.max(0, Math.round(Math.round(unit * 100) * qty) - discCents);
}

/**
 * Total recalculado del pedido tras eliminar líneas, como string de
 * 2 decimales (el mismo formato que `orders_journal.grossTotalPen`).
 * Las líneas de servicio de envío jamás descuentan: solo las decisiones
 * de producto del operador reducen el total.
 */
export function recalculateOrderTotalPen(
  grossTotalPen: unknown,
  lines: readonly OrderTotalLineView[],
  removedLineIds: readonly string[],
): string {
  const removed = new Set(removedLineIds.map((id) => String(id)));
  const removedCents = lines.reduce((acc, line) => {
    if (line.isShippingService) return acc;
    if (!removed.has(String(line.id))) return acc;
    return acc + lineGrossCents(line);
  }, 0);
  const totalCents = Math.max(0, toCents(grossTotalPen) - removedCents);
  return (totalCents / 100).toFixed(2);
}
