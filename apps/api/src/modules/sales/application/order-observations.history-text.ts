/**
 * Texto visible del historial fusionado de observaciones (T28).
 *
 * Funciones PURAS de narración: convierten el `actionCode` + `payloadDiff`
 * de `audit_logs` en texto llano para la UI (contrato T19e: «cero jerga
 * técnica en la UI renderizada»). Sin I/O ni estado: `OrderObservationsService`
 * delega aquí al armar `history()`.
 */

const BULTO_LABELS: Record<string, string> = {
  sobre: 'Sobre',
  caja_xs: 'Caja XS',
  caja_s: 'Caja S',
  caja_m: 'Caja M',
};

const ZONA_LABELS: Record<string, string> = {
  lima: 'Lima / Callao',
  provincia: 'Provincia',
};

const prettifyBusinessText = (text: string): string =>
  text
    .replace(/\bcaja_xs\b/gi, 'Caja XS')
    .replace(/\bcaja_s\b/gi, 'Caja S')
    .replace(/\bcaja_m\b/gi, 'Caja M')
    .replace(/·\s*sobre\s*·/gi, '· Sobre ·')
    .replace(/·\s*lima\s*·/gi, '· Lima / Callao ·')
    .replace(/·\s*provincia\s*·/gi, '· Provincia ·');

const AUDIT_TEXT_BY_CODE: Record<string, (p: Record<string, unknown>) => string> = {
  GUIDE_EMITTED: (p) =>
    `Guía emitida${p.guideNumber ? ` — guía ${p.guideNumber}` : ''}${
      p.carrier === 'olva'
        ? ' · Olva Courier'
        : p.carrier === 'shalom'
          ? ' · Shalom Pro'
          : ''
    }`,
  GUIDE_REGISTERED_MANUALLY: (p) =>
    `Guía registrada manualmente${p.guideNumber ? ` — guía ${p.guideNumber}` : ''}`,
  QUOTE_CONFIRMED: (p) => {
    const bulto = BULTO_LABELS[String(p.bulto || '').toLowerCase()] || String(p.bulto || '');
    const zona = ZONA_LABELS[String(p.zona || '').toLowerCase()] || String(p.zona || '');
    const parts = [bulto, zona, p.tariffPen ? String(p.tariffPen) : ''].filter(Boolean);
    return `Cotización confirmada${parts.length ? ` — ${parts.join(' · ')}` : ''}`;
  },
  ORDER_PREPARED: () => 'Pedido alistado en almacén',
  ORDER_DISPATCHED: () => 'Pedido despachado con la courier',
  ORDER_DELIVERED_STORE: () => 'Pedido entregado en tienda',
  SHIPPING_FLOW_RESET: (p) =>
    `Flujo de envío reiniciado al paso 1${p.previousGuide ? ` (guía previa ${p.previousGuide})` : ''}`,
  SHIPPING_FLOW_REVERTED: (p) =>
    `Flujo retrocedido a fase inicial${p.previousGuideNumber ? ` (guía previa ${p.previousGuideNumber})` : ''}${p.reason ? ` — ${p.reason}` : ''}`,
  DELIVERY_MODE_CHANGED_TO_PICKUP: (p) =>
    `Cambiado de Envío a Recojo en tienda${p.reason ? ` — ${p.reason}` : ''}`,
  DELIVERY_MODE_CHANGED_TO_SHIPPING: (p) =>
    `Cambiado de Recojo en tienda a Envío${p.reason ? ` — ${p.reason}` : ''}`,
  BSALE_DISPATCH_VOIDED_AND_REVERTED: (p) =>
    `Despacho BSale${p.previousDispatchSerial ? ` ${p.previousDispatchSerial}` : ''} anulado y pedido retrocedido${p.reason ? ` — ${p.reason}` : ''}`,
  ORDER_FRAUD_HELD: (p) =>
    `Pedido retenido por contracargo${p.reason ? ` — ${p.reason}` : ''}`,
  ORDER_FRAUD_RELEASED: () => 'Retención por contracargo liberada',
  CARRIER_SWITCHED: () => 'Courier del envío actualizada',
  ORDER_STOCK_OVERRIDE_APPROVED: () => 'Stock físico confirmado en tienda para emitir en BSale',
  ORDER_VARIANT_REPLACED: () => 'Prenda o talla cambiada antes de emitir en BSale',
  ORDER_CANCELLED_REVIEW: () => 'Pedido cancelado en revisión sin emitir en BSale',
  ORDER_REISSUED_AFTER_VOID: () => 'Pedido habilitado para re-emisión tras anulación en BSale',
  SALE_DOCUMENT_EMITTED: () => 'Comprobante emitido en BSale',
  SALE_EMISSION_FAILED: () => 'Emisión en BSale fallida — la venta local no se ve afectada',
  REFLECTION_PENDING: () => 'Pendiente de reflejar en BSale',
  OBSERVATION_ADDED: () => 'Observación registrada',
  OBSERVATION_DELETED: () => 'Observación eliminada',
  OBSERVATION_MIRRORED_CLIENT: () => 'Observación copiada a BSale',
  OBSERVATION_MIRROR_FAILED: () => 'La observación no se pudo copiar a BSale',
  OBSERVATION_IMPORTED_FROM_BSALE: () => 'Observación importada desde BSale',
  SHALOM_SESSION_IMPORTED: () => 'Sesión de Shalom conectada',
};

/**
 * T28 — texto de negocio para los códigos de auditoría que NO traen `text`.
 * El historial NUNCA expone códigos técnicos: la emisión/registro de guía y
 * los eventos de BSale se narran en español llano con sus datos reales.
 */
export const auditHistoryText = (
  actionCode: string,
  payload: Record<string, unknown>,
): string => {
  if (typeof payload.text === 'string' && payload.text) {
    return prettifyBusinessText(payload.text);
  }
  return AUDIT_TEXT_BY_CODE[actionCode]?.(payload) ?? 'Evento operativo registrado';
};
