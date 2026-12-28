import { runOrdersBackfill } from './backfill-orders-shipments';

/**
 * Fase 2 (T4) — backfill idempotente orders_journal → orders + order_shipments.
 *
 * Cubre el mapa completo §4.2 de la auditoría (68 → orders 25 + shipments 19),
 * los matices §2.1 (seller_name/customer_instagram → customer_social_handle)
 * y §2.2 (shipping_security_code/shipping_shalom_clave → courier_verification_code
 * + pickup_pin), la exclusión POS doc 10 sin datos de logística, el modo
 * dry-run SELECT-only y la re-corrida sin cambios.
 */

const SHA = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

/** Fila legada con las 68 columnas pobladas (mapa §4.2 completo). */
const fullRow = (over: Record<string, any> = {}) => ({
  // §4.2 grupo 1 — núcleo fiscal (19)
  id: '11111111-1111-4111-8111-111111111111',
  shopifyOrderId: '6190482190',
  orderNumber: '#1750',
  salesId: 'SHOPIFY-6190482190',
  source: 'SHOPIFY',
  channel: 'WEB',
  state: 'COMPLETED',
  documentTypeId: 50,
  shippingServiceVariantId: 453,
  bsaleDocumentId: 7771,
  bsaleSerialNumber: 'B001-007771',
  sellerId: 8,
  grossTotalPen: '173.44',
  errorCode: null,
  reviewContext: { origin: 'webhook', flag: 1 },
  paidAt: new Date('2026-11-20T10:05:00.000Z'),
  shopifyCreatedAt: new Date('2026-11-20T10:00:00.000Z'),
  createdAt: new Date('2026-11-20T10:01:00.000Z'),
  updatedAt: new Date('2026-11-21T09:00:00.000Z'),
  // contacto (2)
  customerName: 'María Fernanda Ríos',
  customer_phone: '926599753',
  // documento cliente (3 → 2)
  customerDniRuc: '72849102',
  customer_document_type: 'DNI',
  customer_document_number: '72849102',
  // redes/vendedor (3 → 2) — §2.1
  sales_channel: 'INSTAGRAM',
  seller_name: 'lounge.fly',
  customer_instagram: '@lounge.fly',
  // antifraude (6 → 2)
  fraud_hold: false,
  fraud_hold_reason: null,
  fraud_hold_by: null,
  fraud_hold_at: null,
  fraud_hold_released_by: null,
  fraud_hold_released_at: null,
  // logística relacional (11)
  shipping_flow_state: 'QUOTE_CONFIRMED',
  delivery_mode: 'home_delivery',
  shipping_carrier: null,
  shipping_guide_number: null,
  shipping_ose_id: null,
  shipping_emission_source: null,
  shipping_emitted_at: null,
  shipping_dispatch_serial: null,
  shipping_dispatch_retry: false,
  responsibleName: null,
  responsibleAt: null,
  // códigos courier (2) — §2.2
  shipping_security_code: null,
  shipping_shalom_clave: null,
  // documento (1)
  shipping_document_url: null,
  // destino (13 → 1)
  customer_address: null,
  delivery_address2_raw: null,
  customer_district: null,
  customer_province: null,
  delivery_region: null,
  delivery_zip: null,
  delivery_latitude: null,
  delivery_longitude: null,
  delivery_branch_id: null,
  delivery_branch_name: null,
  delivery_branch_address: null,
  delivery_branch_department: null,
  delivery_branch_found: null,
  // cotización (7 → 1)
  quote_bulto: null,
  quote_zona: null,
  quote_tariff_pen: null,
  delivery_courier: null,
  customer_carrier_hint: null,
  delivery_choice_source: null,
  delivery_choice_conflict: false,
  // tracking (1)
  shipping_tracking_snapshot: null,
  ...over,
});

