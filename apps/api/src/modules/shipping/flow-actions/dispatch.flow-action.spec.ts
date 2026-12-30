import { BadRequestException } from '@nestjs/common';
import { DispatchFlowAction } from './dispatch.flow-action';

const user = {
  id: 'user-uuid-9',
  email: 'fernando@fuseapprl.com',
  fullName: 'Fernando (Almacén FUSE)',
  role: 'Op',
} as any;

function makeOrder(overrides: Record<string, any> = {}) {
  return {
    id: 'uuid-#1744',
    orderNumber: '#1744',
    documentTypeId: 45,
    bsaleDocumentId: 18207,
    shipping_flow_state: 'PREPARED',
    shipping_carrier: 'shalom',
    shipping_guide_number: '106612405',
    responsibleName: 'Fernando',
    responsibleAt: null,
    quote_bulto: 'caja_s',
    quote_zona: 'provincia',
    quote_tariff_pen: '18.00',
    customer_address: 'Av. Lima 100',
    ...overrides,
  };
}

function makePrisma(order: Record<string, any> | null, extra: Record<string, any> = {}) {
  const executedSql: Array<{ sql: string; args: any[] }> = [];
  const observations: any[] = [];
  const state = {
    shipping_flow_state: order?.shipping_flow_state ?? null,
    shipping_dispatch_serial: extra.shipping_dispatch_serial ?? null,
    shipping_dispatch_retry: extra.shipping_dispatch_retry ?? false,
  };
  // Fase 4/contract §4.2: las escrituras son 100% tipadas — el satélite
  // del doble refleja los MISMOS hechos que antes simulaba el UPDATE.
  const applyShipmentData = (data: any) => {
    if (!data) return;
    if ('flowState' in data) state.shipping_flow_state = data.flowState ?? null;
    if ('dispatchSerial' in data) state.shipping_dispatch_serial = data.dispatchSerial ?? null;
    if ('dispatchRetry' in data) state.shipping_dispatch_retry = data.dispatchRetry ?? null;
  };

  const prisma: any = {
    $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      // Carga genérica por id (incluye el relleno §4.2 del espejo tipado):
      // va PRIMERO para que las ramas específicas no secuestren esa lectura.
      if (sql.includes('SELECT id')) {
        return order
          ? [
              {
                ...order,
                salesId: 'SALES-DISPATCH',
                shipping_flow_state: state.shipping_flow_state,
                shipping_dispatch_serial: state.shipping_dispatch_serial,
                shipping_dispatch_retry: state.shipping_dispatch_retry,
              },
            ]
          : [];
      }
      if (sql.includes('fraud_hold')) {
        return [{ fraud_hold: false, fraud_hold_reason: null }];
      }
      if (sql.includes('shipping_dispatch_serial') && sql.includes('shipping_dispatch_retry')) {
        return order
          ? [
              {
                shipping_dispatch_serial: state.shipping_dispatch_serial,
                shipping_dispatch_retry: state.shipping_dispatch_retry,
              },
            ]
          : [];
      }
      return [];
    }),
    // Fase 3 (T5): carga de flujo, retención y serial de despacho salen del
    // modelo tipado reflejando el MISMO estado que la simulación SQL.
    orderJournal: {
      findFirst: jest.fn().mockImplementation(() =>
        Promise.resolve(
          order
            ? {
                id: order.id,
                orderNumber: order.orderNumber,
                shopifyOrderId: order.shopifyOrderId ?? null,
                documentTypeId: order.documentTypeId ?? null,
                bsaleDocumentId: order.bsaleDocumentId ?? null,
                salesId: 'SALES-DISPATCH',
              }
            : null,
        ),
      ),
      findMany: jest.fn().mockResolvedValue(order ? [order] : []),
    },
    order: {
      findUnique: jest.fn().mockImplementation(async () =>
        order
          ? {
              id: 'typed-dispatch',
              salesId: 'SALES-DISPATCH',
              isFraudHeld: false,
              fraudHoldMeta: null,
              shipment: {
                flowState: state.shipping_flow_state,
                carrier: order.shipping_carrier ?? null,
                guideNumber: order.shipping_guide_number ?? null,
                dispatchSerial: state.shipping_dispatch_serial,
                dispatchRetry: state.shipping_dispatch_retry,
                preparedBy: order.responsibleName ?? null,
                preparedAt: order.responsibleAt ?? null,
                deliveryMode: order.delivery_mode ?? null,
                destination:
                  order.customer_address != null
                    ? { address: order.customer_address, branch: null }
                    : null,
                quote: {
                  bulto: order.quote_bulto ?? null,
                  zona: order.quote_zona ?? null,
                  tariffPen: order.quote_tariff_pen ?? null,
                },
              },
            }
          : null,
      ),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockImplementation(async (args: any) => ({ id: 'typed-dispatch', ...args?.create })),
    },
    // Fase 4/contract §4.2: las escrituras son 100% tipadas — el satélite
    // del doble refleja los MISMOS hechos que antes simulaba el UPDATE.
    orderShipment: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockImplementation(async ({ data }: any) => {
        applyShipmentData(data);
        return {};
      }),
      upsert: jest.fn().mockImplementation(async (args: any) => {
        applyShipmentData(args?.create);
        return { ...args?.create };
      }),
    },
    $executeRaw: jest.fn(async (strings: TemplateStringsArray, ...args: any[]) => {
      const sql = strings.join('?');
      executedSql.push({ sql, args });
      if (sql.includes('shipping_flow_state')) {
        state.shipping_flow_state = args[0];
      }
      if (sql.includes('shipping_dispatch_retry = TRUE')) {
        state.shipping_dispatch_retry = true;
      }
      if (sql.includes('shipping_dispatch_retry = FALSE')) {
        state.shipping_dispatch_retry = false;
      }
      if (sql.includes('shipping_dispatch_serial')) {
        state.shipping_dispatch_serial = args[0];
      }
      return 1;
    }),
    orderObservation: {
      findFirst: jest.fn(async ({ where }: any) =>
        observations.find((o) => o.orderId === where.orderId && o.text === where.text) ?? null,
      ),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `obs-${observations.length + 1}`, ...data };
        observations.push(row);
        return row;
      }),
    },
  };

  return { prisma, executedSql, observations, state };
}

