/**
 * Reglas de nombre del cliente (S5/S4/T18): todo cambio de datos del
 * cliente normaliza espacios y exige un nombre creíble — sin dígitos
 * solos, con al menos una letra y, si hay una sola palabra, 3 caracteres
 * como mínimo. El mensaje de error es parte del contrato HTTP.
 */

export const CUSTOMER_NAME_MISSING_ERROR =
  'CLIENT_NAME_MISSING: Ingresa los nombres y apellidos del cliente (mínimo 3 caracteres).';

/** Trim + colapso de espacios internos (mismo comportamiento histórico). */
export function normalizeCustomerName(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Valida un nombre ya normalizado; devuelve el mensaje de error del
 * contrato o null cuando el nombre es válido (nunca lanza: el caso de uso
 * traduce a su excepción HTTP).
 */
export function validateCustomerName(normalizedName: string): string | null {
  const nameWords = normalizedName.split(' ').filter(Boolean);
  if (
    !normalizedName ||
    /^\d+$/.test(normalizedName) ||
    !/[a-zA-ZÀ-ÿ]/.test(normalizedName) ||
    (nameWords.length < 2 && normalizedName.length < 3)
  ) {
    return CUSTOMER_NAME_MISSING_ERROR;
  }
  return null;
}
