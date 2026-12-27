import { isOperationalPickup } from '../../../shared/utils/bsale-document-type';
import { resolvePreselectedCarrier } from './olva-destination-scope';

/**
 * Auditoría L17 hallazgo #2 — PRÓXIMA ACCIÓN del pedido en el DOMINIO.
 *
 * El árbol de decisión del CTA/hero de `apps/web …/sales/view/page.tsx`
 * (~190 líneas, 3071-3196) y las banderas de superficie que lo alimentan
 * (`canRegisterGuide` 2747-2760, `olvaOfficeMissing`/`canSwapOrReissue`
 * 2841-2855, `showEnvioControls` 2967) pasan a ser propiedad del backend:
 * el DTO publica `nextAction {code, enabled, reason}` con los `ctaReason`
 * VERBATIM del front y las banderas que la vista V2 solo presenta
 * (`ADR-008` D-10: cero lógica de negocio en presentación).
 *
 * Módulo puro: datos + consultas. Sin I/O, sin Nest, sin Prisma, sin
 * excepciones. Los puertos que reutiliza son funciones puras del repo
 * (`isOperationalPickup`, `resolvePreselectedCarrier`).
 */

/** Catálogo estable de códigos de acción (contrato del DTO). */
export type NextActionCode =
  | 'annulled'
  | 'no_flow'
  | 'direct_store'
  | 'done'
  | 'held'
  | 'confirm_quote'
  | 'prepare'
  | 'emit_guide'
  | 'deliver_store'
  | 'dispatch'
  | 'pending_slice';

export interface OrderNextAction {
  code: NextActionCode;
  enabled: boolean;
  reason: string;
}

/** Hechos del pedido que el DTO de detalle ya posee (ninguna consulta nueva). */
export interface NextActionInput {
  state?: string | null;
  errorCode?: string | null;
  source?: string | null;
  channel?: string | null;
  documentTypeId?: number | null;
  deliveryMode?: string | null;
  deliveryCourier?: string | null;
  deliveryBranchId?: string | null;
  shopifyOrderId?: string | null;
  bsaleDocumentId?: number | null;
  shippingFlowState?: string | null;
  shippingGuideNumber?: string | null;
  shippingCarrier?: string | null;
  customerCarrierHint?: string | null;
  shippingServiceVariantId?: number | null;
  fraudHold?: boolean;
  /**
   * Sesión de pro.shalom.pe importada y confirmada viva. `null` = aún no
   * probada (el front arranca con `null` → emit deshabilitada); el probe es
   * una llamada de red de OTRO endpoint y el detalle no la ejecuta.
   */
  shalomSessionValid?: boolean | null;
}

export interface NextActionDecision {
  nextAction: OrderNextAction;
  /** Respaldo «Registrar guía manual»: solo fase de la courier sin guía. */
  canRegisterGuide: boolean;
  /** Cambio de prenda / re-emisión tras anulación: solo fase inicial. */
  canSwapOrReissue: boolean;
  /** Controles de cotización (ficha/CTA de fase 1): solo antes del flujo. */
  showEnvioControls: boolean;
}

const BSALE_FLOW_DOCUMENT_TYPES = new Set([45, 49, 50, 51]);
const HELD_FISCAL_STATES = new Set(['REVIEW_REQUIRED', 'RECONCILING']);

/** sales-view-helpers.ts:654-661 — venta BSale directa fuera del flujo FUSE. */
function isBsaleNoFlowOrder(order: { source?: string | null; documentTypeId?: number | null }): boolean {
  if (String(order.source ?? '').trim().toUpperCase() !== 'BSALE') return false;
  return !BSALE_FLOW_DOCUMENT_TYPES.has(Number(order.documentTypeId));
}

/** sales-operational-status.ts:162-168 — comprobante anulado en BSale. */
function isBsaleVoidedOrder(order: { state?: string | null; errorCode?: string | null }): boolean {
  return (
    String(order.state ?? '').toUpperCase() === 'FAILED' &&
    String(order.errorCode ?? '').trim().toUpperCase() === 'BSALE_VOIDED'
  );
}

/** sales-operational-status.ts:129-141 — venta en Tienda (mostrador), sin flujo. */
function isDirectStoreSale(order: {
  source?: string | null;
  channel?: string | null;
  documentTypeId?: number | null;
  deliveryMode?: string | null;
}): boolean {
  if (String(order.source ?? 'SHOPIFY').toUpperCase() !== 'BSALE') return false;
  return (
    String(order.channel ?? '').trim().toUpperCase() === 'TIENDA' &&
    !isOperationalPickup(order.documentTypeId, order.deliveryMode)
  );
}

