/**
 * Shared pure mapper for Sales table fiscal and operational shipping states (T2).
 *
 * Separates the fiscal BSale order state (`OrderState`) from the server-owned
 * operational shipping/pickup flow state (`shippingFlowState`, `shippingCarrier`,
 * `shippingGuideNumber`, `fraudHold`), reusing the exact phase rules used by
 * the Sales detail view (`/sales/view`) without inventing an independent state
 * machine or overloading a generic `PENDIENTE` badge.
 */

import { ENVIO_STEPS, RECOJO_STEPS, deriveFlowPhase } from './sales-flow-steps.ts';

export type StatusTone = 'success' | 'info' | 'action' | 'warning' | 'danger' | 'neutral';

export interface SalesOrderStatusInput {
  id: string;
  shopifyOrderId: string;
  orderNumber: string;
  salesId: string;
  state: string;
  /** BSale terminal failure reason; FAILED + BSALE_VOIDED means voided. */
  errorCode?: string | null;
  documentTypeId: number;
  shippingServiceVariantId: number | null;
  bsaleDocumentId: number | null;
  customerDniRuc: string;
  customerName: string;
  grossTotalPen: string;
  paidAt: string;
  shopifyCreatedAt?: string | null;
  /** Origen del pedido: 'SHOPIFY' | 'BSALE'. */
  source?: string | null;
  /** Canal en BSale: 'WEB' | 'REDES' | 'TIENDA'. */
  channel?: string | null;
  shippingFlowState?: string | null;
  shippingCarrier?: string | null;
  shippingGuideNumber?: string | null;
  /** Operational delivery override (e.g. 'store_pickup', 'courier_branch', 'home_delivery'). */
  deliveryMode?: string | null;
  /** Correlativo real del DESPACHO BSale (doc 47), p.ej. `DC01-5158`. */
  shippingDispatchSerial?: string | null;
  shippingSecurityCode?: string | null;
  fraudHold?: boolean | null;
  fraudHoldReason?: string | null;
}

export interface FiscalOrderStatusBadge {
  label: string;
  detail: string;
  tone: StatusTone;
  badgeClassName: string;
}

export interface OperationalShippingStatusBadge {
  /** Actionable phase label aligned with `/sales/view` */
  label: string;
  /** Short contextual caption (phase counter, guide number, or hold reason) */
  detail: string;
  /** Phase index in the modality's flow (1..totalSteps) */
  step: number;
  /** Total steps in the modality's flow (3 for Recojo, 4 for Envío) */
  totalSteps: number;
  /** Canonical CTA / phase label from detail view */
  nextActionLabel: string;
  /** Modality summary ('Recojo en Tienda' | 'Shalom Pro' | 'Olva Courier') */
  channelLabel: string;
  done: boolean;
  held: boolean;
  tone: StatusTone;
  badgeClassName: string;
  dotClassName: string;
}

/**
 * BSale document types that mean "Recojo en Tienda" (pickup):
 * 49 (`VENTA WEB RT LN`) and 51 (`RT LN`). Any other type is a shipping flow.
 *
 * Both are genuine RT documents, so every pickup decision must use this
 * predicate instead of comparing against 49 alone.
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
 * True when an order operates as store pickup:
 * - explicit operational override `deliveryMode === 'store_pickup'`, OR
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
 * True when an order operates under the courier shipping flow:
 * - native shipping BSale document (45/50) not switched to `store_pickup`, OR
 * - native RT document (49/51) operationally switched to shipping.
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

/**
 * Venta en Tienda (mostrador): venta BSale con canal `TIENDA` cuyo documento
 * no es recojo (49/51). Se entrega en el momento de la compra: no tiene
 * flujo operativo de envío ni recojo y su estado operativo queda vacío (S17).
 * Mismo criterio que el badge «Venta en Tienda» de la tabla de ventas.
 */
export function isDirectStoreSale(
  order: Pick<SalesOrderStatusInput, 'documentTypeId'> & {
    source?: string | null;
    channel?: string | null;
    deliveryMode?: string | null;
  },
): boolean {
  if (String(order.source ?? 'SHOPIFY').toUpperCase() !== 'BSALE') return false;
  return (
    String(order.channel ?? '').trim().toUpperCase() === 'TIENDA' &&
    !isOperationalPickup(order.documentTypeId, order.deliveryMode)
  );
}

