import { ReissueSalesOrderUseCase } from './reissue-after-void.use-case';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';

/**
 * T4 — dual-write: re-emisión tras anulación rota salesId y deja la orden
 * VALIDATED en `orders_journal`; el espejo `orders` debe reflejarlo en la
 * misma ruta.
 */
describe('ReissueSalesOrderUseCase — dual-write (T4)', () => {
  let data: any;
  let voidGuard: any;
  let emitUseCase: any;
  let dualWrite: { syncOrder: jest.Mock };

  const order = () => ({
    id: ORDER_ID,
    orderNumber: '#1801',
    salesId: 'SHOPIFY-7001',
    documentTypeId: 50,
    bsaleDocumentId: 9001,
    bsaleSerialNumber: 'F001-0009001',
    grossTotalPen: '116.00',
    state: 'COMPLETED',
    errorCode: null,
    reviewContext: null,
    lines: [],
  });

  beforeEach(() => {
    data = {
      orderJournal: {
        findFirst: jest.fn().mockResolvedValue(order()),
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
        update: jest.fn(async ({ data: d }: any) => ({ id: 'line-1', ...d })),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      variantMapping: { findMany: jest.fn().mockResolvedValue([]) },
    };
    voidGuard = {
      resolveBsaleVoidForChange: jest
        .fn()
        .mockResolvedValue({ previousDocId: null, info: null }),
    };
    emitUseCase = { execute: jest.fn().mockResolvedValue(undefined) };
    dualWrite = {
      syncOrder: jest
        .fn()
        .mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'updated' }),
    };
  });

  it('re-emisión tras anulación persistida → syncOrder del espejo con el id del pedido', async () => {
    const useCase = new ReissueSalesOrderUseCase(data, voidGuard, emitUseCase, dualWrite as any);

    await useCase.execute({
      identifier: '7001',
      body: { reason: 'Robo de la mercadería' },
    });

    expect(data.orderJournal.update).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith(ORDER_ID);
  });
});