describe('DispatchFlowAction — T22 failure surfacing and retry', () => {
  it('surfaces bsaleDispatchRetry and bsaleDispatchWarning and records an alert observation when createDocumentShipping fails', async () => {
    const { prisma, observations, state } = makePrisma(makeOrder());
    const audit: any = { write: jest.fn().mockResolvedValue({}) };
    const erp: any = {
      createDocumentShipping: jest.fn().mockRejectedValue(new Error('Invalid quantity')),
      addDocumentComment: jest.fn().mockResolvedValue(undefined),
    };
    const action = new DispatchFlowAction(prisma, audit, erp);

    const result = await action.execute('uuid-#1744', { responsibleName: 'Fernando' }, user);

    expect(result.success).toBe(true);
    expect(result.shippingFlowState).toBe('DISPATCHED');
    expect(result.dispatchSerial).toBeNull();
    expect(result.bsaleDispatchRetry).toBe(true);
    expect(result.bsaleDispatchWarning).toContain('Invalid quantity');
    expect(state.shipping_dispatch_retry).toBe(true);
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'BSALE_SHIPPING_FAILED',
        targetRef: 'uuid-#1744',
        payloadDiff: expect.objectContaining({
          bsaleDocumentId: 18207,
          dispatchRetry: true,
          reason: expect.stringContaining('Invalid quantity'),
        }),
      }),
    );
    expect(observations).toHaveLength(1);
    expect(observations[0].text).toContain('DC01');
    // Fase 4: espejo tipado con los MISMOS hechos persistidos en el legado.
    const creates = prisma.orderShipment.upsert.mock.calls.map((c: any) => c[0].create);
    expect(creates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ flowState: 'DISPATCHED', preparedBy: 'Fernando' }),
        expect.objectContaining({ dispatchRetry: true }),
      ]),
    );
  });

  it('retries a pending failed BSale dispatch via retryPendingDispatch, persists DC01, and clears shipping_dispatch_retry', async () => {
    const { prisma, state } = makePrisma(
      makeOrder({ shipping_flow_state: 'DISPATCHED' }),
      { shipping_dispatch_serial: null, shipping_dispatch_retry: true },
    );
    const audit: any = { write: jest.fn().mockResolvedValue({}) };
    const erp: any = {
      createDocumentShipping: jest.fn().mockResolvedValue({
        shippingId: 12001,
        guideNumber: 5163,
        guideSerial: 'DC01-5163',
      }),
    };
    const action = new DispatchFlowAction(prisma, audit, erp);

    const retryResult = await action.retryPendingDispatch('uuid-#1744', user);

    expect(retryResult).toEqual({
      retried: true,
      created: true,
      dispatchSerial: 'DC01-5163',
    });
    expect(state.shipping_dispatch_serial).toBe('DC01-5163');
    expect(state.shipping_dispatch_retry).toBe(false);
    // Fase 4: el reintento replica serial + limpieza de reintento al tipado.
    const creates = prisma.orderShipment.upsert.mock.calls.map((c: any) => c[0].create);
    expect(creates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ dispatchRetry: false }),
        expect.objectContaining({ dispatchSerial: 'DC01-5163', dispatchRetry: false }),
      ]),
    );
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'BSALE_SHIPPING_CREATED',
        targetRef: 'uuid-#1744',
        payloadDiff: expect.objectContaining({
          bsaleDocumentId: 18207,
          shippingId: 12001,
          dispatchSerial: 'DC01-5163',
          retried: true,
        }),
      }),
    );
  });

  it('keeps shipping_dispatch_retry=true and audits BSALE_SHIPPING_FAILED when retryPendingDispatch fails', async () => {
    const { prisma, state } = makePrisma(
      makeOrder({ shipping_flow_state: 'DISPATCHED' }),
      { shipping_dispatch_serial: null, shipping_dispatch_retry: true },
    );
    const audit: any = { write: jest.fn().mockResolvedValue({}) };
    const erp: any = {
      createDocumentShipping: jest.fn().mockRejectedValue(new Error('BSALE_HTTP_ERROR: 500')),
    };
    const action = new DispatchFlowAction(prisma, audit, erp);

    const retryResult = await action.retryPendingDispatch('uuid-#1744', user);

    expect(retryResult).toEqual({
      retried: true,
      created: false,
      dispatchSerial: null,
      reason: 'BSALE_HTTP_ERROR: 500',
    });
    expect(state.shipping_dispatch_serial).toBeNull();
    expect(state.shipping_dispatch_retry).toBe(true);
    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ dispatchRetry: true }),
      }),
    );
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'BSALE_SHIPPING_FAILED',
        targetRef: 'uuid-#1744',
        payloadDiff: expect.objectContaining({
          dispatchRetry: true,
          retried: true,
          reason: 'BSALE_HTTP_ERROR: 500',
        }),
      }),
    );
  });

  it('rejects retryPendingDispatch when order is not DISPATCHED', async () => {
    const { prisma } = makePrisma(makeOrder({ shipping_flow_state: 'PREPARED' }));
    const audit: any = { write: jest.fn().mockResolvedValue({}) };
    const erp: any = { createDocumentShipping: jest.fn() };
    const action = new DispatchFlowAction(prisma, audit, erp);

    await expect(action.retryPendingDispatch('uuid-#1744', user)).rejects.toThrow(
      BadRequestException,
    );
    expect(erp.createDocumentShipping).not.toHaveBeenCalled();
    expect(prisma.orderShipment.upsert).not.toHaveBeenCalled();
  });
});