/** §2.1 — handle social desde seller_name / customer_instagram. */
const socialRow = (over: Record<string, any>) =>
  fullRow({
    id: '22222222-2222-4222-8222-222222222222',
    salesId: 'BSALE-65930',
    orderNumber: 'TK05-2034',
    source: 'BSALE',
    channel: 'REDES',
    documentTypeId: 45,
    shopifyOrderId: null,
    ...over,
  });

/** POS doc 10 sin NINGUNA columna de logística → shipment excluido. */
const posRow = (over: Record<string, any> = {}) =>
  fullRow({
    id: '33333333-3333-4333-8333-333333333333',
    salesId: 'BSALE-65999',
    orderNumber: 'TK09-1118',
    source: 'BSALE',
    channel: 'TIENDA',
    documentTypeId: 10,
    shopifyOrderId: null,
    bsaleSerialNumber: 'TK09-1118',
    shippingServiceVariantId: null,
    // Ninguna columna de logística no nula (flujo, courier, guía, destino,
    // cotización, códigos, documento, responsable, tracking) y booleanos false.
    shipping_flow_state: null,
    delivery_mode: null,
    shipping_carrier: null,
    shipping_guide_number: null,
    shipping_ose_id: null,
    shipping_emission_source: null,
    shipping_emitted_at: null,
    shipping_dispatch_serial: null,
    shipping_dispatch_retry: false,
    responsibleName: null,
    responsibleAt: null,
    shipping_tracking_snapshot: null,
    shipping_security_code: null,
    shipping_shalom_clave: null,
    shipping_document_url: null,
    customer_address: null,
    delivery_address2_raw: null,
    customer_district: null,
    customer_province: null,
    delivery_region: null,
    delivery_zip: null,
    delivery_latitude: null,
    delivery_longitude: null,
    delivery_branch_id: null,
    delivery_branch_name: null,
    delivery_branch_address: null,
    delivery_branch_department: null,
    delivery_branch_found: null,
    quote_bulto: null,
    quote_zona: null,
    quote_tariff_pen: null,
    delivery_courier: null,
    customer_carrier_hint: null,
    delivery_choice_source: null,
    delivery_choice_conflict: false,
    ...over,
  });

