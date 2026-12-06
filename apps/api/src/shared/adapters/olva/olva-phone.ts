/**
 * Celular del destinatario para el registro de envíos de Olva.
 *
 * El portal exige (error literal del registro, 422): «El celular debe tener
 * nueve dígitos y comenzar con 9». El dato viene de la dirección real de
 * Shopify y puede llegar con espacios, guiones o el prefijo +51, así que se
 * normaliza a nueve dígitos locales y se valida ANTES de tocar el registro
 * (nada de crear un carrito para que el portal lo rechace después).
 */

export const OLVA_RECEIVER_PHONE_INVALID = 'OLVA_RECEIVER_PHONE_INVALID';

/**
 * Normaliza un celular a 9 dígitos locales (9 + 8 dígitos) o `null` si no
 * cumple el formato de Olva. Acepta `+51 9xxxxxxxx`, `51 9xxxxxxxx`,
 * `9xxxxxxxx` y cualquier formato con espacios o guiones.
 */
export function normalizeOlvaMobilePhone(value: unknown): string | null {
  const digits = String(value ?? '').replace(/\D/g, '');
  // Prefijo de país (+51 / 51) delante del celular local.
  const local =
    digits.length === 11 && digits.startsWith('51') ? digits.slice(2) : digits;
  return /^9\d{8}$/.test(local) ? local : null;
}
