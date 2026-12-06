/**
 * Canonical sales flow model shared by the Sales table mapper and the
 * `/sales/view` detail. Numbered steps map 1:1 to real server transitions.
 */

export interface CanonicalFlowStep {
  n: number;
  title: string;
  detail: string;
}

export type FlowKind = 'recojo' | 'envio';
export type FlowCarrier = 'recojo' | 'shalom' | 'olva';

export const RECOJO_STEPS: readonly CanonicalFlowStep[] = [
  {
    n: 1,
    title: 'Alistar pedido',
    detail: 'Responsable + fecha + hora · obligatorio antes de avanzar',
  },
  {
    n: 2,
    title: 'Entregar en mostrador',
    detail: 'Cliente presenta DNI físico · la entrega se refleja en BSale en esta acción',
  },
];

const ENVIO_STEP_2_DETAIL_DEFAULT =
  'PDF de la courier o rótulo FUSE 4×6 · se persiste la guía (1 por pedido)';
const ENVIO_STEP_2_DETAIL_SHALOM =
  'PDF de la courier o rótulo FUSE 4×6 · se persisten guía y PIN de recojo en agencia (4 dígitos)';

export const ENVIO_STEPS: readonly CanonicalFlowStep[] = [
  {
    n: 1,
    title: 'Confirmar cotización',
    detail: 'El empleado confirma el precio con el cliente',
  },
  {
    n: 2,
    title: 'Emitir guía y documento de la courier',
    detail: ENVIO_STEP_2_DETAIL_DEFAULT,
  },
  {
    n: 3,
    title: 'Alistar pedido',
    detail: 'Responsable + fecha + hora · obligatorio antes de avanzar',
  },
  {
    n: 4,
    title: 'Despachar',
    detail: 'Registrar fecha, hora, responsable y guía · reflejar en BSale',
  },
];

/**
 * Returns the canonical numbered steps for the modality.
 * Both couriers share the exact same 4 numbered steps; step 2 mentions the
 * agency pickup PIN only when the selected courier is Shalom.
 */
export function getFlowSteps(kind: FlowKind, carrier?: FlowCarrier): readonly CanonicalFlowStep[] {
  if (kind === 'recojo') return RECOJO_STEPS;
  if (carrier === 'shalom') {
    return ENVIO_STEPS.map((step) =>
      step.n === 2 ? { ...step, detail: ENVIO_STEP_2_DETAIL_SHALOM } : step,
    );
  }
  return ENVIO_STEPS;
}

export interface FlowPhaseInput {
  kind: FlowKind;
  flowState: string | null | undefined;
  hasGuide: boolean;
  carrier?: FlowCarrier;
  held?: boolean;
}

export interface FlowPhaseResult {
  n: number;
  total: number;
  title: string;
  detail: string;
  done: boolean;
  held: boolean;
}

/** Current step derived from server state (not from a list index). */
export function deriveFlowPhase(input: FlowPhaseInput): FlowPhaseResult {
  const steps = getFlowSteps(input.kind, input.carrier);
  const total = steps.length;
  const state = String(input.flowState ?? '').trim() || null;
  const held = Boolean(input.held);
  let n = 1;
  let done = false;
  if (input.kind === 'recojo') {
    if (state === 'DELIVERED_STORE') {
      n = total;
      done = true;
    } else if (state === 'PREPARED') {
      n = 2;
    }
  } else {
    if (state === 'DISPATCHED') {
      n = total;
      done = true;
    } else if (state === 'PREPARED') {
      n = 4;
    } else if (state === 'QUOTE_CONFIRMED') {
      n = input.hasGuide ? 3 : 2;
    }
  }
  const s = steps[n - 1];
  return { n, total, title: s.title, detail: s.detail, done, held };
}

export type CourierDocumentReason =
  | 'sin_guia'
  | 'documento_expirado'
  | 'documento_no_disponible'
  | string
  | null
  | undefined;

export interface CourierDocumentStatus {
  available: boolean;
  reason?: CourierDocumentReason;
  guideNumber?: string | null;
  carrier?: string | null;
  message?: string | null;
}

export interface ExpiredGuideNotice {
  visible: true;
  guideNumber: string | null;
  reason: 'documento_expirado' | 'documento_no_disponible';
  message: string;
  ctaLabel: 'Volver a generar guía';
}

/** True when the operator must be offered «Volver a generar guía». */
export function shouldOfferGuideRegeneration(
  status: CourierDocumentStatus | null | undefined,
): boolean {
  if (!status || status.available !== false) return false;
  return status.reason === 'documento_expirado' || status.reason === 'documento_no_disponible';
}

/**
 * Pure presentation model for S11 expired/unavailable courier document banner.
 * Returns `null` when `reason === 'sin_guia'`, when available, or while loading.
 */
export function deriveExpiredGuideNotice(
  status: CourierDocumentStatus | null | undefined,
  fallbackGuideNumber?: string | null,
): ExpiredGuideNotice | null {
  if (!shouldOfferGuideRegeneration(status) || !status) return null;
  const reason = status.reason as 'documento_expirado' | 'documento_no_disponible';
  const guideNumber =
    String(status.guideNumber ?? '').trim() ||
    String(fallbackGuideNumber ?? '').trim() ||
    null;
  const customMessage = String(status.message ?? '').trim();
  const defaultMessage =
    reason === 'documento_expirado'
      ? 'El documento de la courier expiró y ya no se puede descargar.'
      : 'El documento de la courier ya no está disponible para descarga.';
  return {
    visible: true,
    guideNumber,
    reason,
    message: customMessage || defaultMessage,
    ctaLabel: 'Volver a generar guía',
  };
}

export function buildCourierDocumentStatusUrl(orderNumber: string): string {
  return `/api/shipping/shipments/${encodeURIComponent(orderNumber)}/courier-document/status`;
}

export async function fetchCourierDocumentStatus(
  orderNumber: string,
  fetchFn: (
    url: string,
    init?: { credentials?: 'include' },
  ) => Promise<{ ok: boolean; json: () => Promise<any> }>,
): Promise<CourierDocumentStatus | null> {
  const cleanOrder = String(orderNumber ?? '').trim();
  if (!cleanOrder) return null;
  try {
    const res = await fetchFn(buildCourierDocumentStatusUrl(cleanOrder), {
      credentials: 'include',
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || typeof data.available !== 'boolean') return null;
    return {
      available: data.available,
      reason: data.reason ?? null,
      guideNumber: data.guideNumber ?? null,
      carrier: data.carrier ?? null,
      message: data.message ?? null,
    };
  } catch {
    return null;
  }
}