const fixtures = (): any[] => [
  // 1 — fila completa con guía emitida (§4.2 total)
  fullRow({
    shipping_flow_state: 'DISPATCHED',
    delivery_mode: 'home_delivery',
    shipping_carrier: 'shalom',
    shipping_guide_number: '106612405',
    shipping_security_code: 'T9H7',
    shipping_shalom_clave: '5688',
    shipping_ose_id: '88213',
    shipping_emission_source: 'courier_api',
    shipping_emitted_at: new Date('2026-11-21T20:00:00.000Z'),
    shipping_document_url: `shipping-docs/11111111-1111-4111-8111-111111111111/${SHA}.pdf`,
    shipping_dispatch_serial: 'DC01-5163',
    shipping_dispatch_retry: false,
    responsibleName: 'Fernando',
    responsibleAt: new Date('2026-11-22T00:53:07.734Z'),
    shipping_tracking_snapshot: { status: 'REGISTERED' },
    quote_bulto: 'caja_m',
    quote_zona: 'lima',
    quote_tariff_pen: 'S/ 12.00',
    delivery_courier: 'shalom',
    customer_carrier_hint: 'olva',
    delivery_choice_source: 'note_attributes',
    delivery_choice_conflict: false,
    customer_address: 'Av Andromeda Oeste 180',
    delivery_address2_raw: 'SHALOM - AGENCIA 175 - PRO',
    customer_district: 'Chiclayo',
    customer_province: 'Lambayeque',
    delivery_region: 'LAMBAYEQUE',
    delivery_zip: '14001',
    delivery_latitude: -12.1695115,
    delivery_longitude: -77.0092996,
    delivery_branch_id: '175',
    delivery_branch_name: 'CHANCAY',
    delivery_branch_address: 'PROL SAN MARTIN 403',
    delivery_branch_department: 'LIMA',
    delivery_branch_found: true,
    fraud_hold: true,
    fraud_hold_reason: 'CONTRACARGO',
    fraud_hold_by: 'Samir',
    fraud_hold_at: new Date('2026-11-20T12:00:00.000Z'),
    fraud_hold_released_by: null,
    fraud_hold_released_at: null,
  }),
  // 2 — §2.1 Instagram (seller_name sin @ + instagram con @)
  socialRow({
    sales_channel: 'INSTAGRAM',
    seller_name: 'fatima___1605',
    customer_instagram: '@fatima___1605',
  }),
  // 3 — §2.1 WhatsApp (solo seller_name numérico)
  socialRow({
    id: '44444444-4444-4444-8444-444444444444',
    salesId: 'BSALE-65931',
    orderNumber: 'TK09-1120',
    sales_channel: 'WHATSAPP',
    seller_name: '926599753',
    customer_instagram: null,
  }),
  // 4 — §2.1 Shopify Web (solo customer_instagram)
  socialRow({
    id: '55555555-5555-4555-8555-555555555555',
    salesId: 'SHOPIFY-6190482191',
    orderNumber: '#1792',
    source: 'SHOPIFY',
    channel: 'WEB',
    shopifyOrderId: '6190482191',
    sales_channel: null,
    seller_name: null,
    customer_instagram: '@jeffer._.23',
  }),
  // 5 — §2.2 Shalom: código ticket + clave recojo (ambos obligatorios)
  socialRow({
    id: '66666666-6666-4666-8666-666666666666',
    salesId: 'BSALE-65932',
    orderNumber: '#1802',
    documentTypeId: 50,
    shipping_carrier: 'shalom',
    shipping_security_code: '39P3',
    shipping_shalom_clave: '4566',
    delivery_mode: 'courier_branch',
    delivery_branch_id: '161',
    delivery_branch_name: 'CHANCAY',
    delivery_branch_found: true,
    quote_bulto: 'caja_xs',
    quote_zona: 'lima',
    quote_tariff_pen: 'S/ 12.00',
  }),
  // 6 — §2.2 Olva: solo la clave numérica en shipping_security_code
  socialRow({
    id: '77777777-7777-4777-8777-777777777777',
    salesId: 'BSALE-65933',
    orderNumber: '#1772',
    documentTypeId: 50,
    shipping_carrier: 'olva',
    shipping_security_code: '2212',
    shipping_shalom_clave: null,
    delivery_mode: 'courier_branch',
  }),
  // 7 — POS doc 10 sin logística → excluido con motivo
  posRow(),
  // 8 — POS doc 10 CON dirección (auditoría §1.1: 1 fila) → sí tiene shipment
  posRow({
    id: '88888888-8888-4888-8888-888888888888',
    salesId: 'BSALE-66000',
    orderNumber: 'TK09-1119',
    customer_address: 'Av. Garcilaso de la Vega 123',
    customer_district: 'Lima',
    customer_province: 'Lima',
  }),
  // 9 — URL courier legada (no referencia storage) → documento excluido
  socialRow({
    id: '99999999-9999-4999-8999-999999999999',
    salesId: 'BSALE-65934',
    orderNumber: '#1731',
    documentTypeId: 50,
    shipping_carrier: 'shalom',
    shipping_guide_number: '103149077',
    shipping_document_url: '/api/shipping/shipments/103149077',
  }),
  // 10 — solo bandera antifraude-logística TRUE (boolean default false no crea fila)
  socialRow({
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    salesId: 'BSALE-65935',
    orderNumber: '#1732',
    documentTypeId: 50,
    delivery_choice_conflict: true,
    shipping_dispatch_retry: false,
  }),
  // 11 — solo shipping_dispatch_retry TRUE
  socialRow({
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    salesId: 'BSALE-65936',
    orderNumber: '#1733',
    documentTypeId: 50,
    shipping_dispatch_retry: true,
  }),
];

