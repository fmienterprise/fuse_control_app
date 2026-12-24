/**
 * Reglas del portal Shalom (G-06): celular Perú a 9 dígitos, declaración
 * jurada y PIN de recojo — funciones puras sin I/O.
 */
import { randomInt } from 'node:crypto';

/**
 * S36-PHONE — Normaliza celulares de Perú a 9 dígitos sin prefijo +51/51 ni
 * caracteres no numéricos (Shalom exige 9 dígitos comenzando en 9).
 */
export function normalizePeruMobilePhone(raw: string | null | undefined): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('519')) {
    return digits.slice(2);
  }
  if (digits.length === 10 && digits.startsWith('09')) {
    return digits.slice(1);
  }
  return digits;
}

/**
 * Default sworn declaration option accepted by Shalom Pro (`pro.shalom.pe`)
 * when neither sender nor receiver uses an 11-digit RUC.
 */
export const SHALOM_DEFAULT_SWORN_DECLARATION = 'Ropa (Uso personal)';

/**
 * Resolves `declaracion_jurada` for `/envia_ya/service_order/save`.
 * Shalom Pro requires a non-empty sworn declaration whenever neither the sender
 * nor the receiver has an 11-digit RUC; otherwise it expects an empty string.
 */
export function resolveShalomSwornDeclaration(
  senderDocument: string,
  receiverDocument: string,
): string {
  const senderDoc = String(senderDocument ?? '').trim();
  const receiverDoc = String(receiverDocument ?? '').trim();
  if (senderDoc.length !== 11 && receiverDoc.length !== 11) {
    return SHALOM_DEFAULT_SWORN_DECLARATION;
  }
  return '';
}

/**
 * Regla de PIN Shalom (revisión técnica externa): todo PIN/securityCode que
 * GENERA el adaptador debe ser de 4 dígitos, no todos iguales, no consecutivo
 * (asc/desc) y no un año 1900-2100.
 */
export function isValidShalomPin(pin: unknown): boolean {
  const s = String(pin ?? '');
  if (!/^\d{4}$/.test(s)) return false;
  if (new Set(s).size === 1) return false; // todos iguales: 1111
  const d = s.split('').map(Number);
  const asc = d[1] === d[0] + 1 && d[2] === d[1] + 1 && d[3] === d[2] + 1; // 1234
  const desc = d[1] === d[0] - 1 && d[2] === d[1] - 1 && d[3] === d[2] - 1; // 4321
  if (asc || desc) return false;
  const n = Number(s);
  if (n >= 1900 && n <= 2100) return false; // año
  return true;
}

/** Genera un PIN aleatorio que SIEMPRE cumple la regla. */
export function generateShalomPin(): string {
  for (let i = 0; i < 256; i++) {
    const pin = String(randomInt(0, 10000)).padStart(4, '0');
    if (isValidShalomPin(pin)) return pin;
  }
  // Fallback determinista válido (no repetido, no consecutivo, no año)
  return '4827';
}

/**
 * PIN de origen → PIN que se envía al portal: si el de origen no cumple la
 * regla se regenera (nunca se envía un PIN inválido); si no hay, no se genera
 * nada (comportamiento existente intacto).
 */
export function resolveShalomPin(pin?: string | null): string | undefined {
  if (pin === undefined || pin === null || String(pin).trim() === '') return undefined;
  const s = String(pin).trim();
  return isValidShalomPin(s) ? s : generateShalomPin();
}

