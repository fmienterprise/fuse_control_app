import { runOrdersBackfill } from './backfill-orders-shipments';
import { runOrdersParity } from './verify-orders-parity';

/**
 * Fase 2 (T4) — prueba de pérdida CERO: paridad campo por campo entre
 * `orders_journal` (legado) y `orders` + `order_shipments` (nuevo modelo).
 *
 * · Limpio (tras backfill apply) → 0 discrepancias.
 * · Discrepancia inyectada en un escalar → se detecta con el campo exacto.
 * · Discrepancia inyectada en una clave JSONB → solo esa clave se marca.
 * · Fila legada sin logística / con URL courier legada → excluida con motivo,
 *   jamás contada como discrepancia.
 * · Huérfanos (fila nueva sin legado) y faltantes (legado sin fila nueva) → error.
 */

const SHA = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

const legacyRow = (over: Record<string, any> = {}) => ({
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
  reviewContext: { origin: 'webhook' },
  paidAt: new Date('2026-11-20T10:05:00.000Z'),
  shopifyCreatedAt: new Date('2026-11-20T10:00:00.000Z'),
  createdAt: new Date('2026-11-20T10:01:00.000Z'),
  updatedAt: new Date('2026-11-21T09:00:00.000Z'),
  customerName: 'María Fernanda Ríos',
  customer_phone: '926599753',
  customerDniRuc: '72849102',
  customer_document_type: 'DNI',
  customer_document_number: '72849102',
  sales_channel: 'INSTAGRAM',
  seller_name: 'lounge.fly',
  customer_instagram: '@lounge.fly',
  fraud_hold: false,
  fraud_hold_reason: null,
  fraud_hold_by: null,
  fraud_hold_at: null,
  fraud_hold_released_by: null,
  fraud_hold_released_at: null,
  shipping_flow_state: 'DISPATCHED',
  delivery_mode: 'home_delivery',
  shipping_carrier: 'shalom',
  shipping_guide_number: '106612405',
  shipping_ose_id: '88213',
  shipping_emission_source: 'courier_api',
  shipping_emitted_at: new Date('2026-11-21T20:00:00.000Z'),
  shipping_dispatch_serial: 'DC01-5163',
  shipping_dispatch_retry: false,
  responsibleName: 'Fernando',
  responsibleAt: new Date('2026-11-22T00:53:07.734Z'),
  shipping_security_code: 'T9H7',
  shipping_shalom_clave: '5688',
  shipping_document_url: `shipping-docs/11111111-1111-4111-8111-111111111111/${SHA}.pdf`,
  customer_address: 'Av Andromeda Oeste 180',
  delivery_address2_raw: null,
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
  quote_bulto: 'caja_m',
  quote_zona: 'lima',
  quote_tariff_pen: 'S/ 12.00',
  delivery_courier: 'shalom',
  customer_carrier_hint: null,
  delivery_choice_source: null,
  delivery_choice_conflict: false,
  shipping_tracking_snapshot: { status: 'REGISTERED' },
  ...over,
});

/** POS doc 10 sin logística (excluido del shipment). */
const posLegacyRow = () =>
  legacyRow({
    id: '33333333-3333-4333-8333-333333333333',
    shopifyOrderId: null,
    orderNumber: 'TK09-1118',
    salesId: 'BSALE-65999',
    source: 'BSALE',
    channel: 'TIENDA',
    documentTypeId: 10,
    bsaleDocumentId: 65999,
    bsaleSerialNumber: 'TK09-1118',
    shippingServiceVariantId: null,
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
    sales_channel: null,
    seller_name: null,
    customer_instagram: null,
    customer_phone: null,
  });

