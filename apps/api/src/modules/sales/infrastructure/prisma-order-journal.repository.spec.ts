import { OrderState } from '@fuse/shared-types';
import { PrismaOrderJournalRepository } from './prisma-order-journal.repository';
import { applyUpdateToFixture } from '../../shipping/flow-actions/sales-flow-actions.harness';

/**
 * HU-004 — El discountPen calculado en ingesta DEBE llegar a
 * order_lines."allocatedDiscountPen" (columna sobre la que el emisor exige
 * ORDER_TOTAL_NOT_REPRESENTABLE). Este espec valida el mapeo exacto del
 * repositorio Prisma.
 */
describe('PrismaOrderJournalRepository (HU-004 — allocatedDiscountPen)', () => {
  let create: jest.Mock;
  let repo: PrismaOrderJournalRepository;

  beforeEach(() => {
    create = jest.fn().mockResolvedValue({ id: 'journal-1', lines: [] });
    repo = new PrismaOrderJournalRepository({ orderJournal: { create } } as any);
  });

  const basePayload = (lines: any[]) => ({
    shopifyOrderId: '6190482190',
    orderNumber: '#1620',
    salesId: 'SHOPIFY-6190482190',
    documentTypeId: 50,
    shippingServiceVariantId: 453,
    customerDniRuc: '60749888',
    customerName: 'Ana Torres',
    grossTotalPen: '96.15',
    paidAt: new Date('2026-11-10T16:45:00.000Z'),
    shopifyCreatedAt: '2026-11-10T12:00:00.000Z',
    lines,
  });

  it('mapea discountPen de cada línea a allocatedDiscountPen al crear la orden', async () => {
    await repo.createOrderWithLines(
      basePayload([
        {
          shopifyVariantId: '48879461826660',
          bsaleVariantId: 0,
          quantity: 1,
          unitPricePen: '99.00',
          discountPen: '2.85',
        },
      ]),
    );

    const data = create.mock.calls[0][0].data;
    expect(data.lines.create).toHaveLength(1);
    expect(data.lines.create[0].allocatedDiscountPen).toBe('2.85');
    expect(data.lines.create[0].shopifyUnitPricePen).toBe('99.00');
  });

  it('conserva 0.00 cuando la línea no tiene descuento', async () => {
    await repo.createOrderWithLines(
      basePayload([
        {
          shopifyVariantId: '48879461826660',
          bsaleVariantId: 0,
          quantity: 1,
          unitPricePen: '159.00',
          discountPen: '0.00',
        },
      ]),
    );

    expect(create.mock.calls[0][0].data.lines.create[0].allocatedDiscountPen).toBe('0.00');
  });

  it('usa 0 cuando discountPen viene ausente (defensa)', async () => {
    await repo.createOrderWithLines(
      basePayload([
        {
          shopifyVariantId: '48879461826660',
          bsaleVariantId: 0,
          quantity: 1,
          unitPricePen: '159.00',
        },
      ]),
    );

    expect(create.mock.calls[0][0].data.lines.create[0].allocatedDiscountPen).toBe(0);
  });
});

/**
 * §7.8 — Contacto REAL del pedido (columnas AÑADIDAS con SQL plano:
 * customer_phone / customer_address / customer_district).
 * El cliente Prisma tipado NO las conoce: la lectura usa $queryRaw y la
 * escritura COALESCE para rellenar SOLO lo vacío (jamás pisa un dato real
 * ni sustituye NULL por cadena vacía).
 */
