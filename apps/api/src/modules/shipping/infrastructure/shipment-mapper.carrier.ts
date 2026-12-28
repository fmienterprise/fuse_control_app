/**
 * Reglas de courier para las acciones de guía — módulo extraído de
 * `shipment-mapper.service.ts` (G-06): etiqueta de origen por courier,
 * detección de courier desde texto libre, hint de agencia Shalom, modalidad
 * real de Shopify y asignación con guard de conflicto persistido vs. pedido.
 */
import { BadRequestException } from '@nestjs/common';
import { OLVA_ORIGIN_DISPLAY_LABEL } from '../../../shared/adapters/olva/olva-shipping.adapter';
import { isOperationalPickup, isOperationalShipping } from '../../../shared/utils/bsale-document-type';
import { courierDisplayName, normalizeCarrier } from '../domain/courier-display';
import {
  FUSE_OLVA_ORIGIN,
  FUSE_STORE_ORIGIN,
  normalizeAgencyText,
  stripAccents,
} from './shipment-mapper.shalom-agencies';
type CarrierValue = 'shalom' | 'olva' | 'recojo';

export interface CarrierResolutionOrder {
  orderNumber?: string;
  documentTypeId: number | null;
  shippingServiceVariantId?: number | null;
  /** Columna shipping_carrier (ADD ONLY con SQL plano); null si nunca se cotizó. */
  shipping_carrier?: string | null;
  /** Título del método de envío en Shopify (ej. "LIMA Y CALLAO (SHALOM)"). */
  shippingTitle?: string | null;
}

/**
 * Etiqueta de origen visible en FUSE Control según el courier:
 * - Olva: OLVA LIMA (Independencia) — ubigeo 150112 (nunca LURIN).
 * - Shalom / Recojo: Tienda FUSE · Los Olivos (Oficina 3).
 */
export function resolveShipmentOriginLabel(carrier: CarrierValue): string {
  return carrier === 'olva' ? FUSE_OLVA_ORIGIN.name : FUSE_STORE_ORIGIN.name;
}

/**
 * S34-API — Detección defensiva de courier (`shalom` | `olva`) en texto libre
 * (`customerCarrierHint` persistido, `customerAddress`).
 * Address2 de Shopify NO se pasa aquí: es la línea 2 de la dirección.
 * Nunca clasifica "(Recojo en agencia)" como recojo en tienda cuando existe un
 * token explícito de courier (`SHALOM` / `OLVA`).
 */
export function detectCarrierFromFreeText(
  ...texts: Array<string | null | undefined>
): 'shalom' | 'olva' | null {
  for (const raw of texts) {
    const normalized = stripAccents(raw).trim();
    if (!normalized) continue;
    if (/\bSHALOM\b/i.test(normalized)) return 'shalom';
    if (/\bOLVA\b/i.test(normalized)) return 'olva';
  }
  return null;
}

/**
 * S34-API — Extrae la referencia de agencia escrita después de `SHALOM` en texto
 * libre (ej. `"Santa Beatriz C-1 SHALOM AV.PACHACUTEC (Recojo en agencia) WANCHAQ · Cuzco"`
 * -> `"AV.PACHACUTEC WANCHAQ"`), eliminando ruido como `(Recojo en agencia)`.
 */
export function extractShalomAgencyHint(
  ...texts: Array<string | null | undefined>
): string | null {
  for (const raw of texts) {
    const text = String(raw ?? '').trim();
    if (!text) continue;
    const match = /\bSHALOM\b/i.exec(stripAccents(text));
    if (!match) continue;
    let tail = text.slice(match.index + match[0].length);
    tail = tail.replace(/^[\s:,\-·•|/]+/, '');
    tail = tail.replace(/\(\s*recojo\s+en\s+(?:agencia|tienda)\s*\)/gi, ' ');
    tail = tail.replace(/\brecojo\s+en\s+(?:agencia|tienda)\b/gi, ' ');
    tail = tail.replace(/\s+/g, ' ').trim();
    if (/\s+[·•|]\s+/.test(tail)) {
      const beforeSep = tail.split(/\s+[·•|]\s+/)[0].trim();
      if (beforeSep) tail = beforeSep;
    }
    tail = tail.replace(/^[\s:,\-·•|/]+|[\s:,\-·•|/]+$/g, '').replace(/\s+/g, ' ').trim();
    if (tail) return tail;
  }
  return null;
}

/** Modalidad real de Shopify (último recurso de la resolución). */
export function modalityCarrier(
  order: CarrierResolutionOrder & { delivery_mode?: string | null },
): CarrierValue {
  if (isOperationalPickup(order.documentTypeId, order.delivery_mode)) return 'recojo';
  const overriddenToShipping = isOperationalShipping(order.documentTypeId, order.delivery_mode);
  const title = normalizeAgencyText(order.shippingTitle);
  if (title) {
    if (/\bSHALOM\b/.test(title)) return 'shalom';
    if (/\bOLVA\b/.test(title)) return 'olva';
    if (/\bRECOJO\b/.test(title) && !overriddenToShipping) return 'recojo';
  }
  return order.shippingServiceVariantId === 454 ? 'shalom' : 'olva';
}

/**
 * Resuelve el courier de las acciones de guía (ver contrato arriba).
 * Lanza BadRequestException (400) ante un conflicto persistido vs. solicitado.
 */
export function assignCarrier(
  order: CarrierResolutionOrder & { delivery_mode?: string | null },
  requested?: string | null,
): CarrierValue {
  // Recojo en tienda no lleva courier de paquetería: manda el documento o el override operativo.
  if (isOperationalPickup(order.documentTypeId, order.delivery_mode)) return 'recojo';

  const persisted = normalizeCarrier(order.shipping_carrier);
  const ask = normalizeCarrier(requested);
  if (persisted && ask && persisted !== ask) {
    throw new BadRequestException(
      `${order.orderNumber ?? 'Este pedido'} ya está cotizado como ${courierDisplayName(persisted)} ` +
        `y la solicitud pide ${courierDisplayName(ask)}: FUSE no cambia el courier a escondidas. ` +
        `Para usar ${courierDisplayName(ask)} hay que volver a cotizar el pedido con esa courier.`,
    );
  }

  return persisted ?? ask ?? modalityCarrier(order);
}
