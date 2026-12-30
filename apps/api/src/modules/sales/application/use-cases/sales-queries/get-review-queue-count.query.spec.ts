import { OrderState } from '@fuse/shared-types';
import { GetSalesReviewQueueCountUseCase } from './get-review-queue-count.query';

/**
 * T42 — badge del sidebar: `GET /sales/review-queue/count` debe devolver solo
 * `{count}` con UN `count` por estado, sin descargar la cola completa (antes
 * el sidebar bajaba la cola entera en cada navegación solo para leer
 * `data.length`). La cola completa sigue disponible en
 * `GET /sales/review-queue` para el panel /sales/review.
 */
describe('GetSalesReviewQueueCountUseCase — conteo ligero de la cola (T42)', () => {
  it('devuelve {count} con un solo count por estado y jamás llama findMany', async () => {
    const data: any = {
      orderJournal: {
        count: jest.fn().mockResolvedValue(7),
        findMany: jest.fn(),
      },
    };

    const useCase = new GetSalesReviewQueueCountUseCase(data);

    await expect(useCase.execute()).resolves.toEqual({ count: 7 });
    expect(data.orderJournal.count).toHaveBeenCalledTimes(1);
    expect(data.orderJournal.count).toHaveBeenCalledWith({
      where: { state: OrderState.REVIEW_REQUIRED },
    });
    // El desperdicio que corrige T42: cero filas/líneas transferidas.
    expect(data.orderJournal.findMany).not.toHaveBeenCalled();
  });

  it('cola vacía → {count:0} (el badge no se pinta)', async () => {
    const data: any = {
      orderJournal: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn(),
      },
    };

    await expect(new GetSalesReviewQueueCountUseCase(data).execute()).resolves.toEqual({
      count: 0,
    });
  });
});
