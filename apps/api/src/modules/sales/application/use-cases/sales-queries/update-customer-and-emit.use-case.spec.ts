import { UpdateSalesCustomerAndEmitUseCase } from './update-customer-and-emit.use-case';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';

/**
 * T4 — dual-write: completar el documento del cliente deja la orden
 * VALIDATED en `orders_journal`; el espejo `orders` debe reflejarlo en la
 * misma ruta.
 */
describe('UpdateSalesCustomerAndEmitUseCase — dual-write (T4)', () => {
  let data: any;
  let emitUseCase: any;
  let dualWrite: { syncOrder: jest.Mock };

  const order = () => ({
    id: ORDER_ID,
    orderNumber: '#1801',
    salesId: 'SHOPIFY-7001',
    customerName: 'Miguel Angel Rodriguez Carrasco',
    customerDniRuc: '72188944',
    bsaleDocumentId: null,
    state: 'REVIEW_REQUIRED',
    errorCode: 'MISSING_CUSTOMER_DOCUMENT',
    reviewContext: {},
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
      orderLine: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      variantMapping: { findMany: jest.fn().mockResolvedValue([]) },
    };
    emitUseCase = { execute: jest.fn().mockResolvedValue(undefined) };
    dualWrite = {
      syncOrder: jest
        .fn()
        .mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'updated' }),
    };
  });

  it('documento completado para emisión → syncOrder del espejo con el id del pedido', async () => {
    const useCase = new UpdateSalesCustomerAndEmitUseCase(data, emitUseCase, dualWrite as any);

    await useCase.execute({
      id: ORDER_ID,
      body: { customerDniRuc: '72188944', customerName: 'Miguel Angel Rodriguez Carrasco' },
    });

    expect(data.orderJournal.update).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith(ORDER_ID);
  });
});