/**
 * T47 (S1) — guard de estado (patrón emit-guide): un pedido ya despachado
 * (DISPATCHED / DELIVERED_STORE) o con correlativo de despacho BSale (DC01)
 * JAMÁS vuelve a despacharse por API: 400 ORDER_ALREADY_DISPATCHED ANTES de
 * `erp.createDocumentShipping` — «un mismo pedido nunca se despacha/emite
 * dos veces» (sin segundo DC01 real en BSale).
 */
describe('DispatchFlowAction — T47: nunca un segundo despacho/DC01 (ORDER_ALREADY_DISPATCHED)', () => {
  const runDispatch = async (order: Record<string, any>, extra: Record<string, any> = {}) => {
    const { prisma, executedSql, state } = makePrisma(order, extra);
    const audit: any = { write: jest.fn().mockResolvedValue({}) };
    const erp: any = {
      addDocumentComment: jest.fn().mockResolvedValue(undefined),
      createDocumentShipping: jest.fn().mockResolvedValue({
        shippingId: 4242,
        guideNumber: 5158,
        guideSerial: 'DC01-DUP',
      }),
    };
    const action = new DispatchFlowAction(prisma, audit, erp);
    const outcome = await action
      .execute('uuid-#1744', { responsibleName: 'Fernando' }, user)
      .catch((e) => e);
    return { prisma, audit, erp, state, executedSql, outcome };
  };

  const closedCases: Array<[string, Record<string, any>, Record<string, any>]> = [
    ['DISPATCHED', makeOrder({ shipping_flow_state: 'DISPATCHED' }), {}],
    ['DELIVERED_STORE', makeOrder({ shipping_flow_state: 'DELIVERED_STORE' }), {}],
    [
      'PREPARED con DC01',
      makeOrder({ shipping_flow_state: 'PREPARED' }),
      { shipping_dispatch_serial: 'DC01-5251' },
    ],
  ];

  for (const [label, order, extra] of closedCases) {
    it(`T47: re-despacho sobre pedido ${label} → 400 sin un segundo DC01 en BSale`, async () => {
      const { prisma, audit, erp, state, executedSql, outcome } = await runDispatch(
        order,
        extra,
      );
      const originalFlowState = order.shipping_flow_state;
      const originalSerial = extra.shipping_dispatch_serial ?? null;

      // Reproducción T47 (RED): hoy el re-despacho SÍ llega a la ERP (segundo
      // DC01 real) y SÍ reescribe el estado — el guard debe dejar todo en cero.
      expect({
        rejected: outcome instanceof BadRequestException,
        messageHasCode: String((outcome as any)?.message ?? '').includes(
          'ORDER_ALREADY_DISPATCHED',
        ),
        erpShippingCalls: erp.createDocumentShipping.mock.calls.length,
        erpCommentCalls: erp.addDocumentComment.mock.calls.length,
        stateWrites:
          prisma.orderShipment.upsert.mock.calls.length +
          prisma.orderShipment.update.mock.calls.length,
        auditWrites: audit.write.mock.calls.length,
        legacyWrites: executedSql.length,
      }).toEqual({
        rejected: true,
        messageHasCode: true,
        erpShippingCalls: 0,
        erpCommentCalls: 0,
        stateWrites: 0,
        auditWrites: 0,
        legacyWrites: 0,
      });
      expect(state.shipping_flow_state).toBe(originalFlowState);
      expect(state.shipping_dispatch_serial).toBe(originalSerial);
    });
  }
});