describe('PrismaOrderJournalRepository — contacto real (§7.8)', () => {
  const journalRow = { id: 'journal-uuid-1', orderNumber: '#1740', state: 'VALIDATED' };

  it('findPendingEmission fusiona phone/address/district leídos con SQL plano', async () => {
    const findMany = jest.fn().mockResolvedValue([journalRow]);
    const $queryRaw = jest.fn().mockResolvedValue([
      {
        id: 'journal-uuid-1',
        customer_phone: '987654321',
        customer_address: 'Av. Los Rosales 123',
        customer_district: 'Los Olivos',
      },
    ]);
    const repo = new PrismaOrderJournalRepository({ orderJournal: { findMany }, $queryRaw } as any);

    const rows = await repo.findPendingEmission();

    expect(findMany).toHaveBeenCalledTimes(1);
    expect($queryRaw).toHaveBeenCalledTimes(1);
    expect(rows[0]).toMatchObject({
      customerPhone: '987654321',
      customerAddress: 'Av. Los Rosales 123',
      customerDistrict: 'Los Olivos',
    });
  });

  it('sin columnas en la base (esquema viejo) devuelve las filas sin contacto, sin romper', async () => {
    const findMany = jest.fn().mockResolvedValue([journalRow]);
    const $queryRaw = jest.fn().mockRejectedValue(new Error('column customer_phone does not exist'));
    const repo = new PrismaOrderJournalRepository({ orderJournal: { findMany }, $queryRaw } as any);

    const rows = await repo.findPendingEmission();

    expect(rows).toHaveLength(1);
    expect(rows[0].orderNumber).toBe('#1740');
    expect(rows[0].customerPhone).toBeUndefined();
  });

  it('T23: createOrderWithLines persiste contacto, provincia y cotización recibidos en ingesta', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'journal-t23', lines: [] });
    const $executeRaw = jest.fn().mockResolvedValue(1);
    const repo = new PrismaOrderJournalRepository({ orderJournal: { create }, $executeRaw } as any);

    await repo.createOrderWithLines({
      shopifyOrderId: '6190482190',
      orderNumber: '#1842',
      salesId: 'SHOPIFY-6190482190',
      documentTypeId: 50,
      customerName: 'María Fernanda Ríos',
      grossTotalPen: '171.00',
      paidAt: new Date('2026-12-05T10:00:00.000Z'),
      customerPhone: '987654321',
      customerAddress: 'Av. Los Rosales 123',
      customerDistrict: 'Los Olivos',
      customerProvince: 'Lima',
      quoteBulto: 'M',
      quoteZona: 'Lima Norte',
      quoteTariffPen: '12.00',
      lines: [],
    });

    expect(create).toHaveBeenCalledTimes(1);
    expect($executeRaw).toHaveBeenCalledTimes(1);
    const sql = $executeRaw.mock.calls[0][0].join('?');
    expect(sql).toContain('customer_phone');
    expect(sql).toContain('customer_address');
    expect(sql).toContain('customer_district');
    expect(sql).toContain('customer_province');
    expect(sql).toContain('quote_bulto');
    expect(sql).toContain('quote_zona');
    expect(sql).toContain('quote_tariff_pen');
    expect($executeRaw.mock.calls[0].slice(1)).toEqual([
      '987654321',
      'Av. Los Rosales 123',
      'Los Olivos',
      'Lima',
      'M',
      'Lima Norte',
      '12.00',
      'journal-t23',
    ]);
  });

  it('saveContactFields persiste con COALESCE por campo y id::uuid', async () => {
    const $executeRaw = jest.fn().mockResolvedValue(1);
    const repo = new PrismaOrderJournalRepository({ $executeRaw } as any);

    await repo.saveContactFields('journal-uuid-1', {
      customerPhone: '987654321',
      customerAddress: null,
      customerDistrict: 'Los Olivos',
      customerCarrierHint: 'Olva Delivery',
    });

    const sql = $executeRaw.mock.calls[0][0].join('?');
    expect(sql).toContain('COALESCE(customer_phone');
    expect(sql).toContain('COALESCE(customer_address');
    expect(sql).toContain('COALESCE(customer_district');
    expect(sql).toContain('COALESCE(customer_carrier_hint');
    expect(sql).toContain('::uuid');
    expect($executeRaw.mock.calls[0].slice(1)).toEqual([
      '987654321',
      null,
      'Los Olivos',
      'Olva Delivery',
      'journal-uuid-1',
    ]);
    // Solo columnas de contacto: jamás toca el estado fiscal ni otras columnas
    expect(sql).not.toMatch(/\bstate\b/);
  });
});

