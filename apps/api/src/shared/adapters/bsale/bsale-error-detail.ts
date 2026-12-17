/** Patrones de secretos que NUNCA deben viajar en un mensaje de error propagado. */
const SECRET_IN_ERROR_REGEX =
  /((?:access[_-]?token|token|api[_-]?key|apikey|secret|password|authorization)\s*[=:]\s*)([^\s&"',;)]+)/gi;
/** Longitud maxima del detalle de un error propagado. */
const MAX_ERROR_DETAIL_LENGTH = 300;

/**
 * Redacta secretos y acota el detalle de un error.
 *
 * Vive fuera del adaptador de BSale para que otros adaptadores (p.ej. el
 * verificador oficial de DNI) reusen la MISMA sanitización sin duplicarla.
 */
export function sanitizeBsaleErrorDetail(detail: unknown): string {
  const raw = String(detail ?? '').trim();
  if (!raw) return '(sin detalle)';
  const redacted = raw.replace(SECRET_IN_ERROR_REGEX, '$1REDACTED');
  return redacted.length > MAX_ERROR_DETAIL_LENGTH
    ? `${redacted.slice(0, MAX_ERROR_DETAIL_LENGTH)}…`
    : redacted;
}
