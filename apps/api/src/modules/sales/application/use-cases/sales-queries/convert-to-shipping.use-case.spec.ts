import { ConvertSalesOrderToShippingUseCase } from './convert-to-shipping.use-case';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';

/**
 * T4 — dual-write: convertir recojo (49) → envío (50) cambia
 * documentTypeId/grossTotalPen/state en `orders_journal`; el espejo
 * `orders` debe reflejarlo en la misma ruta.
 */
describe('ConvertSalesOrderToShippingUseCase — dual-write (T4)', () => {
  let data: any;
  let lookup: any;
  let voidGuard: any;
  let shippingVariants: any;
  let dualWrite: { syncOrder: jest.Mock };

  const order = () => ({
    id: ORDER_ID,
    orderNumber: '#1801',
    salesId: 'SHOPIFY-7001',
    documentTypeId: 49,
    bsaleDocumentId: null,
    bsaleSerialNumber: null,
    grossTotalPen: '100.00',
    state: 'COMPLETED',
    errorCode: null,
    reviewContext: null,
    lines: [{ id: 'line-1', isShippingService: false }],
  });

  beforeEach(() => {
    data = {
      orderJournal: {
        update: jest.fn(async ({ data: d }: any) => ({ ...order(), ...d })),
      },
      orderObservation: {
        create: jest.fn(async ({ data: d }: any) => ({ id: 'obs-1', ...d })),
      },
      auditLog: { create: jest.fn(async () => ({ id: 'audit-1' })) },
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      $transaction: jest.fn(async (ops: Promise<any>[]) => {
        const out: any[] = [];
        for (const op of ops) out.push(await op);
        return out;
      }),
      orderLine: {
        create: jest.fn(async ({ data: d }: any) => ({ id: 'line-new', ...d })),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      variantMapping: { findMany: jest.fn().mockResolvedValue([]) },
    };
    lookup = { findByAnyIdentifier: jest.fn().mockResolvedValue(order()) };
    voidGuard = {
      resolveBsaleVoidForChange: jest
        .fn()
        .mockResolvedValue({ previousDocId: null, info: null }),
    };
    shippingVariants = { resolveShippingVariantId: jest.fn().mockReturnValue(453) };
    dualWrite = {
      syncOrder: jest
        .fn()
        .mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'updated' }),
    };
  });

  it('conversión a envío persistida → syncOrder del espejo con el id del pedido', async () => {
    const useCase = new ConvertSalesOrderToShippingUseCase(
      data,
      lookup,
      voidGuard,
      shippingVariants,
      dualWrite as any,
    );

    await useCase.execute({
      identifier: '7001',
      body: { reason: 'El cliente pide envío', shippingAddress: 'Av. Lima 100' },
    });

    expect(data.orderJournal.update).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith(ORDER_ID);
  });
});
