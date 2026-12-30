import { Inject, Injectable } from '@nestjs/common';
import { OrderState } from '@fuse/shared-types';
import { SALES_DATA_PORT, SalesDataPort } from '../../ports/sales-data.port';

/**
 * `GET /sales/review-queue/count` — solo el CONTEO de pedidos en
 * `REVIEW_REQUIRED` para el badge del sidebar (T42).
 *
 * El badge descargaba la cola COMPLETA (`GET /sales/review-queue`, con líneas
 * y homologación) en cada navegación solo para leer `data.length`; aquí se
 * cuenta con UN `count` por estado y cero filas transferidas. La cola completa
 * sigue siendo el endpoint del panel /sales/review.
 */
@Injectable()
export class GetSalesReviewQueueCountUseCase {
  constructor(@Inject(SALES_DATA_PORT) private readonly data: SalesDataPort) {}

  async execute(): Promise<{ count: number }> {
    const count = await this.data.orderJournal.count({
      where: { state: OrderState.REVIEW_REQUIRED },
    });
    return { count };
  }
}
