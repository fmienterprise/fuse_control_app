/**
 * S8 (T8a) — enrutado del rótulo Olva pegado desde la extensión: el PDF jamás
 * se pierde, pero va al pedido que CORRESPONDE (incidente 21/12: rótulo de
 * Patrick sobre #1772).
 */
export function digitsOnly(value: unknown): string {
  return String(value ?? '').replace(/\D/g, '');
}

export function phoneLast9(value: string): string {
  return value.slice(-9);
}

export interface RecipientMatchInput {
  receiverPhone: string;
  receiverDocument: string;
  activePhone: string;
  activeDocument: string;
  /** Optional sender identity (FUSE RUC/phone) so Olva payer payloads never cause false mismatches. */
  senderPhone?: string;
  senderDocument?: string;
}

export interface RecipientMatchResult {
  phoneMismatch: boolean;
  docMismatch: boolean;
}

/**
 * Coincidencia del destinatario del carrito Olva contra el pedido ACTIVO en
 * FUSE. Longitudes cortas o datos del propio remitente (FUSE) → se abstiene
 * de juzgar (nunca un mismatch inventado con datos insuficientes o del pagador).
 */
export function evaluateRecipientMatch(input: RecipientMatchInput): RecipientMatchResult {
  const receiverPhone = digitsOnly(input.receiverPhone);
  const receiverDocument = digitsOnly(input.receiverDocument);
  const activePhone = digitsOnly(input.activePhone);
  const activeDocument = digitsOnly(input.activeDocument);
  const senderPhone = digitsOnly(input.senderPhone);
  const senderDocument = digitsOnly(input.senderDocument);

  const isSenderPhone =
    senderPhone.length >= 8 &&
    receiverPhone.length >= 8 &&
    phoneLast9(receiverPhone) === phoneLast9(senderPhone);
  const isSenderDoc =
    senderDocument.length >= 6 &&
    receiverDocument.length >= 6 &&
    receiverDocument === senderDocument;

  const phoneMismatch =
    !isSenderPhone &&
    receiverPhone.length >= 8 &&
    activePhone.length >= 8 &&
    phoneLast9(receiverPhone) !== phoneLast9(activePhone);
  const docMismatch =
    !isSenderDoc &&
    receiverDocument.length >= 6 &&
    activeDocument.length >= 6 &&
    receiverDocument !== activeDocument;
  return { phoneMismatch, docMismatch };
}
