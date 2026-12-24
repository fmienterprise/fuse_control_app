import { ConvertSalesOrderToPickupUseCase } from './convert-to-pickup.use-case';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';

/**
 * T4 — dual-write: convertir envío (50) → recojo (49) cambia
 * documentTypeId/grossTotalPen/state en `orders_journal`; el espejo
 * `orders` debe reflejarlo en la misma ruta.
 */
describe('ConvertSalesOrderToPickupUseCase — dual-write (T4)', () => {
  let data: any;
  let lookup: any;
  let voidGuard: any;
  let dualWrite: { syncOrder: jest.Mock };

  const order = () => ({
    id: ORDER_ID,
    orderNumber: '#1801',
    salesId: 'SHOPIFY-7001',
    documentTypeId: 50,
    bsaleDocumentId: null,
    bsaleSerialNumber: null,
    grossTotalPen: '116.00',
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
      orderLine: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      variantMapping: { findMany: jest.fn().mockResolvedValue([]) },
    };
    lookup = { findByAnyIdentifier: jest.fn().mockResolvedValue(order()) };
    voidGuard = {
      resolveBsaleVoidForChange: jest
        .fn()
        .mockResolvedValue({ previousDocId: null, info: null }),
    };
    dualWrite = {
      syncOrder: jest
        .fn()
        .mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'updated' }),
    };
  });

  it('conversión a recojo persistida → syncOrder del espejo con el id del pedido', async () => {
    const useCase = new ConvertSalesOrderToPickupUseCase(
      data,
      lookup,
      voidGuard,
      dualWrite as any,
    );

    await useCase.execute({
      identifier: '7001',
      body: { reason: 'El cliente retira en tienda' },
    });

    expect(data.orderJournal.update).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith(ORDER_ID);
  });
});
