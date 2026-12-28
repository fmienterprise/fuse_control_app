import { Inject, Injectable } from '@nestjs/common';
import { OrderState } from '@fuse/shared-types';
import { SALES_DATA_PORT, SalesDataPort } from '../../ports/sales-data.port';

/**
 * `GET /sales/review-queue` — pedidos en `REVIEW_REQUIRED` con sus líneas
 * homologadas (nombre, talla, SKU, id BSale y stock de la oficina) para la
 * cola de revisión del panel.
 */
@Injectable()
export class GetSalesReviewQueueUseCase {
  constructor(@Inject(SALES_DATA_PORT) private readonly data: SalesDataPort) {}

  async execute() {
    const orders = await this.data.orderJournal.findMany({
      where: { state: OrderState.REVIEW_REQUIRED },
      include: { lines: true },
      orderBy: { createdAt: 'asc' },
    });

    const variantIds = Array.from(
      new Set(
        orders.flatMap((o: any) =>
          o.lines.filter((l: any) => !l.isShippingService).map((l: any) => l.shopifyVariantId),
        ),
      ),
    );
    const mappings =
      variantIds.length > 0
        ? await this.data.variantMapping.findMany({
            where: { shopifyVariantId: { in: variantIds } },
            include: { snapshot: true },
          })
        : [];
    const byVariant = new Map(mappings.map((m: any) => [m.shopifyVariantId, m]));

    return orders.map((order: any) => ({
      ...order,
      lines: order.lines.map((line: any) => {
        const map = byVariant.get(line.shopifyVariantId);
        return {
          ...line,
          productName: map?.productName ?? null,
          size: map?.size ?? null,
          bsaleSku: map?.bsaleSku ?? null,
          mappedBsaleVariantId: map?.bsaleVariantId ?? (line.bsaleVariantId || null),
          bsaleStock: map?.snapshot?.bsaleOfficeAvailable ?? null,
          shopifyStock: map?.snapshot?.shopifyPublishedQty ?? null,
        };
      }),
    }));
  }
}
