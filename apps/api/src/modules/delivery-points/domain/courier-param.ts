/**
 * P1 — Regla de negocio pura del parámetro `courier` del catálogo público
 * de puntos de entrega. Sin framework, sin I/O y sin variables de entorno:
 * el controlador traduce `InvalidCourierParamError` a un 400 HTTP con el
 * mensaje exacto del contrato público.
 *
 * Contrato público: sin parámetro (o vacío) = ambos couriers; los valores
 * aceptados son `shalom` y `olva`, sin importar espacios ni mayúsculas.
 */

/** Vocabulario de couriers del catálogo (dueño: el dominio). */
export type DeliveryCourier = 'shalom' | 'olva';

/** Error de dominio: el valor crudo del parámetro no es un courier soportado. */
export class InvalidCourierParamError extends Error {
  constructor(raw: string) {
    super(
      `Parámetro courier inválido: "${raw}". Valores aceptados: shalom, olva.`,
    );
    this.name = 'InvalidCourierParamError';
  }
}

/**
 * Normaliza el crudo de la query (`trim` + `toLowerCase`).
 *
 * - Devuelve el courier válido (`'shalom' | 'olva'`).
 * - Devuelve `''` cuando no hay parámetro: significa "ambos couriers".
 * - Lanza `InvalidCourierParamError` citando el valor CRUDO para cualquier
 *   otro valor (el mensaje es parte del contrato HTTP público).
 */
export function normalizeCourierParam(raw: unknown): DeliveryCourier | '' {
  const text = String(raw ?? '').trim().toLowerCase();
  if (text === '') return '';
  if (text === 'shalom' || text === 'olva') return text;
  throw new InvalidCourierParamError(String(raw ?? ''));
}
