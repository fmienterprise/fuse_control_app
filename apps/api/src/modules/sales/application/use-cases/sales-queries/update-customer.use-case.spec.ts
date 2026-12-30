import { UpdateSalesCustomerUseCase } from './update-customer.use-case';
import { applyUpdateToFixture } from '../../../../shipping/flow-actions/sales-flow-actions.harness';

/**
 * Fase 4 (T6) — espejo tipado de update-customer: los contactos editables
 * (address/district/province → destination; salesChannel/sellerName →
 * customerSocialHandle §2.1) se siguen persistiendo en el legado (su
 * lectura previa kept-on-legacy sigue viéndolos) Y se replican al modelo
 * tipado con el MISMO valor, en el mismo límite secuencial de hoy (sin tx).
 */
const ORDER_ID = '22222222-2222-4222-8222-222222221750';

const makeOrder = (over: Record<string, any> = {}) => ({
  id: ORDER_ID,
  shopifyOrderId: '6190999999',
  orderNumber: '#1750',
  salesId: 'SHOPIFY-6190999999',
  source: 'SHOPIFY',
  channel: 'WEB',
  state: 'VALIDATED',
  documentTypeId: 50,
  bsaleDocumentId: null,
  customerDniRuc: '72471355',
  customerName: 'Cliente Original',
  grossTotalPen: '173.44',
  paidAt: new Date('2026-11-20T10:05:00Z'),
  createdAt: new Date('2026-11-20T10:00:00Z'),
  updatedAt: new Date('2026-11-20T10:00:00Z'),
  customer_phone: '900000001',
  customer_address: 'Dir previa',
  customer_district: 'Rimac',
  customer_province: 'Lima',
  sales_channel: null,
  seller_name: null,
  customer_instagram: null,
  shipping_dispatch_retry: false,
  ...over,
});

const makeData = (row: any) => ({
  row,
  orderJournal: {
    findFirst: jest.fn().mockResolvedValue(row),
    update: jest.fn().mockImplementation(async ({ data }: any) => ({ ...row, ...data })),
  },
  auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-uc' }) },
  $executeRaw: jest.fn(async (strings: TemplateStringsArray, ...args: any[]) => {
    applyUpdateToFixture(strings.join('?'), args, row);
    return 1;
  }),
  $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
    const sql = strings.join('?');
    // Fase 4: fila COMPLETA post-write que relee writeTypedState (espejo §4.2).
    if (sql.includes('SELECT id')) return [{ ...row }];
    // Lectura previa kept-on-legacy (audit «previous» + respuesta).
    return [
      {
        customer_phone: row.customer_phone ?? null,
        customer_address: row.customer_address ?? null,
        customer_district: row.customer_district ?? null,
        customer_province: row.customer_province ?? null,
        sales_channel: row.sales_channel ?? null,
        seller_name: row.seller_name ?? null,
      },
    ];
  }),
  order: {
    findUnique: jest.fn().mockResolvedValue(null),
    update: jest.fn().mockResolvedValue({}),
    upsert: jest
      .fn()
      .mockImplementation(async (args: any) => ({ id: 'typed-uc', ...args?.create })),
  },
  orderShipment: {
    findUnique: jest.fn().mockResolvedValue(null),
    update: jest.fn().mockResolvedValue({}),
    upsert: jest.fn().mockImplementation(async (args: any) => ({ ...args?.create })),
  },
});

const build = (data: any, row: any) =>
  new UpdateSalesCustomerUseCase(
    data as any,
    { findByIdOrShopifyId: jest.fn().mockResolvedValue(row) } as any,
  );