/** Doble Prisma en memoria: SELECT de legado + delegados orders/order_shipments. */
function makeDb(legacyRows: any[]) {
  const state = {
    orders: new Map<string, any>(),
    shipments: new Map<string, any>(),
    writes: [] as string[],
    querySql: [] as string[],
    failSalesIds: new Set<string>(),
  };
  const db: any = {
    $queryRaw: jest.fn(async (strings: TemplateStringsArray, ...values: any[]) => {
      const sql = strings.join('?');
      state.querySql.push(sql);
      if (sql.includes('FROM orders_journal') && sql.includes('WHERE id =')) {
        const row = legacyRows.find((r) => r.id === values[0]);
        return row ? [{ ...row }] : [];
      }
      if (sql.includes('FROM orders_journal')) return legacyRows.map((r) => ({ ...r }));
      return [];
    }),
    $executeRaw: jest.fn(async (strings: TemplateStringsArray, ...values: any[]) => {
      const sql = strings.join('?');
      state.writes.push(sql);
      // UPDATE de timestamps (orders / order_shipments) — jamás toca el legado.
      const [createdAt, updatedAt, id] = values;
      if (sql.includes('UPDATE orders SET')) {
        for (const row of state.orders.values()) {
          if (row.id === id) Object.assign(row, { createdAt, updatedAt });
        }
      }
      if (sql.includes('UPDATE order_shipments SET')) {
        for (const row of state.shipments.values()) {
          if (row.id === id) Object.assign(row, { createdAt, updatedAt });
        }
      }
      return 1;
    }),
    order: {
      findUnique: jest.fn(async ({ where }: any) => state.orders.get(where.salesId) ?? null),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        state.writes.push(`order.upsert:${where.salesId}`);
        if (state.failSalesIds.has(where.salesId)) throw new Error('boom-upsert');
        const existing = state.orders.get(where.salesId);
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const row = { ...create };
        state.orders.set(where.salesId, row);
        return row;
      }),
      findMany: jest.fn(async () => Array.from(state.orders.values())),
    },
    orderShipment: {
      findUnique: jest.fn(async ({ where }: any) => state.shipments.get(where.orderId) ?? null),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        state.writes.push(`shipment.upsert:${where.orderId}`);
        const existing = state.shipments.get(where.orderId);
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const row = { ...create };
        state.shipments.set(where.orderId, row);
        return row;
      }),
      delete: jest.fn(async ({ where }: any) => {
        state.writes.push(`shipment.delete:${where.orderId}`);
        const row = state.shipments.get(where.orderId) ?? null;
        state.shipments.delete(where.orderId);
        return row;
      }),
      findMany: jest.fn(async () => Array.from(state.shipments.values())),
    },
    $transaction: jest.fn(async (fn: (tx: any) => Promise<any>) => fn(db)),
  };
  return { db, state };
}

const shipmentOf = (state: any, orderSalesId: string) => {
  const order = state.orders.get(orderSalesId);
  return order ? (state.shipments.get(order.id) ?? null) : null;
};