function resolveCarrier(
  order: Pick<
    SalesOrderStatusInput,
    'documentTypeId' | 'shippingCarrier' | 'shippingServiceVariantId' | 'deliveryMode'
  >,
): 'recojo' | 'shalom' | 'olva' {
  if (isOperationalPickup(order.documentTypeId, order.deliveryMode)) return 'recojo';
  const persisted = String(order.shippingCarrier ?? '').trim().toLowerCase();
  if (persisted === 'shalom') return 'shalom';
  if (persisted === 'olva') return 'olva';
  return order.shippingServiceVariantId === 454 ? 'shalom' : 'olva';
}

function resolveChannelLabel(carrier: 'recojo' | 'shalom' | 'olva'): string {
  if (carrier === 'recojo') return 'Recojo en Tienda';
  if (carrier === 'shalom') return 'Shalom Pro';
  return 'Olva Courier';
}

export function isBsaleVoidedOrder(
  order: Pick<SalesOrderStatusInput, 'state' | 'errorCode'>,
): boolean {
  return (
    String(order.state ?? '').toUpperCase() === 'FAILED' &&
    String(order.errorCode ?? '').trim().toUpperCase() === 'BSALE_VOIDED'
  );
}

function isCancelledOrderState(state: string): boolean {
  return state === 'CANCELLED_NO_STOCK' || state === 'CANCELED' || state === 'CANCELLED';
}

export function deriveFiscalOrderStatus(state: string): FiscalOrderStatusBadge {
  switch (state) {
    case 'COMPLETED':
      return {
        label: 'Emitida en BSale',
        detail: 'Comprobante confirmado',
        tone: 'success',
        badgeClassName: 'bg-emerald-100 text-emerald-800 border border-emerald-200',
      };
    case 'RECONCILING':
      return {
        label: 'Reconciliando',
        detail: 'Conciliando salesId',
        tone: 'info',
        badgeClassName: 'bg-blue-100 text-blue-800 border border-blue-200 animate-pulse',
      };
    case 'REVIEW_REQUIRED':
      return {
        label: 'Requiere Revisión',
        detail: 'Validar cliente/DNI',
        tone: 'warning',
        badgeClassName: 'bg-amber-100 text-amber-800 border border-amber-200',
      };
    case 'VALIDATED':
      return {
        label: 'Validada',
        detail: 'Lista para emitir en BSale',
        tone: 'info',
        badgeClassName: 'bg-sky-100 text-sky-800 border border-sky-200',
      };
    case 'RECEIVED':
      return {
        label: 'Recibida',
        detail: 'En cola de emisión BSale',
        tone: 'neutral',
        badgeClassName: 'bg-neutral-100 text-neutral-700 border border-neutral-200',
      };
    case 'CANCELLED_NO_STOCK':
    case 'CANCELED':
    case 'CANCELLED':
      return {
        label: 'Cancelada',
        detail: 'Sin emisión fiscal',
        tone: 'neutral',
        badgeClassName: 'bg-neutral-100 text-neutral-500 border border-neutral-200',
      };
    case 'FAILED':
      return {
        label: 'Con error',
        detail: 'Revisar emisión BSale',
        tone: 'danger',
        badgeClassName: 'bg-red-100 text-red-800 border border-red-200',
      };
    default:
      return {
        label: 'En proceso',
        detail: 'Procesando orden',
        tone: 'neutral',
        badgeClassName: 'bg-neutral-100 text-neutral-700 border border-neutral-200',
      };
  }
}

