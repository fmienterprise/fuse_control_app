import { Inject, Injectable } from '@nestjs/common';
import { SALES_DATA_PORT, SalesDataPort } from '../../ports/sales-data.port';

/**
 * Resolución de la orden para las rutas históricas de `sales`: el parámetro
 * que manda el front puede ser UUID interno, Shopify Order ID, salesId o
 * número de pedido (las ventas nacidas en BSale tienen `shopifyOrderId`
 * null). Compartido por los casos de uso de lectura y de acción.
 */
@Injectable()
export class SalesOrderLookupService {
  constructor(@Inject(SALES_DATA_PORT) private readonly data: SalesDataPort) {}

  /** Orden por UUID interno o `shopifyOrderId` (histórico T17). */
  async findByIdOrShopifyId(rawId: string, includeLines = false): Promise<any | null> {
    const trimmedId = String(rawId ?? '').trim();
    if (!trimmedId) return null;
    const include = includeLines ? { lines: true } : undefined;

    if (typeof this.data.orderJournal.findFirst === 'function') {
      try {
        return await this.data.orderJournal.findFirst({
          where: {
            OR: [{ id: trimmedId }, { shopifyOrderId: trimmedId }],
          },
          ...(include ? { include } : {}),
        });
      } catch {
        if (typeof this.data.orderJournal.findUnique === 'function') {
          return this.data.orderJournal.findUnique({
            where: { shopifyOrderId: trimmedId },
            ...(include ? { include } : {}),
          });
        }
        return null;
      }
    }

    if (typeof this.data.orderJournal.findUnique === 'function') {
      try {
        const byId = await this.data.orderJournal.findUnique({
          where: { id: trimmedId },
          ...(include ? { include } : {}),
        });
        if (byId) return byId;
      } catch {
        // Non-UUID id falls back to shopifyOrderId lookup
      }
      return this.data.orderJournal.findUnique({
        where: { shopifyOrderId: trimmedId },
        ...(include ? { include } : {}),
      });
    }

    return null;
  }

  /**
   * Orden por cualquier identificador que manda el front (Shopify Order ID,
   * salesId BSALE-*, n.º de pedido o UUID interno): las rutas históricas
   * `/orders/:shopifyOrderId/...` también reciben ventas nacidas en BSale
   * (shopifyOrderId null), y buscar/actualizar por el parámetro
   * revienta ORDER_NOT_FOUND/P2025. Los updates van por `id` de la orden
   * ya resuelta, nunca por el parámetro.
   */
  async findByAnyIdentifier(
    rawIdentifier: string,
    includeLines = false,
  ): Promise<any | null> {
    const identifier = String(rawIdentifier ?? '').trim();
    if (!identifier || identifier === 'null' || identifier === 'undefined') return null;
    const include = includeLines ? { lines: true } : undefined;

    if (typeof this.data.orderJournal.findFirst === 'function') {
      const byAny = await this.data.orderJournal.findFirst({
        where: {
          OR: [
            { shopifyOrderId: identifier },
            { salesId: identifier },
            { orderNumber: identifier },
            ...(/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(identifier) ? [{ id: identifier }] : []),
          ],
        },
        ...(include ? { include } : {}),
      });
      if (byAny) return byAny;
    }
    if (typeof this.data.orderJournal.findUnique === 'function') {
      return this.data.orderJournal.findUnique({
        where: { shopifyOrderId: identifier },
        ...(include ? { include } : {}),
      });
    }
    return null;
  }
}