describe('UpdateSalesCustomerUseCase — espejo tipado Fase 4 (writeTypedState)', () => {
  it('replica contactos y redes al tipado con los MISMOS valores persistidos en el legado', async () => {
    const row = makeOrder();
    const data = makeData(row);
    const useCase = build(data, row);

    const result = await useCase.execute({
      id: ORDER_ID,
      body: {
        customerAddress: 'Av. Nueva 456',
        customerDistrict: 'Callao',
        customerProvince: 'Lima',
        salesChannel: 'Instagram',
        sellerName: 'vendedor1',
      },
      user: { id: 'u1', fullName: 'Samir Admin', role: 'Ow' } as any,
    });

    // Contract §4.2: el legado SOLO conserva la keep-list customer_phone;
    // address/district/sales_channel/seller_name son dropeadas.
    const legacySql = data.$executeRaw.mock.calls[0][0].join('?');
    expect(legacySql).toContain('customer_phone');
    expect(legacySql).not.toMatch(/customer_address|customer_district|sales_channel|seller_name/);
    // Tipado: destination + social con los MISMOS valores.
    expect(data.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          destination: expect.objectContaining({
            address: 'Av. Nueva 456',
            district: 'Callao',
            province: 'Lima',
          }),
        }),
      }),
    );
    expect(data.order.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { salesId: 'SHOPIFY-6190999999' },
        create: expect.objectContaining({
          salesChannel: 'Instagram',
          customerSocialHandle: 'vendedor1',
        }),
      }),
    );
    // Respuesta byte-idéntica a la de hoy.
    expect(result).toMatchObject({
      customerAddress: 'Av. Nueva 456',
      customerDistrict: 'Callao',
      customerProvince: 'Lima',
      salesChannel: 'Instagram',
      sellerName: 'vendedor1',
    });
  });

  it('actualización parcial (solo teléfono): el espejo sincroniza desde el legado sin pisar nada', async () => {
    const row = makeOrder();
    const data = makeData(row);
    const useCase = build(data, row);

    const result = await useCase.execute({
      id: ORDER_ID,
      body: { customerPhone: '+51 987654321' },
      user: { id: 'u1', fullName: 'Samir Admin', role: 'Ow' } as any,
    });

    expect(data.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          destination: expect.objectContaining({
            address: 'Dir previa',
            district: 'Rimac',
            province: 'Lima',
          }),
        }),
      }),
    );
    expect(data.order.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ salesChannel: null, customerSocialHandle: null }),
      }),
    );
    // Respuesta: lo no editado sale de la lectura previa kept-on-legacy.
    expect(result).toMatchObject({
      customerPhone: '+51 987654321',
      customerAddress: 'Dir previa',
      salesChannel: null,
    });
  });

  /**
   * T60 (R2.14) — llamador autocommit: el `SELECT … FOR UPDATE` de la relectura
   * de `writeTypedState` salía en el CLIENTE RAÍZ y el bloqueo por pedido se
   * liberaba al terminar el statement, dejando el read-modify-write tipado
   * sin la protección de lost updates que R2.14 estableció.
   */
  it('T60 (R2.14): la escritura tipada corre en el handle de $transaction (FOR UPDATE hasta el commit)', async () => {
    const row = makeOrder();
    const data: any = makeData(row);
    const tx: any = makeData(row);
    data.$transaction = jest.fn(async (arg: any) => (typeof arg === 'function' ? arg(tx) : arg));
    const useCase = build(data, row);

    await useCase.execute({
      id: ORDER_ID,
      body: { customerAddress: 'Av. Nueva 456' },
      user: { id: 'u1', fullName: 'Samir Admin', role: 'Ow' } as any,
    });

    const forUpdateReads = (db: any) =>
      db.$queryRaw.mock.calls.filter(([s]: any[]) =>
        String(s.join('?')).includes('FOR UPDATE'),
      ).length;
    const typedWrites = (db: any) => db.orderShipment.upsert.mock.calls.length;

    // RED observado: rootForUpdateReads=1, txForUpdateReads=0, txCalls=0
    // (la llamada iba en autocommit al cliente raíz).
    expect({
      rootForUpdateReads: forUpdateReads(data),
      txForUpdateReads: forUpdateReads(tx),
      txCalls: data.$transaction.mock.calls.length,
      writeOnTx: typedWrites(tx),
      writeOnRoot: typedWrites(data),
    }).toEqual({
      rootForUpdateReads: 0,
      txForUpdateReads: 1,
      txCalls: 1,
      writeOnTx: 1,
      writeOnRoot: 0,
    });
  });
});