export function deriveOperationalShippingStatus(
  order: SalesOrderStatusInput,
): OperationalShippingStatusBadge {
  const carrier = resolveCarrier(order);
  const isRecojo = carrier === 'recojo';
  const totalSteps = isRecojo ? RECOJO_STEPS.length : ENVIO_STEPS.length;
  const channelLabel = resolveChannelLabel(carrier);

  // A voided BSale document is terminal for every source, including Shopify
  // orders emitted by FUSE. It must never derive normal operational actions.
  if (isBsaleVoidedOrder(order)) {
    return {
      label: 'Anulado',
      detail: 'Documento BSale anulado',
      step: 0,
      totalSteps,
      nextActionLabel: 'Sin acciones',
      channelLabel,
      done: false,
      held: false,
      tone: 'neutral',
      badgeClassName: 'bg-neutral-100 text-neutral-500 border border-neutral-200',
      dotClassName: 'bg-neutral-400',
    };
  }

  const guide = String(order.shippingGuideNumber ?? '').trim();
  const hasGuide = Boolean(guide);
  const flowState = String(order.shippingFlowState ?? '').trim() || null;

  // Derive exact phase step using the same rule as `/sales/view` (`derivePhase`)
  const phase = deriveFlowPhase({
    kind: isRecojo ? 'recojo' : 'envio',
    flowState,
    hasGuide,
    carrier,
  });
  const step = phase.n;
  const done = phase.done;

  if (isCancelledOrderState(order.state)) {
    return {
      label: 'Flujo cancelado',
      detail: 'Orden anulada',
      step,
      totalSteps,
      nextActionLabel: 'Sin acciones',
      channelLabel,
      done: false,
      held: false,
      tone: 'neutral',
      badgeClassName: 'bg-neutral-100 text-neutral-500 border border-neutral-200',
      dotClassName: 'bg-neutral-400',
    };
  }

  // Chargeback / fraud hold blocks operational advancement (matches `/sales/view` phase.held)
  if (order.fraudHold === true) {
    const reason = String(order.fraudHoldReason ?? '').trim();
    return {
      label: 'Retención preventiva',
      detail: reason || 'Bloqueado por contracargo',
      step,
      totalSteps,
      nextActionLabel: 'Resolver retención',
      channelLabel,
      done: false,
      held: true,
      tone: 'danger',
      badgeClassName: 'bg-red-50 text-red-800 border border-red-200',
      dotClassName: 'bg-red-600',
    };
  }

  // Fiscal review / reconciliation hold (matches ShipmentMapperService held status)
  if (order.state === 'REVIEW_REQUIRED') {
    return {
      label: 'Validar datos fiscales',
      detail: 'Requiere validación previa',
      step,
      totalSteps,
      nextActionLabel: 'Resolver en bandeja',
      channelLabel,
      done: false,
      held: true,
      tone: 'warning',
      badgeClassName: 'bg-amber-50 text-amber-800 border border-amber-200',
      dotClassName: 'bg-amber-500',
    };
  }

  if (order.state === 'RECONCILING') {
    return {
      label: 'Conciliar comprobante',
      detail: 'Verificando emisión BSale',
      step,
      totalSteps,
      nextActionLabel: 'Conciliar salesId',
      channelLabel,
      done: false,
      held: true,
      tone: 'info',
      badgeClassName: 'bg-purple-50 text-purple-800 border border-purple-200',
      dotClassName: 'bg-purple-600',
    };
  }

  // Venta en Tienda (mostrador): sin flujo ni estado operativo (S17). El
  // comprobante lo cubre el estado fiscal; aquí solo un guion neutro.
  if (isDirectStoreSale(order)) {
    return {
      label: '—',
      detail: '',
      step: 0,
      totalSteps: 0,
      nextActionLabel: 'Sin acciones',
      channelLabel: 'Venta en Tienda',
      done: true,
      held: false,
      tone: 'neutral',
      badgeClassName: 'bg-neutral-100 text-neutral-400 border border-neutral-200',
      dotClassName: 'bg-neutral-300',
    };
  }

  // Terminal states
  if (done) {
    if (flowState === 'DELIVERED_STORE' || isRecojo) {
      return {
        label: 'Entregado en tienda',
        detail: `Fase ${totalSteps}/${totalSteps} · Flujo completado`,
        step: totalSteps,
        totalSteps,
        nextActionLabel: 'Sin acciones',
        channelLabel,
        done: true,
        held: false,
        tone: 'success',
        badgeClassName: 'bg-emerald-100 text-emerald-800 border border-emerald-200',
        dotClassName: 'bg-emerald-600',
      };
    }
    return {
      label: 'Despachado',
      detail: hasGuide ? `Fase ${totalSteps}/${totalSteps} · Guía ${guide}` : `Fase ${totalSteps}/${totalSteps} · ${channelLabel}`,
      step: totalSteps,
      totalSteps,
      nextActionLabel: 'Sin acciones',
      channelLabel,
      done: true,
      held: false,
      tone: 'success',
      badgeClassName: 'bg-emerald-100 text-emerald-800 border border-emerald-200',
      dotClassName: 'bg-emerald-600',
    };
  }

  // Active flow phases aligned verbatim with `/sales/view` hero CTA labels
  if (flowState === 'PREPARED') {
    if (isRecojo) {
      return {
        label: 'Entregar en mostrador',
        detail: `Fase ${step}/${totalSteps} · Listo en tienda`,
        step,
        totalSteps,
        nextActionLabel: 'Entregar en mostrador',
        channelLabel,
        done: false,
        held: false,
        tone: 'info',
        badgeClassName: 'bg-sky-100 text-sky-800 border border-sky-200',
        dotClassName: 'bg-sky-600',
      };
    }
    if (hasGuide) {
      return {
        label: 'Despachar',
        detail: `Fase ${step}/${totalSteps} · Guía ${guide}`,
        step,
        totalSteps,
        nextActionLabel: 'Despachar',
        channelLabel,
        done: false,
        held: false,
        tone: 'info',
        badgeClassName: 'bg-sky-100 text-sky-800 border border-sky-200',
        dotClassName: 'bg-sky-600',
      };
    }
    const courierShort = carrier === 'olva' ? 'Olva' : 'Shalom';
    return {
      label: `Registrar guía ${courierShort}`,
      detail: `Fase ${step}/${totalSteps} · Alistado sin guía`,
      step,
      totalSteps,
      nextActionLabel: `Emitir guía con ${courierShort}`,
      channelLabel,
      done: false,
      held: false,
      tone: 'warning',
      badgeClassName: 'bg-amber-50 text-amber-800 border border-amber-200',
      dotClassName: 'bg-amber-500',
    };
  }

  if (flowState === 'QUOTE_CONFIRMED') {
    if (isRecojo || hasGuide) {
      return {
        label: 'Alistar pedido',
        detail: isRecojo
          ? `Fase ${step}/${totalSteps} · Recojo confirmado`
          : `Fase ${step}/${totalSteps} · Guía ${guide}`,
        step,
        totalSteps,
        nextActionLabel: 'Alistar pedido',
        channelLabel,
        done: false,
        held: false,
        tone: 'info',
        badgeClassName: 'bg-blue-100 text-blue-800 border border-blue-200',
        dotClassName: 'bg-blue-600',
      };
    }
    const courierShort = carrier === 'olva' ? 'Olva' : 'Shalom';
    return {
      label: `Emitir guía con ${courierShort}`,
      detail: `Fase ${step}/${totalSteps} · Cotización confirmada`,
      step,
      totalSteps,
      nextActionLabel: `Emitir guía con ${courierShort}`,
      channelLabel,
      done: false,
      held: false,
      tone: 'action',
      badgeClassName: 'bg-indigo-50 text-indigo-800 border border-indigo-200',
      dotClassName: 'bg-indigo-600',
    };
  }

  // Initial state (`shippingFlowState === null`): actionable step 1, never generic "PENDIENTE"
  if (isRecojo) {
    return {
      label: 'Alistar pedido',
      detail: `Fase 1/${totalSteps} · Recojo en tienda`,
      step: 1,
      totalSteps,
      nextActionLabel: 'Alistar pedido',
      channelLabel,
      done: false,
      held: false,
      tone: 'info',
      badgeClassName: 'bg-blue-100 text-blue-800 border border-blue-200',
      dotClassName: 'bg-blue-600',
    };
  }

  return {
    label: 'Confirmar cotización',
    detail: `Fase 1/${totalSteps} · ${channelLabel}`,
    step: 1,
    totalSteps,
    nextActionLabel: 'Confirmar cotización',
    channelLabel,
    done: false,
    held: false,
    tone: 'action',
    badgeClassName: 'bg-[#072C2C]/10 text-[#072C2C] border border-[#072C2C]/20',
    dotClassName: 'bg-[#072C2C]',
  };
}