describe('PrismaOrderJournalRepository — multi-canal (T9a / S5)', () => {
  it('findByBsaleDocumentId encuentra doc BSale por clave compuesta sin chocar con shopifyOrderId null', async () => {
    const bsaleOrder = {
      id: 'journal-bsale-1',
      shopifyOrderId: null,
      bsaleDocumentId: 90123,
      documentTypeId: 51,
      source: 'BSALE',
      channel: 'REDES',
      state: 'COMPLETED',
      lines: [],
    };
    const findUnique = jest.fn().mockResolvedValue(bsaleOrder);
    const repo = new PrismaOrderJournalRepository({ orderJournal: { findUnique } } as any);

    const found = await repo.findByBsaleDocumentId(90123, 51);

    expect(findUnique).toHaveBeenCalledWith({
      where: {
        bsaleDocumentId_documentTypeId: {
          bsaleDocumentId: 90123,
          documentTypeId: 51,
        },
      },
      include: { lines: true },
    });
    expect(found).toEqual(bsaleOrder);
  });

  it('findByBsaleDocumentId devuelve null sin consultar si falta documentId o docTypeId', async () => {
    const findUnique = jest.fn();
    const repo = new PrismaOrderJournalRepository({ orderJournal: { findUnique } } as any);

    expect(await repo.findByBsaleDocumentId(null as any, 51)).toBeNull();
    expect(await repo.findByBsaleDocumentId(90123, undefined as any)).toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('createOrderWithLines persiste venta BSale sin shopifyOrderId con source, channel y estado COMPLETED', async () => {
    const create = jest.fn().mockResolvedValue({
      id: 'journal-bsale-2',
      shopifyOrderId: null,
      bsaleDocumentId: 90124,
      documentTypeId: 51,
      source: 'BSALE',
      channel: 'TIENDA',
      state: 'COMPLETED',
      lines: [],
    });
    const repo = new PrismaOrderJournalRepository({ orderJournal: { create } } as any);

    await repo.createOrderWithLines({
      shopifyOrderId: null,
      orderNumber: 'B001-0006235',
      salesId: 'BSALE-90124',
      source: 'BSALE',
      channel: 'TIENDA',
      state: 'COMPLETED' as any,
      documentTypeId: 51,
      shippingServiceVariantId: null,
      bsaleDocumentId: 90124,
      bsaleSerialNumber: 'B001-0006235',
      sellerId: 7,
      customerDniRuc: '72849102',
      customerName: 'Cliente Tienda LN',
      grossTotalPen: '120.00',
      paidAt: new Date('2026-12-01T15:00:00.000Z'),
      lines: [
        {
          shopifyVariantId: null,
          bsaleVariantId: 1534,
          quantity: 1,
          unitPricePen: '120.00',
          discountPen: '0.00',
        },
      ],
    });

    const data = create.mock.calls[0][0].data;
    expect(data.shopifyOrderId).toBeNull();
    expect(data.bsaleDocumentId).toBe(90124);
    expect(data.documentTypeId).toBe(51);
    expect(data.source).toBe('BSALE');
    expect(data.channel).toBe('TIENDA');
    expect(data.state).toBe('COMPLETED');
    expect(data.sellerId).toBe(7);
    expect(data.bsaleSerialNumber).toBe('B001-0006235');
    expect(data.lines.create[0].shopifyVariantId).toBeNull();
    expect(data.lines.create[0].bsaleVariantId).toBe(1534);
  });

  it('createOrderWithLines conserva defaults Shopify (source=SHOPIFY, channel=WEB, state=RECEIVED)', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'journal-shopify-1', lines: [] });
    const repo = new PrismaOrderJournalRepository({ orderJournal: { create } } as any);

    await repo.createOrderWithLines({
      shopifyOrderId: '6190482190',
      orderNumber: '#1620',
      salesId: 'SHOPIFY-6190482190',
      documentTypeId: 50,
      shippingServiceVariantId: 453,
      customerDniRuc: '60749888',
      customerName: 'Ana Torres',
      grossTotalPen: '96.15',
      paidAt: new Date('2026-11-10T16:45:00.000Z'),
      lines: [],
    });

    const data = create.mock.calls[0][0].data;
    expect(data.source).toBe('SHOPIFY');
    expect(data.channel).toBe('WEB');
    expect(data.state).toBe('RECEIVED');
    expect(data.bsaleDocumentId).toBeNull();
  });

  it('propaga error único P2002 al intentar crear dos pedidos con el mismo bsaleDocumentId + documentTypeId', async () => {
    const uniqueError = Object.assign(
      new Error('Unique constraint failed on the fields: (`bsaleDocumentId`,`documentTypeId`)'),
      { code: 'P2002', meta: { target: ['bsaleDocumentId', 'documentTypeId'] } },
    );
    const create = jest
      .fn()
      .mockResolvedValueOnce({ id: 'journal-bsale-1', bsaleDocumentId: 90125, documentTypeId: 45 })
      .mockRejectedValueOnce(uniqueError);
    const repo = new PrismaOrderJournalRepository({ orderJournal: { create } } as any);

    const payload = {
      shopifyOrderId: null,
      orderNumber: 'B001-0007001',
      salesId: 'BSALE-90125',
      source: 'BSALE',
      channel: 'REDES',
      state: 'COMPLETED',
      documentTypeId: 45,
      bsaleDocumentId: 90125,
      customerDniRuc: '72849102',
      customerName: 'Cliente Redes',
      grossTotalPen: '150.00',
      paidAt: new Date('2026-12-01T16:00:00.000Z'),
      lines: [],
    };

    const first = await repo.createOrderWithLines(payload);
    expect(first.id).toBe('journal-bsale-1');
    await expect(repo.createOrderWithLines(payload)).rejects.toMatchObject({ code: 'P2002' });
  });

  it('findBySalesId y findById consultan el journal con sus líneas', async () => {
    const findUnique = jest.fn().mockResolvedValue({ id: 'journal-1', salesId: 'BSALE-90124', lines: [] });
    const repo = new PrismaOrderJournalRepository({ orderJournal: { findUnique } } as any);

    await repo.findBySalesId('BSALE-90124');
    expect(findUnique).toHaveBeenCalledWith({
      where: { salesId: 'BSALE-90124' },
      include: { lines: true },
    });

    await repo.findById('journal-1');
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 'journal-1' },
      include: { lines: true },
    });
  });
});