/**
 * sales-flow-steps.ts:76-101 (`deriveFlowPhase`) — ¿el flujo terminó?
 * Recojo termina en DELIVERED_STORE; envío termina en DISPATCHED.
 */
function isFlowDone(isRecojo: boolean, flowState: string | null | undefined): boolean {
  const state = String(flowState ?? '').trim() || null;
  if (isRecojo) return state === 'DELIVERED_STORE';
  return state === 'DISPATCHED';
}

/**
 * shipment-mapper.service.ts:520-530 — retención: contracargo (fraudHold)
 * manda sobre cualquier estado; también los estados fiscales de pausa
 * RECONCILING / REVIEW_REQUIRED ponen el envío en `held`.
 */
function isFlowHeld(input: NextActionInput): boolean {
  if (input.fraudHold === true) return true;
  return HELD_FISCAL_STATES.has(String(input.state ?? '').trim());
}

/** sales-view-helpers.ts:152-164 — guía Olva con sufijo de 2 dígitos de año. */
function formatOlvaGuideNumber(
  guide: string | null | undefined,
  referenceDate: Date = new Date(),
): string {
  const clean = String(guide ?? '').trim();
  if (!clean) return '';
  if (/-\d{2,4}$/.test(clean)) return clean;
  const shortYear = String(referenceDate.getFullYear()).slice(-2);
  return `${clean}-${shortYear}`;
}

/** page.tsx:1016-1021 — etiqueta humana del courier (verbatim). */
function carrierLabel(carrier?: string): string {
  if (carrier === 'olva') return 'Olva Courier';
  if (carrier === 'recojo') return 'Recojo en Tienda FUSE';
  if (carrier === 'shalom') return 'Shalom Pro';
  return '—';
}

/**
 * Deriva la próxima acción permitida y las banderas de superficie a partir de
 * los hechos del pedido. Orden del árbol idéntico al front:
 * anulada → sin flujo → tienda → completado → retenida → fase 1 →
 * QUOTE_CONFIRMED → PREPARED → resto.
 */
