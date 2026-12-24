/**
 * F5 hallazgo #1 — frontera de confianza de `resolve-review`.
 *
 * El body del cliente aporta SOLO decisiones de línea (`removedLineIds`).
 * `recalculatedTotalPen` sigue viajando en el contrato REST por
 * compatibilidad, pero este módulo no lo lee: el total que se persiste en
 * `orders_journal.grossTotalPen` sale del recálculo del servidor
 * (`domain/order-total-recalculator`) sobre el estado real de la orden.
 */
import {
  OrderTotalLineView,
  recalculateOrderTotalPen,
} from '../../../domain/order-total-recalculator';

export interface ResolveReviewOrderTotalSource {
  grossTotalPen?: unknown;
  lines?: readonly OrderTotalLineView[] | null;
}

export interface ResolveReviewOrderTotalBody {
  removedLineIds?: unknown;
  /** Legacy: el servidor NUNCA lo lee — el total lo recalcula el backend. */
  recalculatedTotalPen?: unknown;
}

export interface ResolvedReviewOrderTotal {
  /** Ids de línea a eliminar, normalizados (trim, sin vacíos). */
  removedLineIds: string[];
  /** Total recalculado por el SERVIDOR, string de 2 decimales. */
  recalculatedTotalPen: string;
}

/**
 * Extrae las decisiones de línea del body y calcula el total del servidor.
 * Cualquier `recalculatedTotalPen` enviado por el cliente se ignora por
 * completo: aquí no se desempaqueta ni se valida.
 */
export function resolveReviewOrderTotal(
  order: ResolveReviewOrderTotalSource,
  body: ResolveReviewOrderTotalBody | undefined,
): ResolvedReviewOrderTotal {
  const removedLineIds = Array.isArray(body?.removedLineIds)
    ? body.removedLineIds.map((id) => String(id || '').trim()).filter(Boolean)
    : [];
  const recalculatedTotalPen = recalculateOrderTotalPen(
    order.grossTotalPen,
    order.lines ?? [],
    removedLineIds,
  );
  return { removedLineIds, recalculatedTotalPen };
}
