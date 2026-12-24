/**
 * Matemática del flete en las conversiones de modalidad: al AGREGAR envío
 * el total del pedido sube (la emisión representa lo cobrado); al QUITAR
 * envío el total baja en lo que valían las líneas de servicio, sin bajar de
 * cero. Importes a 2 decimales, como el resto de la superficie monetaria.
 */

export interface ShippingServiceLineView {
  isShippingService?: boolean | null;
  shopifyUnitPricePen?: unknown;
  quantity?: unknown;
  allocatedDiscountPen?: unknown;
}

/** Importe cobrado por las líneas de servicio de envío de un pedido. */
export function sumShippingServiceLines(lines: readonly ShippingServiceLineView[]): number {
  const raw = lines.reduce((acc: number, line) => {
    const unit = Number(line.shopifyUnitPricePen ?? 0);
    const qty = Number(line.quantity ?? 1);
    const disc = Number(line.allocatedDiscountPen ?? 0);
    return acc + Math.max(0, unit * qty - disc);
  }, 0);
  return Number(raw.toFixed(2));
}

/** Total actual + flete agregado (2 decimales); undefined si no hay flete. */
export function addShippingToGross(
  grossTotalPen: unknown,
  addedShippingAmountPen: number,
): number | undefined {
  const currentGross = Number(grossTotalPen ?? 0);
  if (addedShippingAmountPen > 0 && Number.isFinite(currentGross)) {
    return Number((currentGross + addedShippingAmountPen).toFixed(2));
  }
  return undefined;
}

/** Total actual − flete descontado (2 decimales, piso en 0). */
export function removeShippingFromGross(
  grossTotalPen: unknown,
  removedShippingAmountPen: number,
): number | undefined {
  const currentGross = Number(grossTotalPen ?? 0);
  if (removedShippingAmountPen > 0 && Number.isFinite(currentGross)) {
    return Number(Math.max(0, currentGross - removedShippingAmountPen).toFixed(2));
  }
  return undefined;
}
