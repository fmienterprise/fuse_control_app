/**
 * Regla pura de paginación del registro de auditoría (`GET settings/audit`).
 * Sin framework, sin I/O y sin acceso a datos: el caso de uso la aplica antes de
 * consultar el puerto y el controlador solo traduce la query HTTP a texto.
 *
 * Contrato HTTP existente (sin cambios): `page` arranca en 1 y nunca baja de
 * 1; `pageSize` usa 25 por defecto y se acota al rango [1, 100].
 */

/** Tamaño por defecto cuando `pageSize` no llega o no evalúa a número. */
export const DEFAULT_PAGE_SIZE = 25;

/** Tope superior de `pageSize` del contrato HTTP. */
export const MAX_PAGE_SIZE = 100;

/** Paginación ya normalizada, lista para calcular `skip`/`take`. */
export interface AuditLogPagination {
  page: number;
  pageSize: number;
}

/**
 * Normaliza los crudos de la query con el comportamiento exacto del endpoint:
 *
 * - `page`: `Math.max(1, Number(page) || 1)` — ausente, vacío, `0`, negativo o
 *   no numérico caen a la página 1; los valores no enteros se conservan tal
 *   cual (el contrato previo no redondeaba).
 * - `pageSize`: `Math.min(100, Math.max(1, Number(pageSize) || 25))` — el
 *   default aplica ante `0`, vacío o no numérico (falsy tras `Number`), y el
 *   resultado siempre queda en [1, 100].
 */
export function normalizeAuditLogPagination(
  page: unknown,
  pageSize: unknown,
): AuditLogPagination {
  const pageNum = Math.max(1, Number(page) || 1);
  const sizeNum = Math.min(
    MAX_PAGE_SIZE,
    Math.max(1, Number(pageSize) || DEFAULT_PAGE_SIZE),
  );

  return { page: pageNum, pageSize: sizeNum };
}