/** Fila con URL courier legada (no es referencia shipping-docs). */
const urlLegacyRow = () =>
  legacyRow({
    id: '99999999-9999-4999-8999-999999999999',
    shopifyOrderId: null,
    orderNumber: '#1731',
    salesId: 'BSALE-65934',
    source: 'BSALE',
    channel: 'REDES',
    documentTypeId: 50,
    shipping_document_url: '/api/shipping/shipments/103149077',
    shipping_dispatch_serial: null,
    responsibleName: null,
    responsibleAt: null,
    shipping_tracking_snapshot: null,
    shipping_ose_id: null,
    shipping_emitted_at: null,
  });

const fixtureRows = () => [legacyRow(), posLegacyRow(), urlLegacyRow()];

function makeDb(legacyRows: any[]) {
  const state = {
    orders: new Map<string, any>(),
    shipments: new Map<string, any>(),
  };
  const db: any = {
    $queryRaw: jest.fn(async (strings: TemplateStringsArray, ...values: any[]) => {
      const sql = strings.join('?');
      if (sql.includes('FROM orders_journal') && sql.includes('WHERE id =')) {
        const row = legacyRows.find((r) => r.id === values[0]);
        return row ? [{ ...row }] : [];
      }
      if (sql.includes('FROM orders_journal')) return legacyRows.map((r) => ({ ...r }));
      return [];
    }),
    $executeRaw: jest.fn(async (strings: TemplateStringsArray, ...values: any[]) => {
      const [createdAt, updatedAt, id] = values;
      for (const row of state.orders.values()) {
        if (row.id === id) Object.assign(row, { createdAt, updatedAt });
      }
      for (const row of state.shipments.values()) {
        if (row.id === id) Object.assign(row, { createdAt, updatedAt });
      }
      return 1;
    }),
    order: {
      findUnique: jest.fn(async ({ where }: any) => state.orders.get(where.salesId) ?? null),
      upsert: jest.fn(async ({ where, create, update }: any) => {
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

/** Base limpia: backfill apply sobre los fixtures (la paridad nace en cero). */
async function seededState() {
  const rows = fixtureRows();
  const { db, state } = makeDb(rows);
  const backfill = await runOrdersBackfill({ db, apply: true });
  expect(backfill.summary.ordersErrors).toBe(0);
  return { rows, db, state };
}

describe('verify-orders-parity — prueba de pérdida cero (T4)', () => {
  it('fixture limpio tras backfill: 0 discrepancias y matriz por campo comparada', async () => {
    const { db } = await seededState();

    const outcome = await runOrdersParity({ db });

    expect(outcome.ok).toBe(true);
    expect(outcome.totals.legacyRows).toBe(3);
    expect(outcome.totals.orderRows).toBe(3);
    expect(outcome.totals.mismatches).toBe(0);
    expect(outcome.mismatches).toEqual([]);
    expect(outcome.rowIssues).toEqual([]);
    // Matriz: cada campo mapeado se compara en al menos una fila.
    const byField = new Map(outcome.fields.map((f) => [f.field, f]));
    expect(byField.get('orders.customer_doc_number')).toMatchObject({ compared: 3, mismatches: 0 });
    expect(byField.get('orders.customer_social_handle')).toMatchObject({ compared: 3 });
    expect(byField.get('order_shipments.guide_number')).toMatchObject({ compared: 2 });
    expect(byField.get('order_shipments.pickup_pin')).toMatchObject({ compared: 2 });
    // Sin shipments inventados: el POS doc 10 queda excluido con motivo.
    expect(outcome.excluded.some((e) => e.field === 'order_shipments.flow_state')).toBe(true);
    expect(
      outcome.excluded.find((e) => e.field === 'order_shipments.flow_state')?.reason,
    ).toContain('doc 10 mostrador POS');
  });

  it('discrepancia inyectada en un escalar: sale NO-cero y nombra el campo exacto', async () => {
    const { db, state } = await seededState();
    const order = state.orders.get('BSALE-65999');
    order.customerDocNumber = '00000000';

    const outcome = await runOrdersParity({ db });

    expect(outcome.ok).toBe(false);
    expect(outcome.totals.mismatches).toBe(1);
    expect(outcome.mismatches).toEqual([
      expect.objectContaining({
        orderNumber: 'TK09-1118',
        field: 'orders.customer_doc_number',
        legacy: '72849102',
        stored: '00000000',
      }),
    ]);
    expect(outcome.fields.find((f) => f.field === 'orders.customer_doc_number')?.mismatches).toBe(
      1,
    );
  });

  it('discrepancia inyectada en UNA clave JSONB: solo esa clave se marca', async () => {
    const { db, state } = await seededState();
    const order = state.orders.get('SHOPIFY-6190482190');
    const shipment = state.shipments.get(order.id);
    shipment.destination = { ...shipment.destination, district: 'Callao' };

    const outcome = await runOrdersParity({ db });

    expect(outcome.ok).toBe(false);
    expect(outcome.mismatches).toHaveLength(1);
    expect(outcome.mismatches[0].field).toBe('order_shipments.destination.district');
    expect(outcome.mismatches[0].legacy).toBe('Chiclayo');
    expect(outcome.mismatches[0].stored).toBe('Callao');
    // Las demás claves del mismo bloque siguen en paridad.
    expect(
      outcome.fields.find((f) => f.field === 'order_shipments.destination.address')?.mismatches,
    ).toBe(0);
  });

  it('fila legada SIN shipment y fila nueva SIN shipment: excluida, jamás discrepancia', async () => {
    const { db } = await seededState();

    const outcome = await runOrdersParity({ db });

    const posExcluded = outcome.excluded.filter((e) =>
      e.reason.includes('doc 10 mostrador POS'),
    );
    expect(posExcluded.length).toBeGreaterThan(0);
    expect(posExcluded.every((e) => e.rows >= 1)).toBe(true);
    expect(
      posExcluded.find((e) => e.field === 'order_shipments.flow_state')?.rows,
    ).toBe(1);
    expect(outcome.mismatches).toEqual([]);
  });

  it('documento courier legado (URL no-storage): exclusiones documentadas, no discrepancias', async () => {
    const { db } = await seededState();

    const outcome = await runOrdersParity({ db });

    const docExcluded = outcome.excluded.filter(
      (e) =>
        e.field.startsWith('order_shipments.document_') &&
        e.reason.includes('shipping_document_url'),
    );
    expect(docExcluded.length).toBe(2); // storage_key + sha256 de la fila #1731
    expect(docExcluded.every((e) => e.reason.includes('shipping_document_url'))).toBe(true);
    expect(
      outcome.fields.find((f) => f.field === 'order_shipments.document_storage_key')?.excluded,
    ).toBe(2);
    expect(outcome.totals.mismatches).toBe(0);
  });

  it('faltante: legado con logística pero sin fila shipment → discrepancia', async () => {
    const { db, state } = await seededState();
    const order = state.orders.get('SHOPIFY-6190482190');
    state.shipments.delete(order.id);

    const outcome = await runOrdersParity({ db });

    expect(outcome.ok).toBe(false);
    expect(outcome.rowIssues).toEqual([
      expect.objectContaining({ issue: 'missing-shipment', orderNumber: '#1750' }),
    ]);
  });

  it('huérfano: fila orders sin contraparte en el legado → discrepancia', async () => {
    const { db, state } = await seededState();
    state.orders.set('BSALE-99999', {
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      salesId: 'BSALE-99999',
      orderNumber: '#9999',
    });

    const outcome = await runOrdersParity({ db });

    expect(outcome.ok).toBe(false);
    expect(outcome.rowIssues).toEqual([
      expect.objectContaining({ issue: 'orphan-order', salesId: 'BSALE-99999' }),
    ]);
  });

  it('pedido legado sin fila orders → discrepancia missing-order', async () => {
    const { db, state } = await seededState();
    state.orders.delete('BSALE-65999');

    const outcome = await runOrdersParity({ db });

    expect(outcome.ok).toBe(false);
    expect(outcome.rowIssues).toEqual([
      expect.objectContaining({ issue: 'missing-order', salesId: 'BSALE-65999' }),
    ]);
  });
});
