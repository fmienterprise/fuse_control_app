/**
 * Código del comprobante BSale que el operador reconoce (`TK08-1077`) en
 * mensajes y observaciones. El id interno de BSale solo se usa como
 * respaldo cuando todavía no hay código; sin comprobante se nombra como
 * «el comprobante».
 */
export function bsaleDocRef(
  order: { bsaleSerialNumber?: string | null } | null | undefined,
  documentId: number | null,
): string {
  const serial = String(order?.bsaleSerialNumber ?? '').trim();
  if (serial) return serial;
  return documentId ? `#${documentId}` : 'el comprobante';
}
