import { SalesPollingScheduler } from './sales-polling.scheduler';
import { IngestPaidOrderUseCase } from '../application/use-cases/ingest-paid-order.use-case';

/**
 * HU-004 — Captura REAL de descuentos de checkout en el poller GraphQL.
 * El query pide discountAllocations por línea y la suma viaja como discountPen
 * hasta order_lines."allocatedDiscountPen".
 */
describe('SalesPollingScheduler (HU-004 — descuentos reales en el poller)', () => {
  let scheduler: SalesPollingScheduler;
  let ingest: { execute: jest.Mock };
  let prisma: any;
  let dualWrite: { syncOrder: jest.Mock };
  const originalFetch = global.fetch;
  const originalEnv: Record<string, string | undefined> = {
    SHOPIFY_SHOP_DOMAIN: process.env.SHOPIFY_SHOP_DOMAIN,
    SHOPIFY_CLIENT_ID: process.env.SHOPIFY_CLIENT_ID,
    SHOPIFY_CLIENT_SECRET: process.env.SHOPIFY_CLIENT_SECRET,
  };

  const orderNode = {
    id: 'gid://shopify/Order/6190482190',
    name: '#1620',
    createdAt: '2026-11-10T12:00:00.000Z',
    displayFinancialStatus: 'PAID',
    note: '  Entregar por la tarde  ',
    cancelledAt: null,
    closedAt: null,
    totalPriceSet: { shopMoney: { amount: '96.15' } },
    shippingAddress: {
      firstName: 'Ana',
      lastName: 'Torres',
      company: '',
      address1: '',
      city: '',
      province: '',
    },
    billingAddress: { firstName: 'Ana', lastName: 'Torres', company: '' },
    shippingLine: { title: 'ENVIO LIMA', originalPriceSet: { shopMoney: { amount: '0.00' } } },
    lineItems: {
      nodes: [
        {
          id: 'gid://shopify/LineItem/1',
          name: 'Camiseta',
          quantity: 1,
          variant: { id: 'gid://shopify/ProductVariant/48879461826660', sku: 'CAM-01' },
          originalUnitPriceSet: { shopMoney: { amount: '99.00' } },
          discountAllocations: [{ allocatedAmount: { amount: '2.85' } }],
          image: { url: 'https://cdn.shopify.com/x.png' },
        },
      ],
    },
  };

  beforeEach(() => {
    ingest = {
      execute: jest.fn().mockResolvedValue({ success: true, isDuplicate: false }),
    };
    prisma = {
      orderJournal: {
        findUnique: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      orderLine: {
        count: jest.fn().mockResolvedValue(0),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    dualWrite = {
      syncOrder: jest
        .fn()
        .mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'updated' }),
    };
    scheduler = new SalesPollingScheduler(
      ingest as unknown as IngestPaidOrderUseCase,
      prisma as any,
      dualWrite as any,
    );

    process.env.SHOPIFY_SHOP_DOMAIN = 'test-shop.myshopify.com';
    process.env.SHOPIFY_CLIENT_ID = 'cid';
    process.env.SHOPIFY_CLIENT_SECRET = 'csecret';

    global.fetch = jest.fn(async (url: any, init?: any) => {
      const u = String(url);
      if (u.includes('/admin/oauth/access_token')) {
        return {
          ok: true,
          json: async () => ({ access_token: 'tok-1', expires_in: 3600 }),
        } as any;
      }
      if (u.includes('graphql.json')) {
        const body = String(init?.body ?? '{}');
        if (body.includes('GetRecentPaidOrders')) {
          return {
            ok: true,
            json: async () => ({ data: { orders: { nodes: [orderNode] } } }),
          } as any;
        }
        // Backfills S1/S1b/S1c: sin pendientes en estas pruebas.
        return { ok: true, json: async () => ({ data: { orders: { nodes: [] } } }) } as any;
      }
      throw new Error(`Fetch inesperado en el test: ${u}`);
    }) as any;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('backfill de shopifyCreatedAt → syncOrder del espejo (orders.source_created_at, dual-write T4)', async () => {
    // Hay 1 fila sin fecha de compra y el backfill de GraphQL la encuentra UNA vez
    // (las ventanas siguientes ya no la ven: shopifyCreatedAt quedó poblada).
    prisma.orderJournal.count = jest.fn().mockResolvedValue(1);
    prisma.orderJournal.updateMany = jest
      .fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValue({ count: 0 });
    prisma.orderJournal.findUnique = jest.fn(async (args: any) =>
      args?.select ? { id: 'legacy-order-1' } : null,
    );
    let backfillServed = false;
    global.fetch = jest.fn(async (url: any, init?: any) => {
      const u = String(url);
      if (u.includes('/admin/oauth/access_token')) {
        return { ok: true, json: async () => ({ access_token: 'tok-1', expires_in: 3600 }) } as any;
      }
      if (u.includes('graphql.json')) {
        const body = String(init?.body ?? '{}');
        if (body.includes('GetRecentPaidOrders')) {
          return {
            ok: true,
            json: async () => ({ data: { orders: { nodes: [orderNode] } } }),
          } as any;
        }
        const nodes = backfillServed
          ? []
          : [{ id: 'gid://shopify/Order/6190482190', createdAt: '2026-11-10T12:00:00.000Z' }];
        backfillServed = true;
        return { ok: true, json: async () => ({ data: { orders: { nodes } } }) } as any;
      }
      throw new Error(`Fetch inesperado en el test: ${u}`);
    }) as any;

    await scheduler.pollRecentOrders();

    expect(prisma.orderJournal.updateMany).toHaveBeenCalled();
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith('legacy-order-1');
  });

  it('pide discountAllocations en el query y pasa el descuento sumado como discountPen', async () => {
    const result = await scheduler.pollRecentOrders();

    expect(result.newOrdersIngested).toBe(1);
    expect(ingest.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        shopifyOrderId: '6190482190',
        lineItems: [
          expect.objectContaining({
            shopifyVariantId: '48879461826660',
            discountPen: '2.85',
          }),
        ],
      }),
    );

    const gqlCall = (global.fetch as jest.Mock).mock.calls.find(
      (call) =>
        String(call[0]).includes('graphql.json') &&
        String(call[1]?.body ?? '').includes('GetRecentPaidOrders'),
    );
    expect(gqlCall).toBeDefined();
    expect(String(gqlCall![1].body)).toContain('discountAllocations');
  });

  it('selecciona note en el query y lo pasa como shopifyNote', async () => {
    await scheduler.pollRecentOrders();

    const gqlCall = (global.fetch as jest.Mock).mock.calls.find((call) =>
      String(call[1]?.body ?? '').includes('GetRecentPaidOrders'),
    );
    expect(String(gqlCall![1].body)).toMatch(/\bnote\b/);
    expect(ingest.execute).toHaveBeenCalledWith(
      expect.objectContaining({ shopifyNote: '  Entregar por la tarde  ' }),
    );
  });

  it('card de retiro: pide deliveryMethod del fulfillmentOrder y lo pasa como deliveryMethodType', async () => {
    (orderNode as any).fulfillmentOrders = {
      nodes: [{ status: 'OPEN', deliveryMethod: { methodType: 'PICK_UP', presentedName: 'Calle Manuel Ascencio Segura 307' } }],
    };
    (orderNode as any).shippingLine = {
      title: 'Calle Manuel Ascencio Segura 307, Lima, PE-LMA',
      code: 'Calle Manuel Ascencio Segura 307, Lima, PE-LMA',
      originalPriceSet: { shopMoney: { amount: '0.00' } },
    };
    try {
      await scheduler.pollRecentOrders();

      expect(ingest.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          deliveryMethodType: 'PICK_UP',
          shippingCode: 'Calle Manuel Ascencio Segura 307, Lima, PE-LMA',
        }),
      );
      const gqlCall = (global.fetch as jest.Mock).mock.calls.find(
        (call) =>
          String(call[0]).includes('graphql.json') &&
          String(call[1]?.body ?? '').includes('GetRecentPaidOrders'),
      );
      expect(String(gqlCall![1].body)).toContain('deliveryMethod');
      expect(String(gqlCall![1].body)).toContain('methodType');
    } finally {
      delete (orderNode as any).fulfillmentOrders;
      (orderNode as any).shippingLine = { title: 'ENVIO LIMA', originalPriceSet: { shopMoney: { amount: '0.00' } } };
    }
  });

  it('pide closedAt en el query y NO ingesta pedidos archivados aunque estén pagados', async () => {
    (orderNode as any).closedAt = '2026-12-11T04:15:46Z';
    try {
      const result = await scheduler.pollRecentOrders();

      expect(result.newOrdersIngested).toBe(0);
      expect(ingest.execute).not.toHaveBeenCalled();

      const gqlCall = (global.fetch as jest.Mock).mock.calls.find(
        (call) =>
          String(call[1]?.body ?? '').includes('GetRecentPaidOrders'),
      );
      expect(String(gqlCall![1].body)).toContain('closedAt');
    } finally {
      (orderNode as any).closedAt = null;
    }
  });

  it('pasa la provincia y el distrito de shippingAddress como customerProvince/customerDistrict', async () => {
    orderNode.shippingAddress.city = 'Cerro Colorado';
    orderNode.shippingAddress.province = 'Arequipa';
    try {
      await scheduler.pollRecentOrders();

      expect(ingest.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          customerProvince: 'Arequipa',
          customerDistrict: 'Cerro Colorado',
        }),
      );
    } finally {
      orderNode.shippingAddress.city = '';
      orderNode.shippingAddress.province = '';
    }
  });

  it('sin noteAttributes en GraphQL: lee los atributos por REST solo para la orden nueva', async () => {
    global.fetch = jest.fn(async (url: any) => {
      const u = String(url);
      if (u.includes('/admin/oauth/access_token')) {
        return { ok: true, json: async () => ({ access_token: 'tok-1', expires_in: 3600 }) } as any;
      }
      if (u.includes('graphql.json')) {
        return {
          ok: true,
          json: async () => ({ data: { orders: { nodes: [orderNode] } } }),
        } as any;
      }
      if (u.includes('/admin/api/2026-10/orders/6190482190.json')) {
        return {
          ok: true,
          json: async () => ({
            order: {
              note_attributes: [
                { name: 'delivery_mode', value: 'home_delivery' },
                { name: 'courier', value: 'olva' },
              ],
            },
          }),
        } as any;
      }
      throw new Error(`Fetch inesperado en el test: ${u}`);
    }) as any;

    await scheduler.pollRecentOrders();

    expect(ingest.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        noteAttributes: expect.arrayContaining([
          expect.objectContaining({ name: 'delivery_mode', value: 'home_delivery' }),
          expect.objectContaining({ name: 'courier', value: 'olva' }),
        ]),
      }),
    );

    const gqlCall = (global.fetch as jest.Mock).mock.calls.find((call) =>
      String(call[0]).includes('graphql.json'),
    );
    expect(String(gqlCall![1].body)).not.toContain('noteAttributes');
  });
});
