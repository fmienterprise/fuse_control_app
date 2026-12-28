import { PrismaOrderJournalRepository } from './prisma-order-journal.repository';
import { applyUpdateToFixture } from '../../shipping/flow-actions/sales-flow-actions.harness';

/**
 * Fase 4/contract §4.2 — espejo tipado de las escrituras del repositorio
 * (G-06: split de `prisma-order-journal.repository.spec.ts`, que quedaba
 * sobre el umbral de 700 líneas). Mismas aserciones y MISMOS valores que el
 * bloque original: `orders` se CREA para toda orden nueva (backfill §4.2) y
 * lo escrito en el legado se replica al tipado con el valor persistido.
 */
/**
 * Fase 4 (T6) — espejo tipado de las escrituras del repositorio: `orders` se
 * CREA para toda orden nueva (backfill §4.2) y lo escrito en el legado se
 * replica al tipado con el MISMO valor (la fila se relee YA escrita).
 */
describe('PrismaOrderJournalRepository — espejo tipado Fase 4 (writeTypedState)', () => {
  const baseRow = (over: Record<string, any> = {}) => ({
    id: 'journal-typed-1', salesId: 'SHOPIFY-6190482190', orderNumber: '#1900',
    source: 'SHOPIFY', channel: 'WEB', state: 'RECEIVED', documentTypeId: 50,
    customerName: 'Cliente FUSE', customerDniRuc: '61137172', grossTotalPen: '173.44',
    paidAt: new Date('2026-11-20T10:05:00Z'), createdAt: new Date('2026-11-20T10:00:00Z'),
    updatedAt: new Date('2026-11-20T10:00:00Z'), shipping_dispatch_retry: false,
    fraud_hold: false, fraud_hold_reason: null, fraud_hold_by: null, fraud_hold_at: null,
    fraud_hold_released_by: null, fraud_hold_released_at: null, sales_channel: null,
    seller_name: null, customer_instagram: null, customer_address: null,
    customer_district: null, customer_province: null, customer_carrier_hint: null,
    delivery_mode: null, delivery_courier: null, delivery_choice_source: null,
    delivery_choice_conflict: false, delivery_address2_raw: null, ...over,
  });

  const makeDouble = (row: any) => ({
    row,
    orderJournal: { create: jest.fn().mockResolvedValue({ id: row.id, lines: [] }) },
    $executeRaw: jest.fn(async (strings: TemplateStringsArray, ...args: any[]) => {
      applyUpdateToFixture(strings.join('?'), args, row);
      return 1;
    }),
    $queryRaw: jest.fn(async () => [{ ...row }]),
    order: {
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockImplementation(async (args: any) => ({ id: 'typed-repo', ...args?.create })),
    },
    orderShipment: {
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockImplementation(async (args: any) => ({ ...args?.create })),
    },
  });

  it('createOrderWithLines crea la fila orders ausente con el mapa §4.2 (sin satélite si no hay logística)', async () => {
    const dbl = makeDouble(baseRow());
    const repo = new PrismaOrderJournalRepository(dbl as any);

    await repo.createOrderWithLines({
      shopifyOrderId: '6190482190', orderNumber: '#1900', salesId: 'SHOPIFY-6190482190',
      documentTypeId: 50, customerName: 'Cliente FUSE', grossTotalPen: '173.44',
      paidAt: new Date('2026-12-05T10:00:00.000Z'), lines: [],
    });

    expect(dbl.order.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { salesId: 'SHOPIFY-6190482190' },
        create: expect.objectContaining({ salesId: 'SHOPIFY-6190482190', orderNumber: '#1900', documentTypeId: 50 }),
      }),
    );
    expect(dbl.orderShipment.upsert).not.toHaveBeenCalled();
  });

  it('createOrderWithLines replica los datos de entrega (incl. choiceSource/address2Raw) al tipado', async () => {
    const row = baseRow({ delivery_mode: 'home_delivery', delivery_courier: 'olva',
      delivery_choice_source: 'web', delivery_address2_raw: 'Addr 2' });
    const dbl = makeDouble(row);
    const repo = new PrismaOrderJournalRepository(dbl as any);

    await repo.createOrderWithLines({
      shopifyOrderId: '6190482190', orderNumber: '#1900', salesId: 'SHOPIFY-6190482190',
      documentTypeId: 50, customerName: 'Cliente FUSE', grossTotalPen: '173.44',
      paidAt: new Date('2026-12-05T10:00:00.000Z'), deliveryMode: 'home_delivery',
      deliveryCourier: 'olva', deliveryChoiceSource: 'web', deliveryAddress2Raw: 'Addr 2',
      lines: [],
    });

    // Contract §4.2: delivery_* es dropeada — el legado no se escribe…
    expect(dbl.$executeRaw).not.toHaveBeenCalled();
    // …y el tipado recibe los MISMOS hechos.
    expect(dbl.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          deliveryMode: 'home_delivery',
          quote: expect.objectContaining({ courier: 'olva', choiceSource: 'web', choiceConflict: false }),
          destination: expect.objectContaining({ address2Raw: 'Addr 2' }),
          dispatchRetry: false,
        }),
      }),
    );
  });

  it('saveContactFields replica la dirección/distrito/hint COALESCE-resueltos al tipado', async () => {
    const dbl = makeDouble(baseRow({ id: 'journal-contact' }));
    const repo = new PrismaOrderJournalRepository(dbl as any);

    await repo.saveContactFields('journal-contact', {
      customerPhone: '987654321', customerAddress: 'Av. Los Rosales 123',
      customerDistrict: 'Los Olivos', customerCarrierHint: 'Olva Delivery',
    });

    expect(dbl.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          destination: expect.objectContaining({ address: 'Av. Los Rosales 123', district: 'Los Olivos' }),
          quote: expect.objectContaining({ carrierHint: 'Olva Delivery' }),
        }),
      }),
    );
    expect(dbl.order.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { salesId: 'SHOPIFY-6190482190' } }),
    );
  });
});
