import { PrismaSyncStockRepository } from './prisma-sync-stock.repository';

describe('PrismaSyncStockRepository.getUnfulfilledPaidReservations', () => {
  it('resolves bsaleVariantId via variantMapping when order_lines stores 0 and includes INSUFFICIENT_BSALE_STOCK reviews', async () => {
    const prismaMock = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValueOnce([
          {
            state: 'REVIEW_REQUIRED',
            errorCode: 'INSUFFICIENT_BSALE_STOCK',
            lines: [
              { isShippingService: false, bsaleVariantId: 0, shopifyVariantId: '69640932163684', quantity: 1 },
              { isShippingService: true, bsaleVariantId: 453, shopifyVariantId: null, quantity: 1 },
            ],
          },
          {
            state: 'VALIDATED',
            errorCode: null,
            lines: [
              { isShippingService: false, bsaleVariantId: 1832, shopifyVariantId: '69640932163684', quantity: 2 },
              { isShippingService: false, bsaleVariantId: 0, shopifyVariantId: 'unmapped-var', quantity: 5 },
            ],
          },
        ]),
      },
      variantMapping: {
        findMany: jest.fn().mockResolvedValueOnce([
          { shopifyVariantId: '69640932163684', bsaleVariantId: 1832 },
          { shopifyVariantId: 'unmapped-var', bsaleVariantId: 0 },
        ]),
      },
    };

    const repo = new PrismaSyncStockRepository(prismaMock as any);
    const result = await repo.getUnfulfilledPaidReservations();

    expect(prismaMock.orderJournal.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { state: { in: ['RECEIVED', 'VALIDATED', 'MAY_WRITE'] } },
            { state: 'REVIEW_REQUIRED', errorCode: 'INSUFFICIENT_BSALE_STOCK' },
          ],
        }),
      }),
    );
    expect(result.get(1832)).toBe(3); // 1 resolved from REVIEW_REQUIRED + 2 direct from VALIDATED
    expect(result.has(0)).toBe(false);
    expect(result.has(453)).toBe(false);
  });
});
