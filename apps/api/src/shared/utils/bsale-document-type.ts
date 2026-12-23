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

/**
 * True when an order operates under the Store Pickup flow: either born as an
 * RT BSale document (49/51) OR switched operationally from shipping to store
 * pickup before dispatch (`delivery_mode = 'store_pickup'`), without mutating
 * the fiscal `documentTypeId`.
 */
export function isOperationalPickup(
  documentTypeId: number | null | undefined,
  deliveryMode?: string | null,
): boolean {
  return (
    isPickupDocumentType(documentTypeId) ||
    String(deliveryMode ?? '').trim().toLowerCase() === 'store_pickup'
  );
}
