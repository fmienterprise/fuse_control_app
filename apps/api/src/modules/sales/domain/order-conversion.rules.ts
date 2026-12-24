import { isPickupDocumentType } from '../../../shared/utils/bsale-document-type';

/**
 * Reglas de conversión de modalidad del pedido (49 recojo ↔ 50 envío).
 * Devuelven el mensaje EXACTO del contrato HTTP cuando la conversión debe
 * rechazarse, o null cuando el pedido califica. Los códigos
 * (`ALREADY_SHIPPING`, `INVALID_DOCUMENT_TYPE`, …) viajan en el mensaje tal
 * como los consumía el front.
 */

export interface OrderDocumentTypeView {
  orderNumber: string;
  documentTypeId?: number | null;
}

/** RT (49) → Envío (50): rechazo previo a tocar la orden o BSale. */
export function shippingConversionRejection(order: OrderDocumentTypeView): string | null {
  const documentTypeId = order.documentTypeId;
  if (documentTypeId === 51) {
    return (
      `BSALE_REDES_USE_OPERATIONAL_SWITCH: la orden ${order.orderNumber} es de BSale Redes (doc 51) ` +
      'y FUSE Control solo re-emite documentos Web (49/50). ' +
      'Usa «Cambiar a Envío (Shalom / Olva)» sin anular en BSale, ' +
      'o emite el nuevo TK05 directamente en BSale.'
    );
  }
  if (documentTypeId === 50 || documentTypeId === 45) {
    return `ALREADY_SHIPPING: la orden ${order.orderNumber} ya es un envío (documento ${documentTypeId}).`;
  }
  if (documentTypeId !== 49) {
    return (
      `INVALID_DOCUMENT_TYPE: la orden ${order.orderNumber} tiene tipo de documento ${documentTypeId}; ` +
      'solo los recojos Web (49) pueden re-emitirse como envío (50) desde FUSE Control.'
    );
  }
  return null;
}

/** Envío (50) → RT (49): rechazo previo a tocar la orden o BSale. */
export function pickupConversionRejection(order: OrderDocumentTypeView): string | null {
  const documentTypeId = order.documentTypeId;
  if (documentTypeId === 45) {
    return (
      `BSALE_REDES_USE_OPERATIONAL_SWITCH: la orden ${order.orderNumber} es de BSale Redes (doc 45) ` +
      'y FUSE Control solo re-emite documentos Web (49/50). ' +
      'Usa «Cambiar a Recojo en tienda» sin anular en BSale, ' +
      'o emite el nuevo TK09 directamente en BSale.'
    );
  }
  if (isPickupDocumentType(documentTypeId)) {
    return `ALREADY_PICKUP: la orden ${order.orderNumber} ya es un recojo en tienda (documento RT 49/51).`;
  }
  if (documentTypeId !== 50) {
    return (
      `INVALID_DOCUMENT_TYPE: la orden ${order.orderNumber} tiene tipo de documento ${documentTypeId}; ` +
      'solo los envíos Web (50) pueden re-emitirse como recojo en tienda (49) desde FUSE Control.'
    );
  }
  return null;
}
