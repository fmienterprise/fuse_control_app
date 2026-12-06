/**
 * HU-009 — clasificación de observaciones de pedido.
 * "Unir" / "Combinar" → aviso destacado en rojo (UNIR_PEDIDOS).
 * Se comparan en minúsculas y sin acentos para que
 * "Únir el pedido" o "COMBINAR paquetes" también activen el aviso.
 */
export type ObservationKind = 'UNIR_PEDIDOS' | 'OTRO';

export function classifyObservationKind(text: string): ObservationKind {
  const normalized = (text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return normalized.includes('unir') || normalized.includes('combinar')
    ? 'UNIR_PEDIDOS'
    : 'OTRO';
}
