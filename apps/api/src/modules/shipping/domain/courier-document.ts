/** S11 — Failure reason for courier document status. */
export type CourierDocumentFailureReason =
  | 'sin_guia'
  | 'documento_expirado'
  | 'documento_no_disponible'
  | 'pedido_no_encontrado';

export interface CourierDocumentStatusResponse {
  orderNumber: string;
  carrier: string | null;
  guideNumber: string | null;
  available: boolean;
  reason: 'ok' | CourierDocumentFailureReason;
  message?: string;
}

export type CourierDocumentPlan =
  | { kind: 'olva_data'; body: Buffer; contentType: string }
  | { kind: 'olva_url'; url: string }
  | { kind: 'shalom'; target: string; oseId: number };

export type CourierDocumentResolution =
  | { ok: true; carrier: string; guideNumber: string; plan: CourierDocumentPlan }
  | {
      ok: false;
      carrier: string | null;
      guideNumber: string | null;
      reason: CourierDocumentFailureReason;
      error: unknown;
      message: string;
    };

const COURIER_DOCUMENT_EXPIRED_RE = /expir|expired|vencid|caduc/i;

export function isExplicitCourierDocumentExpiry(status: unknown, texts: unknown[]): boolean {
  if (Number(status) === 410) return true;
  return texts.some((t) => typeof t === 'string' && COURIER_DOCUMENT_EXPIRED_RE.test(t));
}