describe('backfill-orders-shipments — Fase 2 backfill idempotente (T4)', () => {
  it('dry-run (default): plan completo por fila y TOTALES sin escribir nada (SELECT-only)', async () => {
    const rows = fixtures();
    const { db, state } = makeDb(rows);

    const outcome = await runOrdersBackfill({ db });

    expect(outcome.summary.mode).toBe('dry-run');
    expect(outcome.summary.legacyRows).toBe(rows.length);
    expect(outcome.summary.writes).toBe(0);
    expect(outcome.rows).toHaveLength(rows.length);
    // Cada fila del plan: pedido + logística con motivo cuando aplica.
    expect(outcome.rows[0]).toMatchObject({
      orderNumber: '#1750',
      salesId: 'SHOPIFY-6190482190',
      order: 'would-create',
      shipment: 'would-create',
    });
    const pos = outcome.rows.find((r) => r.orderNumber === 'TK09-1118');
    expect(pos).toMatchObject({ order: 'would-create', shipment: 'excluded' });
    expect(pos?.shipmentReason).toContain('doc 10 mostrador POS');
    // Sin escrituras: ni upserts, ni DELETE, ni UPDATE.
    expect(state.orders.size).toBe(0);
    expect(state.shipments.size).toBe(0);
    expect(state.writes).toHaveLength(0);
    expect(db.$executeRaw).not.toHaveBeenCalled();
    expect(db.order.upsert).not.toHaveBeenCalled();
    expect(db.orderShipment.upsert).not.toHaveBeenCalled();
    // Únicas sentencias: SELECT sobre orders_journal.
    expect(state.querySql.every((sql) => sql.includes('FROM orders_journal'))).toBe(true);
  });

  it('apply: crea orders para TODA fila legada y shipments SOLO donde hay logística', async () => {
    const rows = fixtures();
    const { db, state } = makeDb(rows);

    const outcome = await runOrdersBackfill({ db, apply: true });

    expect(outcome.summary.mode).toBe('apply');
    expect(outcome.summary.legacyRows).toBe(rows.length);
    expect(outcome.summary.ordersCreated).toBe(rows.length);
    expect(outcome.summary.ordersErrors).toBe(0);
    expect(state.orders.size).toBe(rows.length);

    // Shipments: filas 1..6 y 8..11 tienen logística; solo la 7 (POS doc 10) no.
    expect(outcome.summary.shipmentsCreated).toBe(10);
    expect(outcome.summary.shipmentsExcluded).toBe(1);
    expect(outcome.summary.excludedReasons['sin datos de logística (doc 10 mostrador POS)']).toBe(1);
    expect(state.shipments.size).toBe(10);
    expect(shipmentOf(state, 'BSALE-65999')).toBeNull();
    // POS doc 10 CON dirección (§1.1) sí recibe shipment: nada se pierde.
    expect(shipmentOf(state, 'BSALE-66000')).not.toBeNull();
  });

  it('apply es idempotente: la re-corrida reporta 0 cambios y no escribe', async () => {
    const rows = fixtures();
    const { db, state } = makeDb(rows);
    await runOrdersBackfill({ db, apply: true });
    const writesAfterFirst = state.writes.length;
    expect(writesAfterFirst).toBeGreaterThan(0);

    const second = await runOrdersBackfill({ db, apply: true });

    expect(second.summary.ordersCreated).toBe(0);
    expect(second.summary.ordersUpdated).toBe(0);
    expect(second.summary.shipmentsCreated).toBe(0);
    expect(second.summary.shipmentsUpdated).toBe(0);
    expect(second.summary.ordersSkipped).toBe(rows.length);
    expect(state.writes).toHaveLength(writesAfterFirst);
    expect(db.order.upsert).toHaveBeenCalledTimes(rows.length); // solo la 1ª corrida
    expect(db.$executeRaw).toHaveBeenCalledTimes(rows.length + 10); // fixup por tabla creada
  });

  it('detecta cambios del legado: solo la fila tocada se actualiza en la re-corrida', async () => {
    const rows = fixtures();
    const { db, state } = makeDb(rows);
    await runOrdersBackfill({ db, apply: true });
    const before = state.writes.length;

    rows[0].shipping_guide_number = '106612406';
    const third = await runOrdersBackfill({ db, apply: true });

    expect(third.summary.shipmentsUpdated).toBe(1);
    expect(third.summary.ordersUpdated).toBe(0);
    expect(state.writes.length).toBe(before + 2); // upsert shipment + fixup timestamps
    expect(shipmentOf(state, 'SHOPIFY-6190482190').guideNumber).toBe('106612406');
  });

  it('un error por fila no detiene el lote: se reporta y el resto se procesa', async () => {
    const rows = fixtures();
    const { db, state } = makeDb(rows);
    state.failSalesIds.add('SHOPIFY-6190482190');

    const outcome = await runOrdersBackfill({ db, apply: true });

    expect(outcome.summary.ordersErrors).toBe(1);
    const failed = outcome.rows.find((r) => r.salesId === 'SHOPIFY-6190482190');
    expect(failed?.order).toBe('error');
    expect(failed?.error).toContain('boom-upsert');
    // El resto de las filas quedó creada.
    expect(state.orders.size).toBe(rows.length - 1);
    expect(outcome.summary.ordersCreated).toBe(rows.length - 1);
  });

  it('nunca escribe sobre orders_journal (legado intocable): solo UPDATE de las tablas nuevas', async () => {
    const { db, state } = makeDb(fixtures());
    await runOrdersBackfill({ db, apply: true });

    const legacyWrites = state.writes.filter(
      (sql) => typeof sql === 'string' && sql.includes('orders_journal'),
    );
    expect(legacyWrites).toEqual([]);
    const fixups = state.writes.filter(
      (sql) => typeof sql === 'string' && sql.startsWith('UPDATE '),
    );
    expect(fixups.length).toBeGreaterThan(0);
    expect(
      fixups.every(
        (sql) => sql.startsWith('UPDATE orders ') || sql.startsWith('UPDATE order_shipments '),
      ),
    ).toBe(true);
  });
});

