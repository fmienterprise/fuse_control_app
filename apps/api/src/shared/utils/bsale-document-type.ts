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
