import {
  DualWriteOrdersService,
  mapLegacyRowToShipment,
  shipmentExclusionReason,
} from './dual-write-orders.service';
import { IngestPaidOrderUseCase } from './use-cases/ingest-paid-order.use-case';
import { createIngestHarness, samplePaidOrder } from './use-cases/ingest-paid-order.harness';
import { IngestBsaleDocumentUseCase } from './use-cases/ingest-bsale-document.use-case';
import {
  buildRawBsaleDoc,
  createIngestBsaleHarness,
} from './use-cases/ingest-bsale-document.harness';

/**
 * Fase 2 (T4) — dual-write orders_journal → orders + order_shipments.
 *
 * El servicio es el ÚNICO espejo: relee la fila legada, aplica el mismo mapa
 * §4.2 que el backfill y escribe solo sobre las tablas nuevas (el legado jamás
 * se modifica). Idempotente por sales_id, aislante de fallos (nunca rompe el
 * flujo que lo invoca) y respetuoso con el tx del flujo cuando existe.
 */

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
  reviewContext: null,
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
  shipping_flow_state: 'QUOTE_CONFIRMED',
  delivery_mode: 'home_delivery',
  shipping_carrier: 'olva',
  shipping_guide_number: null,
  shipping_ose_id: null,
  shipping_emission_source: null,
  shipping_emitted_at: null,
  shipping_dispatch_serial: null,
  shipping_dispatch_retry: false,
  responsibleName: null,
  responsibleAt: null,
  shipping_security_code: null,
  shipping_shalom_clave: null,
  shipping_document_url: null,
  customer_address: 'Av Andromeda Oeste 180',
  delivery_address2_raw: null,
  customer_district: 'Chiclayo',
  customer_province: 'Lambayeque',
  delivery_region: null,
  delivery_zip: null,
  delivery_latitude: null,
  delivery_longitude: null,
  delivery_branch_id: null,
  delivery_branch_name: null,
  delivery_branch_address: null,
  delivery_branch_department: null,
  delivery_branch_found: null,
  quote_bulto: 'caja_xs',
  quote_zona: 'lima',
  quote_tariff_pen: 'S/ 13.00',
  delivery_courier: 'olva',
  customer_carrier_hint: null,
  delivery_choice_source: null,
  delivery_choice_conflict: false,
  shipping_tracking_snapshot: null,
  ...over,
});

/** POS doc 10 sin logística (no debe existir fila shipment). */
const posLegacyRow = () =>
  legacyRow({
    id: '33333333-3333-4333-8333-333333333333',
    shopifyOrderId: null,
    orderNumber: 'TK09-1118',
    salesId: 'BSALE-65999',
    source: 'BSALE',
    channel: 'TIENDA',
    documentTypeId: 10,
    shipping_flow_state: null,
    delivery_mode: null,
    shipping_carrier: null,
    quote_bulto: null,
    quote_zona: null,
    quote_tariff_pen: null,
    delivery_courier: null,
    customer_address: null,
    customer_district: null,
    customer_province: null,
  });

function makeDb(legacyRows: any[]) {
  const state = {
    orders: new Map<string, any>(),
    shipments: new Map<string, any>(),
    writes: [] as string[],
    failSalesIds: new Set<string>(),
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
      const sql = strings.join('?');
      state.writes.push(sql);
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
    },
    $transaction: jest.fn(async (fn: (tx: any) => Promise<any>) => fn(db)),
  };
  return { db, state };
}

