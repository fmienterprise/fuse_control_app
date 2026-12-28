import { isOperationalPickup } from '../../../shared/utils/bsale-document-type';
import { courierDisplayName, normalizeCarrier } from './courier-display';

/** Cambio de courier ANTES de emitir la guía (T28): solo shalom u olva. */
export function parseRequestedCarrier(raw: unknown): 'shalom' | 'olva' | null {
  return normalizeCarrier(String(raw ?? '').trim().toLowerCase());
}

export const INVALID_CARRIER_MESSAGE = "carrier inválido: use 'shalom' u 'olva'.";

export interface CarrierSwitchOrder {
  orderNumber: string;
  documentTypeId: number | null;
  delivery_mode?: string | null;
  shipping_carrier?: string | null;
  shipping_guide_number?: string | null;
}

/**
 * Reglas de negocio del cambio de courier (T28): FUSE jamás cambia la
 * courier de una guía ya emitida ni asigna courier a un recojo en tienda.
 * Devuelve el motivo honesto; la capa de aplicación lo traduce a 400.
 */
export function carrierSwitchRejection(order: CarrierSwitchOrder): string | null {
  if (isOperationalPickup(Number(order.documentTypeId), order.delivery_mode)) {
    return `${order.orderNumber} es recojo en tienda: no lleva courier de paquetería.`;
  }
  const currentGuide = String(order.shipping_guide_number ?? '').trim();
  if (currentGuide) {
    return (
      `${order.orderNumber} ya tiene la guía ${currentGuide} emitida con ` +
      `${courierDisplayName(order.shipping_carrier)}: FUSE no cambia la courier de una guía existente.`
    );
  }
  return null;
}

/** T28 — texto de auditoría del cambio de courier (es-PE). */
export function carrierSwitchAuditText(carrier: string): string {
  return `Courier cambiada a ${courierDisplayName(carrier)} — guía pendiente de emisión`;
}

/** T28 — mensaje de éxito del cambio de courier (es-PE). */
export function carrierSwitchSuccessMessage(carrier: string): string {
  return `Transportista cambiado exitosamente a ${courierDisplayName(carrier)}`;
}

/**
 * T28 — solo el cotizador OFICIAL de Olva está expuesto en POST
 * /api/shipping/quote; cualquier otra courier → 400 honesto.
 */
export function quoteCarrierNotExposedMessage(carrier: string): string {
  return (
    `El cotizador oficial de ${courierDisplayName(carrier)} no está expuesto en esta ruta: ` +
    'POST /api/shipping/quote cotiza OLVA con su tarifario oficial.'
  );
}
