import { OrderState } from '@fuse/shared-types';
import { GetSalesReviewQueueUseCase } from './get-review-queue.query';

/**
 * T57 (S1) — `GET /sales/review-queue`: la consulta traía TODAS las órdenes
 * en `REVIEW_REQUIRED` con sus líneas SIN `take`. Ahora se acota a 200 filas
 * con orden determinista (`createdAt asc, id asc`) y la respuesta conserva
 * exactamente la forma que consume el front (spread de la orden + líneas
 * homologadas con productName/size/bsaleSku/stock).
 */
const order = (id: string, createdAt: string) => ({
  id,
  state: OrderState.REVIEW_REQUIRED,
  createdAt: new Date(createdAt),
  orderNumber: `#${id}`,
  lines: [
    {
      id: `line-${id}`,
      isShippingService: false,
      shopifyVariantId: '454102231',
      bsaleVariantId: null,
      qty: 1,
    },
    {
      id: `line-${id}-ship`,
      isShippingService: true,
      shopifyVariantId: '454',
      bsaleVariantId: null,
      qty: 1,
    },
  ],
});

function buildUseCase(orders: any[]) {
  const data = {
    orderJournal: {
      findMany: jest.fn().mockResolvedValue(orders),
    },
    variantMapping: {
      findMany: jest.fn().mockResolvedValue([
        {
          shopifyVariantId: '454102231',
          productName: 'Hoodie Blackroot Burgundy',
          size: 'S',
          bsaleSku: 'BCK-BURG-S',
          bsaleVariantId: 146417,
          snapshot: { bsaleOfficeAvailable: 4, shopifyPublishedQty: 3 },
        },
      ]),
    },
  };
  const useCase = new GetSalesReviewQueueUseCase(data as any);
  return { useCase, data };
}

describe('GetSalesReviewQueueUseCase — T57: cola acotada', () => {
  it('findMany se llama con take: 200 (la cola nunca carga el historial completo)', async () => {
    const { useCase, data } = buildUseCase([order('a', '2026-12-30T00:00:00Z')]);

    await useCase.execute();

    expect(data.orderJournal.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 200 }),
    );
  });

  it('el orden es determinista: createdAt asc con id como desempate, y el filtro/include no cambian', async () => {
    const { useCase, data } = buildUseCase([order('a', '2026-12-30T00:00:00Z')]);

    await useCase.execute();

    expect(data.orderJournal.findMany).toHaveBeenCalledWith({
      where: { state: OrderState.REVIEW_REQUIRED },
      include: { lines: true },
      orderBy: { createdAt: 'asc', id: 'asc' },
      take: 200,
    });
  });

  it('conserva la forma exacta que consume el front: spread de la orden + líneas homologadas', async () => {
    const orders = [order('a', '2026-12-30T00:00:00Z')];
    const { useCase, data } = buildUseCase(orders);

    const result = await useCase.execute();

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: 'a',
      state: OrderState.REVIEW_REQUIRED,
      orderNumber: '#a',
    });
    expect(result[0].lines).toHaveLength(2);
    expect(result[0].lines[0]).toMatchObject({
      id: 'line-a',
      productName: 'Hoodie Blackroot Burgundy',
      size: 'S',
      bsaleSku: 'BCK-BURG-S',
      mappedBsaleVariantId: 146417,
      bsaleStock: 4,
      shopifyStock: 3,
    });
    // Las líneas de flete no entran en la homologación (comportamiento previo).
    expect(result[0].lines[1]).toMatchObject({
      id: 'line-a-ship',
      productName: null,
      size: null,
      bsaleSku: null,
    });
    expect(data.variantMapping.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { shopifyVariantId: { in: ['454102231'] } },
      }),
    );
  });
});
