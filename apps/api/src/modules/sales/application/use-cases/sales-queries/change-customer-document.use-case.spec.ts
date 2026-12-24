import { ChangeSalesCustomerDocumentUseCase } from './change-customer-document.use-case';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';

/**
 * T4 — dual-write: cambiar el DNI/RUC del cliente escribe
 * customerDniRuc/customerDocument* en `orders_journal`; el espejo `orders`
 * debe reflejarlo en la misma ruta.
 */
describe('ChangeSalesCustomerDocumentUseCase — dual-write (T4)', () => {
  let data: any;
  let lookup: any;
  let voidGuard: any;
  let emitUseCase: any;
  let dualWrite: { syncOrder: jest.Mock };

  const order = () => ({
    id: ORDER_ID,
    orderNumber: '#1801',
    salesId: 'SHOPIFY-7001',
    customerName: 'Miguel Angel Rodriguez Carrasco',
    customerDniRuc: '72188944',
    customerDocumentType: 'DNI',
    bsaleDocumentId: null,
    bsaleSerialNumber: null,
    state: 'REVIEW_REQUIRED',
    errorCode: 'STOCK_REVIEW',
    reviewContext: {},
    lines: [],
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
    lookup = { findByIdOrShopifyId: jest.fn().mockResolvedValue(order()) };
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

  it('documento del cliente cambiado → syncOrder del espejo con el id del pedido', async () => {
    const useCase = new ChangeSalesCustomerDocumentUseCase(
      data,
      lookup,
      voidGuard,
      emitUseCase,
      dualWrite as any,
    );

    await useCase.execute({
      identifier: '7001',
      body: { customerDniRuc: '72188945', reason: 'Corrección de documento' },
    });

    expect(data.orderJournal.update).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith(ORDER_ID);
  });
});
