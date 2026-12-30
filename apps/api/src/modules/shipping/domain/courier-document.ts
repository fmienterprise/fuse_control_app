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
/** Sesión/autenticación del portal: 401/419 o un texto que habla de sesión. */
const COURIER_SESSION_RE = /sesi[oó]n|session|iniciar sesi[oó]n|unauthorized|cookie/i;
/** La caducidad recae sobre la SESIÓN («sesión vencida», «session expired»). */
const SESSION_EXPIRED_RE =
  /(sesi[oó]n|session)[^.\n]{0,30}(vencid|expir|caduc|unauthorized)/i;
/**
 * La caducidad recae sobre el DOCUMENTO («el enlace del rótulo ha expirado
 * para la sesión interna»): el sujeto es el documento/enlace, la sesión es
 * solo el contexto. Sin este desempate, un texto de expiración REAL que
 * además menciona «sesión» se clasificaría como sesión vencida.
 */
const DOCUMENT_EXPIRED_RE =
  /(documento|document|enlace|r[oó]tulo|label|gu[ií]a|pdf|archivo|ticket|link)[^.\n]{0,48}(expir|expired|vencid|caduc)|(expir|expired|vencid|caduc)[^.\n]{0,48}(documento|document|enlace|r[oó]tulo|label|gu[ií]a|pdf|archivo|ticket|link)/i;

/**
 * T37 / TK08-1118 — ¿el fallo es la SESIÓN del portal (401/419 o texto de
 * sesión/auth) y no el documento? En ese caso el pedido NO está «documento
 * expirado»: su guía sigue viva y solo hay que reimportar la sesión.
 */
export function isCourierSessionFailure(status: unknown, texts: unknown[]): boolean {
  if (Number(status) === 401 || Number(status) === 419) return true;
  return texts.some((t) => {
    if (typeof t !== 'string' || !COURIER_SESSION_RE.test(t)) return false;
    return SESSION_EXPIRED_RE.test(t) || !DOCUMENT_EXPIRED_RE.test(t);
  });
}

export function isExplicitCourierDocumentExpiry(status: unknown, texts: unknown[]): boolean {
  // Sesión/auth vencida (401/419 o texto de sesión) JAMÁS es documento expirado.
  if (isCourierSessionFailure(status, texts)) return false;
  if (Number(status) === 410) return true;
  return texts.some((t) => typeof t === 'string' && COURIER_DOCUMENT_EXPIRED_RE.test(t));
}
