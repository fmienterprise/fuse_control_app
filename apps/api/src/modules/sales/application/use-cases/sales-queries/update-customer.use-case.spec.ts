import { UpdateSalesCustomerUseCase } from './update-customer.use-case';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';

/**
 * T4 — dual-write: `POST /sales/orders/:id/update-customer` escribe
 * customer_* / sales_channel / seller_name en `orders_journal`; el espejo
 * `orders`/`order_shipments` debe quedar sincronizado en la misma ruta.
 */
describe('UpdateSalesCustomerUseCase — dual-write (T4)', () => {
  let data: any;
  let lookup: any;
  let dualWrite: { syncOrder: jest.Mock };

  const order = () => ({
    id: ORDER_ID,
    orderNumber: '#1801',
    salesId: 'SHOPIFY-7001',
    customerName: 'Miguel Angel Rodriguez Carrasco',
    customerDniRuc: '72188944',
    customerPhone: null,
    bsaleDocumentId: null,
    state: 'COMPLETED',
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
    lookup = { findByIdOrShopifyId: jest.fn().mockResolvedValue(order()) };
    dualWrite = {
      syncOrder: jest
        .fn()
        .mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'updated' }),
    };
  });

  it('customer actualizado en orders_journal → syncOrder del espejo con el id del pedido', async () => {
    const useCase = new UpdateSalesCustomerUseCase(data, lookup, dualWrite as any);

    await useCase.execute({
      id: ORDER_ID,
      body: { customerName: 'Ana Torres Ruiz', customerPhone: '999888777' },
    });

    expect(data.orderJournal.update).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith(ORDER_ID);
  });
});
