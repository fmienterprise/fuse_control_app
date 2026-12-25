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

  const prisma: any = {
    $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
      const sql = strings.join('?');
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
      if (sql.includes('SELECT id')) {
        return order ? [{ ...order, shipping_flow_state: state.shipping_flow_state }] : [];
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
    },
    orderShipment: { findMany: jest.fn().mockResolvedValue([]) },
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
  });
});

describe('DispatchFlowAction — dual-write al espejo orders/order_shipments (Fase 2)', () => {
  const makeDualWrite = () => ({
    syncOrder: jest
      .fn()
      .mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'updated' }),
  });

  it('doble escritura: DISPATCHED en orders_journal + syncOrder del espejo', async () => {
    const { prisma, state } = makePrisma(makeOrder());
    const audit: any = { write: jest.fn().mockResolvedValue({}) };
    const erp: any = {
      createDocumentShipping: jest.fn().mockResolvedValue({
        shippingId: 12001,
        guideNumber: 5163,
        guideSerial: 'DC01-5163',
      }),
    };
    const dualWrite = makeDualWrite();
    const action = new DispatchFlowAction(prisma, audit, erp, undefined, dualWrite as any);

    const result = await action.execute('uuid-#1744', { responsibleName: 'Fernando' }, user);

    expect(result.success).toBe(true);
    expect(result.shippingFlowState).toBe('DISPATCHED');
    expect(state.shipping_flow_state).toBe('DISPATCHED');
    expect(state.shipping_dispatch_serial).toBe('DC01-5163');
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith('uuid-#1744');
  });

  it('retryPendingDispatch: el reintento de DC01 también sincroniza el espejo', async () => {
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
    const dualWrite = makeDualWrite();
    const action = new DispatchFlowAction(prisma, audit, erp, undefined, dualWrite as any);

    const retry = await action.retryPendingDispatch('uuid-#1744', user);

    expect(retry.created).toBe(true);
    expect(state.shipping_dispatch_serial).toBe('DC01-5163');
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith('uuid-#1744');
  });

  it('validación fallida (sin guía) → 400 y SIN dual-write', async () => {
    const { prisma } = makePrisma(makeOrder({ shipping_guide_number: null }));
    const audit: any = { write: jest.fn().mockResolvedValue({}) };
    const dualWrite = makeDualWrite();
    const action = new DispatchFlowAction(prisma, audit, undefined, undefined, dualWrite as any);

    await expect(
      action.execute('uuid-#1744', { responsibleName: 'Fernando' }, user),
    ).rejects.toThrow(BadRequestException);
    expect(dualWrite.syncOrder).not.toHaveBeenCalled();
  });
});