describe('DualWriteOrdersService — espejo orders/order_shipments (Fase 2)', () => {
  it('crea ambas filas desde el legado con el mismo mapa §4.2 y SIN tocar orders_journal', async () => {
    const rows = [legacyRow()];
    const { db, state } = makeDb(rows);
    const service = new DualWriteOrdersService(db);

    const result = await service.syncOrder('11111111-1111-4111-8111-111111111111');

    expect(result).toEqual({ ok: true, orderAction: 'created', shipmentAction: 'created' });
    expect(state.orders.size).toBe(1);
    expect(state.shipments.size).toBe(1);
    const order = state.orders.get('SHOPIFY-6190482190');
    expect(order).toMatchObject({
      orderNumber: '#1750',
      customerDocNumber: '72849102',
      customerSocialHandle: '@lounge.fly',
      salesChannel: 'INSTAGRAM',
      isFraudHeld: false,
    });
    const shipment = state.shipments.get(order.id);
    expect(shipment).toMatchObject({
      flowState: 'QUOTE_CONFIRMED',
      carrier: 'olva',
      quote: { bulto: 'caja_xs', zona: 'lima', tariffPen: 'S/ 13.00' },
      destination: expect.objectContaining({ district: 'Chiclayo' }),
      createdAt: new Date('2026-11-20T10:01:00.000Z'),
      updatedAt: new Date('2026-11-21T09:00:00.000Z'),
    });
    // El legado jamás se escribe: cada UPDATE/upsert apunta a las tablas nuevas.
    expect(state.writes.filter((w) => w.includes('orders_journal'))).toEqual([]);
    expect(
      state.writes.every(
        (w) =>
          w.startsWith('UPDATE orders ') ||
          w.startsWith('UPDATE order_shipments ') ||
          w.startsWith('order.upsert:') ||
          w.startsWith('shipment.upsert:'),
      ),
    ).toBe(true);
  });

  it('idempotente: la segunda sync reporta unchanged y no escribe nada', async () => {
    const { db, state } = makeDb([legacyRow()]);
    const service = new DualWriteOrdersService(db);

    await service.syncOrder('11111111-1111-4111-8111-111111111111');
    const writesAfterFirst = state.writes.length;
    const second = await service.syncOrder('11111111-1111-4111-8111-111111111111');

    expect(second).toEqual({ ok: true, orderAction: 'unchanged', shipmentAction: 'unchanged' });
    expect(state.writes).toHaveLength(writesAfterFirst);
    expect(db.order.upsert).toHaveBeenCalledTimes(1);
  });

  it('sincroniza cambios del legado (lo que escribe un flow-action)', async () => {
    const rows = [legacyRow()];
    const { db, state } = makeDb(rows);
    const service = new DualWriteOrdersService(db);
    await service.syncOrder('11111111-1111-4111-8111-111111111111');

    rows[0].shipping_flow_state = 'PREPARED';
    rows[0].shipping_guide_number = '106612405';
    rows[0].responsibleName = 'Fernando';
    rows[0].updatedAt = new Date('2026-11-23T10:00:00.000Z');
    const result = await service.syncOrder('11111111-1111-4111-8111-111111111111');

    expect(result).toEqual({ ok: true, orderAction: 'updated', shipmentAction: 'updated' });
    const order = state.orders.get('SHOPIFY-6190482190');
    const shipment = state.shipments.get(order.id);
    expect(shipment.flowState).toBe('PREPARED');
    expect(shipment.guideNumber).toBe('106612405');
    expect(shipment.preparedBy).toBe('Fernando');
    expect(shipment.updatedAt).toEqual(new Date('2026-11-23T10:00:00.000Z'));
    expect(order.updatedAt).toEqual(new Date('2026-11-23T10:00:00.000Z'));
  });

  it('espejo exacto tras revert/switch: legado sin logística → shipment eliminado (nada obsoleto)', async () => {
    const rows = [legacyRow()];
    const { db, state } = makeDb(rows);
    const service = new DualWriteOrdersService(db);
    await service.syncOrder('11111111-1111-4111-8111-111111111111');
    expect(state.shipments.size).toBe(1);

    // revert-flow / switch-to-pickup limpian las columnas de logística.
    Object.assign(rows[0], {
      shipping_flow_state: null,
      delivery_mode: null,
      shipping_carrier: null,
      quote_bulto: null,
      quote_zona: null,
      quote_tariff_pen: null,
      delivery_courier: null,
      customer_address: null,
      customer_district: null,
      customer_province: null,
    });
    const result = await service.syncOrder('11111111-1111-4111-8111-111111111111');

    expect(result).toEqual({ ok: true, orderAction: 'unchanged', shipmentAction: 'cleared' });
    expect(state.shipments.size).toBe(0);
    expect(state.orders.has('SHOPIFY-6190482190')).toBe(true);
    const orderId = state.orders.get('SHOPIFY-6190482190').id;
    expect(state.writes).toContain(`shipment.delete:${orderId}`);
  });

  it('POS doc 10 sin logística: orders creado, shipment excluido con motivo', async () => {
    const { db, state } = makeDb([posLegacyRow()]);
    const service = new DualWriteOrdersService(db);

    const result = await service.syncOrder('33333333-3333-4333-8333-333333333333');

    expect(result).toEqual({ ok: true, orderAction: 'created', shipmentAction: 'excluded' });
    expect(state.orders.size).toBe(1);
    expect(state.shipments.size).toBe(0);
    expect(shipmentExclusionReason(posLegacyRow())).toContain('doc 10 mostrador POS');
    expect(mapLegacyRowToShipment(posLegacyRow())).toBeNull();
    expect(mapLegacyRowToShipment(legacyRow())).not.toBeNull();
  });

  it('legado inexistente → not-found sin lanzar (fire-and-report)', async () => {
    const { db } = makeDb([]);
    const service = new DualWriteOrdersService(db);

    const result = await service.syncOrder('99999999-9999-4999-8999-999999999999');

    expect(result).toEqual({ ok: true, orderAction: 'not-found', shipmentAction: 'not-found' });
    expect(db.order.upsert).not.toHaveBeenCalled();
  });

  it('fallo de escritura → ok:false reportado y JAMÁS propaga (el flujo existente no se rompe)', async () => {
    const { db, state } = makeDb([legacyRow()]);
    state.failSalesIds.add('SHOPIFY-6190482190');
    const service = new DualWriteOrdersService(db);

    const result = await service.syncOrder('11111111-1111-4111-8111-111111111111');

    expect(result.ok).toBe(false);
    expect(result.orderAction).toBe('error');
    expect(result.error).toContain('boom-upsert');
    expect(state.orders.size).toBe(0);
  });

  it('usa el cliente de transacción provisto por el flujo (mismo tx que la escritura legada)', async () => {
    const rows = [legacyRow()];
    const { db } = makeDb(rows);
    const tx = makeDb(rows).db;
    const service = new DualWriteOrdersService(db);

    const result = await service.syncOrder('11111111-1111-4111-8111-111111111111', tx);

    expect(result.ok).toBe(true);
    expect(tx.order.upsert).toHaveBeenCalledTimes(1);
    expect(db.order.upsert).not.toHaveBeenCalled();
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });
});