describe('backfill-orders-shipments — mapa de consolidación §4.2 (orders)', () => {
  it('consolida documento (3→2), social (3→2 §2.1), fraude (6→2) y núcleo fiscal', async () => {
    const rows = fixtures();
    const { db, state } = makeDb(rows);
    await runOrdersBackfill({ db, apply: true });

    const order = state.orders.get('SHOPIFY-6190482190');
    expect(order).toMatchObject({
      id: expect.any(String),
      salesId: 'SHOPIFY-6190482190',
      shopifyOrderId: '6190482190',
      orderNumber: '#1750',
      source: 'SHOPIFY',
      channel: 'WEB',
      documentTypeId: 50,
      bsaleDocumentId: 7771,
      bsaleSerialNumber: 'B001-007771',
      sellerId: 8,
      state: 'COMPLETED',
      grossTotalPen: '173.44',
      shippingServiceVariantId: 453,
      customerName: 'María Fernanda Ríos',
      customerPhone: '926599753',
      customerDocType: 'DNI',
      customerDocNumber: '72849102',
      salesChannel: 'INSTAGRAM',
      customerSocialHandle: '@lounge.fly',
      isFraudHeld: true,
      errorCode: null,
      paidAt: new Date('2026-11-20T10:05:00.000Z'),
      sourceCreatedAt: new Date('2026-11-20T10:00:00.000Z'),
      createdAt: new Date('2026-11-20T10:01:00.000Z'),
      updatedAt: new Date('2026-11-21T09:00:00.000Z'),
    });
    expect(order.reviewContext).toEqual({ origin: 'webhook', flag: 1 });
    expect(order.fraudHoldMeta).toEqual({
      reason: 'CONTRACARGO',
      heldBy: 'Samir',
      heldAt: new Date('2026-11-20T12:00:00.000Z'),
      releasedBy: null,
      releasedAt: null,
    });
  });

  it('fraude 6→2: is_fraud_held + fraud_hold_meta con las 5 columnas restantes', async () => {
    const { db, state } = makeDb([
      fullRow({
        fraud_hold: true,
        fraud_hold_reason: 'CONTRACARGO',
        fraud_hold_by: 'Samir',
        fraud_hold_at: new Date('2026-11-20T12:00:00.000Z'),
        fraud_hold_released_by: 'Farid',
        fraud_hold_released_at: new Date('2026-11-21T08:00:00.000Z'),
      }),
    ]);
    await runOrdersBackfill({ db, apply: true });

    const order = state.orders.get('SHOPIFY-6190482190');
    expect(order.isFraudHeld).toBe(true);
    expect(order.fraudHoldMeta).toEqual({
      reason: 'CONTRACARGO',
      heldBy: 'Samir',
      heldAt: new Date('2026-11-20T12:00:00.000Z'),
      releasedBy: 'Farid',
      releasedAt: new Date('2026-11-21T08:00:00.000Z'),
    });
  });

  it('§2.1: customer_social_handle consolida Instagram (con @) y WhatsApp (teléfono)', async () => {
    const { db, state } = makeDb(fixtures());
    await runOrdersBackfill({ db, apply: true });

    expect(state.orders.get('BSALE-65930').customerSocialHandle).toBe('@fatima___1605');
    expect(state.orders.get('BSALE-65930').salesChannel).toBe('INSTAGRAM');
    expect(state.orders.get('BSALE-65931').customerSocialHandle).toBe('926599753');
    expect(state.orders.get('BSALE-65931').salesChannel).toBe('WHATSAPP');
    expect(state.orders.get('SHOPIFY-6190482191').customerSocialHandle).toBe('@jeffer._.23');
    expect(state.orders.get('SHOPIFY-6190482191').salesChannel).toBeNull();
    // seller_id (vendedor real de BSale) NUNCA se mezcla con el handle del cliente.
    expect(state.orders.get('BSALE-65930').sellerId).toBe(8);
  });

  it('customer_doc_number cae a customerDniRuc cuando falta customer_document_number (3→2 sin pérdida)', async () => {
    const { db, state } = makeDb([
      fullRow({
        salesId: 'BSALE-65940',
        customer_document_number: null,
        customer_document_type: null,
        customerDniRuc: '41234567',
      }),
    ]);
    await runOrdersBackfill({ db, apply: true });

    const order = state.orders.get('BSALE-65940');
    expect(order.customerDocNumber).toBe('41234567');
    expect(order.customerDocType).toBeNull();
  });
});

