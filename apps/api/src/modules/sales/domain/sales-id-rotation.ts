/**
 * Rotación de `salesId` tras anular un comprobante BSale: cada re-emisión
 * acota el sufijo `-R<n>` en uno (`SHOPIFY-1906…-R1`, `-R2`, …). Un salesId
 * sin sufijo R parte en `-R1`; un `-R9` avanza a `-R10`.
 *
 * La rotación solo aplica cuando el cambio exige anular el comprobante
 * previo (la llamada decide `previousDocId`); este dominio solo calcula el
 * siguiente id a partir del actual.
 */
export function rotateSalesId(salesId: string): string {
  const rMatch = salesId.match(/^(.*)-R(\d+)$/);
  return rMatch ? `${rMatch[1]}-R${Number(rMatch[2]) + 1}` : `${salesId}-R1`;
}