describe('dual-write — cableado en los casos de uso que crean/actualizan pedidos', () => {
  it('ingest-paid-order: sincroniza tras crear la fila del journal', async () => {
    const { useCase, mockRepo, mockObservations } = createIngestHarness();
    const dualWrite = { syncOrder: jest.fn().mockResolvedValue({ ok: true }) };
    const uc = new IngestPaidOrderUseCase(
      mockRepo,
      mockObservations as any,
      dualWrite as any,
    );
    mockRepo.createOrderWithLines.mockResolvedValue({ id: 'journal-1' });

    const result = await uc.execute(samplePaidOrder);

    expect(result.success).toBe(true);
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith('journal-1');
  });

  it('ingest-paid-order: sincroniza también cuando re-clasifica la modalidad de una fila existente', async () => {
    const { useCase, mockRepo, mockObservations } = createIngestHarness();
    const dualWrite = { syncOrder: jest.fn().mockResolvedValue({ ok: true }) };
    const uc = new IngestPaidOrderUseCase(
      mockRepo,
      mockObservations as any,
      dualWrite as any,
    );
    mockRepo.findByShopifyOrderId.mockResolvedValue({
      id: 'journal-existing',
      orderNumber: '#1842',
      documentTypeId: 50,
      bsaleDocumentId: null,
      bsaleSerialNumber: null,
      state: 'RECEIVED',
    });
    mockRepo.reclassifyDeliveryModality.mockResolvedValue(undefined);

    const result = await uc.execute({ ...samplePaidOrder, deliveryMethodType: 'PICK_UP' });

    expect(result.isDuplicate).toBe(true);
    expect(mockRepo.reclassifyDeliveryModality).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith('journal-existing');
    expect(mockRepo.createOrderWithLines).not.toHaveBeenCalled();
  });

  it('ingest-paid-order sin dual-write inyectado sigue funcionando (opcional)', async () => {
    const { useCase, mockRepo, mockObservations } = createIngestHarness();
    mockRepo.createOrderWithLines.mockResolvedValue({ id: 'journal-1' });

    const result = await useCase.execute(samplePaidOrder);

    expect(result.success).toBe(true);
  });

  it('ingest-bsale-document: sincroniza tras crear la fila del journal', async () => {
    const { mockRepo, mockBsaleErp, mockAudit } = createIngestBsaleHarness();
    const dualWrite = { syncOrder: jest.fn().mockResolvedValue({ ok: true }) };
    const uc = new IngestBsaleDocumentUseCase(
      mockRepo,
      mockBsaleErp as any,
      mockAudit as any,
      dualWrite as any,
    );
    mockBsaleErp.readDocumentWithAttributes.mockResolvedValue({
      document: buildRawBsaleDoc(),
      rawAttributes: [],
    });
    mockRepo.createOrderWithLines.mockResolvedValue({ id: 'journal-9' });

    const result = await uc.execute({ bsaleDocumentId: 95001 });

    expect(result.success).toBe(true);
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith('journal-9');
  });

  it('ingest-bsale-document: sincroniza cuando aplica la anulación BSale sobre una fila existente', async () => {
    const { mockRepo, mockBsaleErp, mockAudit } = createIngestBsaleHarness();
    const dualWrite = { syncOrder: jest.fn().mockResolvedValue({ ok: true }) };
    const uc = new IngestBsaleDocumentUseCase(
      mockRepo,
      mockBsaleErp as any,
      mockAudit as any,
      dualWrite as any,
    );
    mockRepo.findByBsaleDocumentId.mockResolvedValue({
      id: 'journal-1730',
      orderNumber: '#1730',
      salesId: 'SHOPIFY-19020707004516',
      shopifyOrderId: '19020707004516',
      bsaleDocumentId: 18076,
      bsaleSerialNumber: 'TK07-1025',
      documentTypeId: 49,
      channel: 'WEB',
      state: 'COMPLETED',
      errorCode: null,
    });
    mockBsaleErp.readDocumentWithAttributes.mockResolvedValue({
      document: buildRawBsaleDoc({
        id: 18076,
        serialNumber: 'TK07-1025',
        documentType: { id: 49 },
        state: 1,
      }),
      rawAttributes: [],
    });
    mockRepo.transitionToBsaleVoided.mockResolvedValue(true);

    const result = await uc.execute({ bsaleDocumentId: 18076 });

    expect(result.isDuplicate).toBe(true);
    expect(mockRepo.transitionToBsaleVoided).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith('journal-1730');
  });
});