describe('PrismaOrderJournalRepository — S10 void state persistence', () => {
  it('saveState preserves omitted BSale document identity while setting FAILED + BSALE_VOIDED', async () => {
    const update = jest.fn().mockResolvedValue({ id: 'journal-1730' });
    const repo = new PrismaOrderJournalRepository({ orderJournal: { update } } as any);

    await repo.saveState('journal-1730', OrderState.FAILED, { errorCode: 'BSALE_VOIDED' });

    expect(update).toHaveBeenCalledWith({
      where: { id: 'journal-1730' },
      data: { state: OrderState.FAILED, errorCode: 'BSALE_VOIDED' },
    });
    const data = update.mock.calls[0][0].data;
    expect(data).not.toHaveProperty('bsaleDocumentId');
    expect(data).not.toHaveProperty('bsaleSerialNumber');
  });

  it('transitionToBsaleVoided matches the complete snapshot and reports the atomic winner', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const repo = new PrismaOrderJournalRepository({ orderJournal: { updateMany } } as any);

    const won = await repo.transitionToBsaleVoided({
      orderId: 'journal-1730',
      state: OrderState.COMPLETED,
      errorCode: null,
      salesId: 'SHOPIFY-19020707004516',
      bsaleDocumentId: 18076,
      bsaleSerialNumber: 'TK07-1025',
      documentTypeId: 49,
    });

    expect(won).toBe(true);
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: 'journal-1730',
        state: OrderState.COMPLETED,
        errorCode: null,
        salesId: 'SHOPIFY-19020707004516',
        bsaleDocumentId: 18076,
        bsaleSerialNumber: 'TK07-1025',
        documentTypeId: 49,
      },
      data: { state: OrderState.FAILED, errorCode: 'BSALE_VOIDED' },
    });
  });

  it('transitionToBsaleVoided attaches only requested identity in the same guarded update', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const repo = new PrismaOrderJournalRepository({ orderJournal: { updateMany } } as any);

    await repo.transitionToBsaleVoided(
      {
        orderId: 'journal-1730',
        state: OrderState.COMPLETED,
        errorCode: null,
        salesId: 'SHOPIFY-19020707004516',
        bsaleDocumentId: null,
        bsaleSerialNumber: null,
        documentTypeId: 49,
      },
      { bsaleDocumentId: 18076, bsaleSerialNumber: 'TK07-1025' },
    );

    expect(updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ bsaleDocumentId: null, bsaleSerialNumber: null }),
      data: {
        state: OrderState.FAILED,
        errorCode: 'BSALE_VOIDED',
        bsaleDocumentId: 18076,
        bsaleSerialNumber: 'TK07-1025',
      },
    });
  });

  it('transitionToBsaleVoided returns false when the snapshot no longer matches', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 0 });
    const repo = new PrismaOrderJournalRepository({ orderJournal: { updateMany } } as any);

    const won = await repo.transitionToBsaleVoided({
      orderId: 'journal-1730',
      state: OrderState.COMPLETED,
      errorCode: null,
      salesId: 'SHOPIFY-19020707004516-R1',
      bsaleDocumentId: 18077,
      bsaleSerialNumber: 'TK07-1026',
      documentTypeId: 49,
    });

    expect(won).toBe(false);
  });
});

