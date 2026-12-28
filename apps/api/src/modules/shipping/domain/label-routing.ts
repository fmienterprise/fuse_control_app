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
}

export interface RecipientMatchResult {
  phoneMismatch: boolean;
  docMismatch: boolean;
}

/**
 * Coincidencia del destinatario del carrito Olva contra el pedido ACTIVO en
 * FUSE. Longitudes cortas → se abstiene de juzgar (nunca un mismatch
 * inventado con datos insuficientes).
 */
export function evaluateRecipientMatch(input: RecipientMatchInput): RecipientMatchResult {
  const receiverPhone = digitsOnly(input.receiverPhone);
  const receiverDocument = digitsOnly(input.receiverDocument);
  const activePhone = digitsOnly(input.activePhone);
  const activeDocument = digitsOnly(input.activeDocument);
  const phoneMismatch =
    receiverPhone.length >= 8 &&
    activePhone.length >= 8 &&
    phoneLast9(receiverPhone) !== phoneLast9(activePhone);
  const docMismatch =
    receiverDocument.length >= 6 &&
    activeDocument.length >= 6 &&
    receiverDocument !== activeDocument;
  return { phoneMismatch, docMismatch };
}
