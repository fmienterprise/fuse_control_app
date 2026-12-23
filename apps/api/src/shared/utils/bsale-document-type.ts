/**
 * BSale document types that mean "Recojo en Tienda" (pickup):
 * 49 (`VENTA WEB RT LN`) and 51 (`RT LN`).
 *
 * Both are genuine RT documents. Every pickup decision must use this predicate
 * instead of comparing against 49 alone, otherwise RT LN sales are treated as
 * courier shipments.
 */
export function isPickupDocumentType(documentTypeId: number | null | undefined): boolean {
  return documentTypeId === 49 || documentTypeId === 51;
}

const SHIPPING_OVERRIDE_MODES = new Set([
  'shipping_override',
  'home_delivery',
  'courier_branch',
]);

/**
 * True when an order operates under the Store Pickup flow:
 * - explicit operational override `delivery_mode = 'store_pickup'`, OR
 * - native RT BSale document (49/51) that has NOT been switched operationally
 *   to shipping (`shipping_override` / `home_delivery` / `courier_branch`).
 */
export function isOperationalPickup(
  documentTypeId: number | null | undefined,
  deliveryMode?: string | null,
): boolean {
  const mode = String(deliveryMode ?? '').trim().toLowerCase();
  if (mode === 'store_pickup') return true;
  if (SHIPPING_OVERRIDE_MODES.has(mode)) return false;
  return isPickupDocumentType(documentTypeId);
}

/**
 * True when an order operates under the Courier Shipping flow:
 * - native shipping BSale document (45/50) not switched to `store_pickup`, OR
 * - native RT document (49/51) operationally switched to shipping
 *   (`shipping_override` / `home_delivery` / `courier_branch`).
 */
export function isOperationalShipping(
  documentTypeId: number | null | undefined,
  deliveryMode?: string | null,
): boolean {
  if (isOperationalPickup(documentTypeId, deliveryMode)) return false;
  const docType = Number(documentTypeId);
  if (docType === 45 || docType === 50) return true;
  const mode = String(deliveryMode ?? '').trim().toLowerCase();
  return SHIPPING_OVERRIDE_MODES.has(mode) && isPickupDocumentType(docType);
}