export function deriveNextAction(input: NextActionInput): NextActionDecision {
  const state = String(input.state ?? '').trim() || null;
  const errorCode = String(input.errorCode ?? '').trim() || null;
  const flowState = String(input.shippingFlowState ?? '').trim() || null;
  const guideNumber = String(input.shippingGuideNumber ?? '').trim();
  const hasRealGuide = guideNumber.length > 0;
  const documentTypeId = input.documentTypeId ?? null;
  const deliveryMode = input.deliveryMode ?? null;

  const isBsaleVoided = isBsaleVoidedOrder({ state, errorCode });
  const isBsaleOnlyNoFlow = isBsaleNoFlowOrder({ source: input.source, documentTypeId });
  const isDirectStore = isDirectStoreSale({
    source: input.source,
    channel: input.channel,
    documentTypeId,
    deliveryMode,
  });
  const isRecojo = isOperationalPickup(documentTypeId, deliveryMode);
  const phaseDone = isFlowDone(isRecojo, flowState);
  const held = isFlowHeld(input);

  // Courier del pedido: persistido → hint → método de Shopify (page.tsx:2763
  // usa la preselección sin la prioridad de satélite, no disponible aquí).
  const envioCarrier = resolvePreselectedCarrier({
    shippingCarrier: input.shippingCarrier,
    customerCarrierHint: input.customerCarrierHint,
    shippingServiceVariantId: input.shippingServiceVariantId,
  });

  // page.tsx:2841-2842 — falta la oficina Olva en modalidad Tienda/Agente
  // (la modalidad se resuelve como en el front: courier_branch con courier
  // Olva → 'O'; home_delivery → 'D'; sin elección → 'D').
  const isPersistedOlvaBranch =
    deliveryMode === 'courier_branch' &&
    (String(input.deliveryCourier ?? '').trim().toLowerCase() === 'olva' ||
      envioCarrier === 'olva');
  const olvaDeliveryType: 'D' | 'O' = isPersistedOlvaBranch ? 'O' : 'D';
  const olvaOfficeId = isPersistedOlvaBranch ? String(input.deliveryBranchId ?? '').trim() : '';
  const olvaOfficeMissing =
    !isRecojo && envioCarrier === 'olva' && olvaDeliveryType === 'O' && !olvaOfficeId;

  // page.tsx:2794-2795 — emitir con la courier elegida: Olva siempre;
  // Shalom solo con sesión importada y confirmada viva.
  const canEmitWithSelectedCarrier =
    envioCarrier === 'olva' || input.shalomSessionValid === true;

  // page.tsx:2747-2751 — respaldo «Registrar guía manual».
  const inGuidePhase =
    !isRecojo && (flowState === 'QUOTE_CONFIRMED' || flowState === 'PREPARED');
  const canRegisterGuide = !isBsaleVoided && inGuidePhase && !hasRealGuide;

  // page.tsx:2845-2855 — cambio de prenda / re-emisión: solo fase inicial.
  const canSwapOrReissue =
    (Boolean(input.shopifyOrderId) || isBsaleVoided) &&
    (input.bsaleDocumentId
      ? isBsaleVoided
      : !phaseDone && !hasRealGuide && !flowState);

  // page.tsx:2967 — controles de cotización: solo antes de arrancar el flujo.
  const showEnvioControls =
    !isBsaleVoided && !isRecojo && !phaseDone && !held && !flowState;

  let nextAction: OrderNextAction;

  if (isBsaleVoided) {
    nextAction = {
      code: 'annulled',
      enabled: false,
      reason:
        'El comprobante está anulado. Puedes modificar el pedido y emitir un comprobante nuevo desde esta vista.',
    };
  } else if (isBsaleOnlyNoFlow) {
    nextAction = {
      code: 'no_flow',
      enabled: false,
      reason:
        'Venta emitida directamente en BSale: FUSE solo refleja el comprobante y no gestiona alistado, guía ni despacho.',
    };
  } else if (isDirectStore) {
    nextAction = {
      code: 'direct_store',
      enabled: false,
      reason:
        'Venta en tienda: la entrega es directa en mostrador y no requiere cotización, guía ni despacho.',
    };
  } else if (phaseDone) {
    nextAction = {
      code: 'done',
      enabled: false,
      reason: 'Este pedido ya completó su flujo: no quedan acciones pendientes.',
    };
  } else if (held) {
    nextAction = {
      code: 'held',
      enabled: false,
      reason:
        'Retención preventiva activa: resuelve la revisión del pedido antes de continuar.',
    };
  } else if (!flowState) {
    if (isRecojo) {
      nextAction = {
        code: 'prepare',
        enabled: true,
        reason:
          'Registra el responsable del alistado: obligatorio antes de entregar en mostrador.',
      };
    } else if (olvaOfficeMissing) {
      nextAction = {
        code: 'confirm_quote',
        enabled: false,
        reason: 'Selecciona una tienda o agente Olva antes de confirmar la cotización.',
      };
    } else {
      nextAction = {
        code: 'confirm_quote',
        enabled: true,
        reason:
          'Confirma la tarifa acordada con el cliente; queda registrada con tu nombre y hora.',
      };
    }
  } else if (flowState === 'QUOTE_CONFIRMED') {
    if (isRecojo || hasRealGuide) {
      nextAction = {
        code: 'prepare',
        enabled: true,
        reason: 'Registra el responsable del alistado: obligatorio antes de avanzar.',
      };
    } else if (canEmitWithSelectedCarrier) {
      nextAction = {
        code: 'emit_guide',
        enabled: true,
        reason:
          envioCarrier === 'olva'
            ? 'Abre Olva pre-llenado en SEDE LIMA para pagar y adjuntar la guía y rótulo automáticamente.'
            : `Emite la guía real de ${carrierLabel(envioCarrier)} para este pedido; queda registrada con tu nombre y hora.`,
      };
    } else {
      nextAction = {
        code: 'emit_guide',
        enabled: false,
        reason:
          'Shalom necesita la sesión de pro.shalom.pe importada: primero impórtala desde la tarjeta Guía · PIN, o registra la guía que te dio la courier.',
      };
    }
  } else if (flowState === 'PREPARED') {
    if (isRecojo) {
      nextAction = {
        code: 'deliver_store',
        enabled: true,
        reason: 'Exige la confirmación del DNI físico del cliente.',
      };
    } else if (hasRealGuide) {
      const guide = envioCarrier === 'olva' ? formatOlvaGuideNumber(guideNumber) : guideNumber;
      nextAction = {
        code: 'dispatch',
        enabled: true,
        reason: `Registra el despacho con la guía ${guide} y lo refleja en BSale.`,
      };
    } else {
      nextAction = {
        code: 'dispatch',
        enabled: false,
        reason:
          'Sin guía registrada no se puede despachar: regístrala primero (fase de la courier).',
      };
    }
  } else {
    nextAction = {
      code: 'pending_slice',
      enabled: false,
      reason: 'Esta acción se habilita en el próximo slice.',
    };
  }

  return { nextAction, canRegisterGuide, canSwapOrReissue, showEnvioControls };
}
