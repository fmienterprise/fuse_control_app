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

/** Línea de pedido en la forma que el comentario de BSale la necesita. */
export interface RemoveLinesCommentLine {
  id?: unknown;
  isShippingService?: boolean | null;
  productName?: string | null;
  size?: string | null;
  shopifyVariantId?: unknown;
  quantity?: unknown;
}

export interface RemoveLinesCommentSource {
  orderNumber?: string;
  lines?: readonly RemoveLinesCommentLine[] | null;
}

/**
 * A3 (iii) — comentario de BSale reconstruido POR EL SERVIDOR.
 *
 * Mismo formato que `buildStockRemovalBsaleComment` del navegador
 * (review/page.tsx:103-129), pero el «Nuevo total: S/ X» sale de la
 * matemática de centavos de `recalculateOrderTotalPen` (el parámetro
 * `recalculatedTotalPen` viene de ahí): los dígitos son autoritativos y el
 * `bsaleComment` del cliente se ignora por completo.
 */
export function buildRemoveLinesBsaleComment(
  order: RemoveLinesCommentSource,
  removedLineIds: readonly string[],
  recalculatedTotalPen: string,
  note?: string | null,
): string {
  const removed = new Set(removedLineIds.map((id) => String(id)));
  const itemsText = (order.lines ?? [])
    .filter((line) => !line.isShippingService && removed.has(String(line.id)))
    .map((line) => {
      const name = line.productName || `Variante ${line.shopifyVariantId}`;
      const sizePart = line.size ? ` (${line.size})` : '';
      return `${line.quantity}x ${name}${sizePart}`;
    })
    .join(', ');
  const noteTrimmed = String(note ?? '').trim();
  return `Viene de Shopify ${order.orderNumber} — producto(s) eliminado(s) por falta de stock: ${itemsText}. Nuevo total: S/ ${recalculatedTotalPen}${noteTrimmed ? ` — ${noteTrimmed}` : ''}`;
}