describe('PrismaOrderJournalRepository — T24 customerName persistence in saveState', () => {
  it('saveState forwards customerName when provided and omits it when undefined', async () => {
    const update = jest.fn().mockResolvedValue({ id: 'journal-t24' });
    const repo = new PrismaOrderJournalRepository({ orderJournal: { update } } as any);

    await repo.saveState('journal-t24', OrderState.COMPLETED, {
      bsaleDocumentId: 89413,
      bsaleSerialNumber: 'TK08-1066',
      customerName: 'MARIA FERNANDA RIOS PEREZ',
      errorCode: null,
      reviewContext: null,
    });

    expect(update).toHaveBeenCalledWith({
      where: { id: 'journal-t24' },
      data: expect.objectContaining({
        state: OrderState.COMPLETED,
        bsaleDocumentId: 89413,
        bsaleSerialNumber: 'TK08-1066',
        customerName: 'MARIA FERNANDA RIOS PEREZ',
      }),
    });

    update.mockClear();
    await repo.saveState('journal-t24', OrderState.VALIDATED, { errorCode: null });
    expect(update.mock.calls[0][0].data).not.toHaveProperty('customerName');
  });
});

describe('PrismaOrderJournalRepository — T32 sales_channel and seller_name persistence', () => {
  it('createOrderWithLines persists salesChannel and sellerName via COALESCE SQL when provided', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'journal-t32', lines: [] });
    const $executeRaw = jest.fn().mockResolvedValue(1);
    const repo = new PrismaOrderJournalRepository({ orderJournal: { create }, $executeRaw } as any);

    await repo.createOrderWithLines({
      shopifyOrderId: null,
      orderNumber: 'B001-0008001',
      salesId: 'BSALE-98001',
      source: 'BSALE',
      channel: 'REDES',
      documentTypeId: 45,
      customerName: 'Cliente Redes',
      grossTotalPen: '120.00',
      paidAt: new Date('2026-12-05T10:00:00.000Z'),
      salesChannel: 'WhatsApp',
      sellerName: 'samir',
      lines: [],
    });

    expect($executeRaw).toHaveBeenCalledTimes(1);
    const sql = $executeRaw.mock.calls[0][0].join('?');
    expect(sql).toContain('sales_channel');
    expect(sql).toContain('seller_name');
    expect($executeRaw.mock.calls[0].slice(1)).toEqual(['WhatsApp', 'samir', 'journal-t32']);
  });

  it('createOrderWithLines persists BSale customerProvince via COALESCE SQL even when other extended fields are omitted', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'journal-bsale-prov', lines: [] });
    const $executeRaw = jest.fn().mockResolvedValue(1);
    const repo = new PrismaOrderJournalRepository({ orderJournal: { create }, $executeRaw } as any);

    await repo.createOrderWithLines({
      shopifyOrderId: null,
      orderNumber: 'TK05-2101',
      salesId: 'BSALE-95101',
      source: 'BSALE',
      channel: 'REDES',
      documentTypeId: 45,
      customerName: 'Cliente Provincia',
      grossTotalPen: '140.00',
      paidAt: new Date('2026-12-05T10:00:00.000Z'),
      customerProvince: 'Lima Provincias',
      lines: [],
    });

    expect($executeRaw).toHaveBeenCalledTimes(1);
    const sql = $executeRaw.mock.calls[0][0].join('?');
    expect(sql).toContain('customer_province = COALESCE(customer_province, NULLIF(');
    expect($executeRaw.mock.calls[0].slice(1)).toEqual([
      null,
      null,
      null,
      'Lima Provincias',
      null,
      null,
      null,
      'journal-bsale-prov',
    ]);
  });
});

describe('PrismaOrderJournalRepository — saveState y anulación BSale en el legado', () => {
  it('saveState persiste estado/errorCode en orders_journal', async () => {
    const update = jest.fn().mockResolvedValue({});
    const repo = new PrismaOrderJournalRepository({ orderJournal: { update } } as any);

    await repo.saveState('journal-1', OrderState.COMPLETED, { errorCode: null });

    expect(update).toHaveBeenCalledTimes(1);
  });

  it('transitionToBsaleVoided solo gana la carrera cuando count === 1', async () => {
    const wonRepo = new PrismaOrderJournalRepository(
      { orderJournal: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) } } as any,
    );

    const won = await wonRepo.transitionToBsaleVoided({
      orderId: 'journal-1',
      state: OrderState.RECONCILING,
    } as any);

    expect(won).toBe(true);

    const lostRepo = new PrismaOrderJournalRepository(
      { orderJournal: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) } } as any,
    );

    const lost = await lostRepo.transitionToBsaleVoided({
      orderId: 'journal-1',
      state: OrderState.RECONCILING,
    } as any);

    expect(lost).toBe(false);
  });
});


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

    // El legado sigue escribiendo sus columnas (dual documentado §4.2)…
    const legacySql = dbl.$executeRaw.mock.calls[0][0].join('?');
    expect(legacySql).toContain('delivery_choice_source');
    expect(legacySql).toContain('delivery_address2_raw');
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