describe('backfill-orders-shipments — order_shipments §2.2/§4.1', () => {
  it('§2.2 Shalom: security_code → courier_verification_code y shalom_clave → pickup_pin', async () => {
    const { db, state } = makeDb(fixtures());
    await runOrdersBackfill({ db, apply: true });

    const order = state.orders.get('BSALE-65932'); // #1802 shalom
    const shipment = state.shipments.get(order.id);
    expect(shipment.courierVerificationCode).toBe('39P3');
    expect(shipment.pickupPin).toBe('4566');
    expect(shipment.carrier).toBe('shalom');
    // La fila completa (T9H7 + 5688) también conserva ambos códigos.
    const full = state.shipments.get(state.orders.get('SHOPIFY-6190482190').id);
    expect(full.courierVerificationCode).toBe('T9H7');
    expect(full.pickupPin).toBe('5688');
  });

  it('§2.2 Olva: la clave numérica de 4 dígitos vive en pickup_pin y courier_verification_code queda null', async () => {
    const { db, state } = makeDb(fixtures());
    await runOrdersBackfill({ db, apply: true });

    const shipment = state.shipments.get(state.orders.get('BSALE-65933').id); // #1772 olva
    expect(shipment.pickupPin).toBe('2212');
    expect(shipment.courierVerificationCode).toBeNull();
    expect(shipment.carrier).toBe('olva');
  });

  it('§4.1 destination colapsa las 13 columnas (coords + branch tipados)', async () => {
    const { db, state } = makeDb(fixtures());
    await runOrdersBackfill({ db, apply: true });

    const shipment = state.shipments.get(state.orders.get('SHOPIFY-6190482190').id);
    expect(shipment.destination).toEqual({
      address: 'Av Andromeda Oeste 180',
      address2Raw: 'SHALOM - AGENCIA 175 - PRO',
      district: 'Chiclayo',
      province: 'Lambayeque',
      region: 'LAMBAYEQUE',
      zip: '14001',
      coords: { lat: -12.1695115, lng: -77.0092996 },
      branch: {
        id: '175',
        name: 'CHANCAY',
        address: 'PROL SAN MARTIN 403',
        department: 'LIMA',
        found: true,
      },
    });
    // Filas sin dirección → destination null (no un objeto de nulls).
    const olva = state.shipments.get(state.orders.get('BSALE-65933').id);
    expect(olva.destination).toBeNull();
  });

  it('§4.1 quote colapsa las 7 columnas (incluye delivery_courier del mapa §4.2)', async () => {
    const { db, state } = makeDb(fixtures());
    await runOrdersBackfill({ db, apply: true });

    const shipment = state.shipments.get(state.orders.get('SHOPIFY-6190482190').id);
    expect(shipment.quote).toEqual({
      bulto: 'caja_m',
      zona: 'lima',
      tariffPen: 'S/ 12.00',
      courier: 'shalom',
      carrierHint: 'olva',
      choiceSource: 'note_attributes',
      choiceConflict: false,
    });
    // Solo bandera TRUE → quote existe para no perder el flag.
    const conflict = state.shipments.get(state.orders.get('BSALE-65935').id);
    expect(conflict.quote).toEqual({
      bulto: null,
      zona: null,
      tariffPen: null,
      courier: null,
      carrierHint: null,
      choiceSource: null,
      choiceConflict: true,
    });
    expect(conflict.destination).toBeNull();
  });

  it('documento: referencia shipping-docs → document_storage_key + sha256 derivado; URL legada → null (exclusión)', async () => {
    const { db, state } = makeDb(fixtures());
    await runOrdersBackfill({ db, apply: true });

    const withRef = state.shipments.get(state.orders.get('SHOPIFY-6190482190').id);
    expect(withRef.documentStorageKey).toBe(
      `shipping-docs/11111111-1111-4111-8111-111111111111/${SHA}.pdf`,
    );
    expect(withRef.documentSha256).toBe(SHA);

    const withUrl = state.shipments.get(state.orders.get('BSALE-65934').id);
    expect(withUrl.documentStorageKey).toBeNull();
    expect(withUrl.documentSha256).toBeNull();
    expect(withUrl.guideNumber).toBe('103149077'); // el resto del shipment sí se conserva
  });

  it('relacional completo: flow_state, guía, emitted_at, dispatch, prepared_by/at y tracking_snapshot', async () => {
    const { db, state } = makeDb(fixtures());
    await runOrdersBackfill({ db, apply: true });

    const shipment = state.shipments.get(state.orders.get('SHOPIFY-6190482190').id);
    expect(shipment).toMatchObject({
      flowState: 'DISPATCHED',
      deliveryMode: 'home_delivery',
      carrier: 'shalom',
      guideNumber: '106612405',
      courierOseId: '88213',
      emissionSource: 'courier_api',
      emittedAt: new Date('2026-11-21T20:00:00.000Z'),
      dispatchSerial: 'DC01-5163',
      dispatchRetry: false,
      preparedBy: 'Fernando',
      preparedAt: new Date('2026-11-22T00:53:07.734Z'),
      trackingSnapshot: { status: 'REGISTERED' },
      createdAt: new Date('2026-11-20T10:01:00.000Z'),
      updatedAt: new Date('2026-11-21T09:00:00.000Z'),
    });
    // Booleanos NOT NULL DEFAULT FALSE no crean shipment por sí solos…
    const onlyRetry = state.shipments.get(state.orders.get('BSALE-65936').id);
    expect(onlyRetry).not.toBeNull(); // …pero TRUE sí (aquí shipping_dispatch_retry=true)
    expect(onlyRetry.dispatchRetry).toBe(true);
    const pos = state.orders.get('BSALE-65999');
    expect(state.shipments.get(pos.id)).toBeUndefined(); // POS doc 10 sin logística
  });
});
