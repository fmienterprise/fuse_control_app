import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DeliverStoreFlowAction } from './deliver-store.flow-action';
import { DispatchFlowAction } from './dispatch.flow-action';
import {
  FlowOrderOverrides,
  makeAudit,
  makeOrder,
  makePrisma,
  typedFromFlowOrder,
  user,
} from './sales-flow-actions.harness';

/** Escrituras al satélite tipado en orden cronológico (§4.2). */
const typedShipmentWrites = (prisma: any): any[] => [
  ...(prisma.orderShipment?.upsert?.mock?.calls ?? []).map((c: any) => c[0].create),
  ...(prisma.orderShipment?.update?.mock?.calls ?? []).map((c: any) => c[0].data),
];

describe('DispatchFlowAction (HU-010/HU-011) — POST /api/sales/orders/:orderId/dispatch', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let audit: any;
  let erp: { addDocumentComment: jest.Mock };
  let action: DispatchFlowAction;

  const envioOrder = (overrides: FlowOrderOverrides = {}) =>
    makeOrder({
      id: 'uuid-#1727',
      orderNumber: '#1727',
      documentTypeId: 50,
      bsaleDocumentId: 65928,
      shipping_guide_number: '46003610-26',
      ...overrides,
    });

  beforeEach(() => {
    prisma = makePrisma(envioOrder());
    audit = makeAudit();
    erp = { addDocumentComment: jest.fn().mockResolvedValue(undefined) };
    action = new DispatchFlowAction(prisma, audit, erp as any);
  });

  it('solo acepta envío (doc 45 y 50): recojo (49) → BadRequest', async () => {
    prisma = makePrisma(makeOrder({ id: 'uuid-#1725', orderNumber: '#1725', documentTypeId: 49 }));
    action = new DispatchFlowAction(prisma, audit, erp as any);
    await expect(
      action.execute('uuid-#1725', { responsibleName: 'Samir' }, user),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('exige guía persistida (emit-guide o register-guide): sin guía → BadRequest con mensaje claro y NO cambia el estado', async () => {
    prisma = makePrisma(envioOrder({ shipping_guide_number: null }));
    action = new DispatchFlowAction(prisma, audit, erp as any);

    await expect(
      action.execute('uuid-#1727', { responsibleName: 'Samir' }, user),
    ).rejects.toThrow(/guía/i);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
    expect(erp.addDocumentComment).not.toHaveBeenCalled();
  });

  it('exige responsable con nombre no vacío: vacío → BadRequest sin persistir', async () => {
    await expect(action.execute('uuid-#1727', { responsibleName: '  ' }, user)).rejects.toThrow(
      BadRequestException,
    );
    await expect(action.execute('uuid-#1727', {}, user)).rejects.toThrow(BadRequestException);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('despachar envía courier, tracking y enlace a la notificación de Shopify', async () => {
    prisma = makePrisma(envioOrder({ shipping_carrier: 'olva', shopifyOrderId: '19061292925028' }));
    const customerNotifications = {
      notifyDispatched: jest.fn().mockResolvedValue({ status: 'SENT' }),
    };
    action = new DispatchFlowAction(prisma, audit, erp as any, customerNotifications as any);

    const result = await action.execute('uuid-#1727', { responsibleName: 'Farid' }, user);

    expect(customerNotifications.notifyDispatched).toHaveBeenCalledWith(
      expect.objectContaining({ shopifyOrderId: '19061292925028' }),
      {
        carrier: 'Olva Courier',
        guideNumber: '46003610-26',
        trackingUrl: 'https://tracking.olvacourier.com/?q=46003610-26',
      },
    );
    expect(result.customerNotification).toEqual({ status: 'SENT' });
  });

  it('happy path: shipping_flow_state=DISPATCHED + responsable + auditoría ORDER_DISPATCHED + reflejo «DESPACHADO <fecha> — Guía <número>»', async () => {
    const result = await action.execute(
      'uuid-#1727',
      { responsibleName: 'Farid' },
      user,
    );

    // Contract §4.2: sin escritura legada (shipping_flow_state/responsible*
    // son dropeadas); el estado fiscal jamás se toca.
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    const writes = typedShipmentWrites(prisma);
    expect(writes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ flowState: 'DISPATCHED', preparedBy: 'Farid' }),
      ]),
    );
    expect(writes.every((write) => !('state' in write))).toBe(true);

    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'ORDER_DISPATCHED',
        userId: 'user-uuid-9',
        targetRef: 'uuid-#1727',
        payloadDiff: expect.objectContaining({
          name: 'Farid',
          guide: '46003610-26',
          text: expect.stringContaining('Despachado'),
        }),
      }),
    );

    expect(erp.addDocumentComment).toHaveBeenCalledTimes(1);
    const [docId, comment] = erp.addDocumentComment.mock.calls[0];
    expect(docId).toBe(65928);
    expect(comment).toMatch(/^DESPACHADO \d{2}\/\d{2}\/\d{4} — Guía 46003610-26$/);

    expect(result).toEqual({
      success: true,
      orderNumber: '#1727',
      shippingFlowState: 'DISPATCHED',
      guideNumber: '46003610-26',
      dispatchSerial: null,
      responsibleName: 'Farid',
      reflection: 'ok',
      bsaleComment: comment,
    });
  });

  it('el reflejo BSale es NO FATAL: 404 → REFLECTION_PENDING y el despacho persiste', async () => {
    erp.addDocumentComment.mockRejectedValue(new Error('POST comments.json → 404 Not Found'));

    const result = await action.execute('uuid-#1727', { responsibleName: 'Samir' }, user);

    expect(result.success).toBe(true);
    expect(result.shippingFlowState).toBe('DISPATCHED');
    expect(result.reflection).toBe('pending');
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'REFLECTION_PENDING',
        targetRef: 'uuid-#1727',
      }),
    );
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: 'ORDER_DISPATCHED' }),
    );
  });

  it('retorna NotFoundException para pedido inexistente', async () => {
    prisma = makePrisma(null);
    action = new DispatchFlowAction(prisma, audit, erp as any);
    await expect(
      action.execute('uuid-9999', { responsibleName: 'X' }, user),
    ).rejects.toThrow(NotFoundException);
  });
});


/**
 * HU-007 CA-5 / FT-004 RF-006 — «bloqueo por contracargo»: el despacho es una
 * acción de FLUJO y un pedido en retención NO puede despacharse. El guard lee
 * la columna añadida con SQL plano `fraud_hold` ANTES de cualquier escritura.
 */
describe('DispatchFlowAction — retención por contracargo (HU-007 CA-5)', () => {
  const heldPrisma = (order: any, held: boolean) => {
    const prisma: any = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn(),
      orderJournal: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        findFirst: jest.fn().mockImplementation(() =>
          Promise.resolve(
            order
              ? {
                  id: order.id,
                  orderNumber: order.orderNumber,
                  shopifyOrderId: order.shopifyOrderId ?? null,
                  documentTypeId: order.documentTypeId ?? null,
                  bsaleDocumentId: order.bsaleDocumentId ?? null,
                  salesId: 'SALES-HELD',
                }
              : null,
          ),
        ),
      },
      // Fase 3: carga del pedido y retención salen del modelo tipado con la
      // MISMA fixture legada (y el estado `held` del test).
      order: {
        findUnique: jest.fn().mockImplementation(async () =>
          order
            ? {
                id: `typed-${order.id}`,
                ...typedFromFlowOrder(order),
                isFraudHeld: held,
                fraudHoldMeta: held ? { reason: 'Contracargo confirmado' } : null,
              }
            : null,
        ),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
        upsert: jest.fn().mockResolvedValue({}),
      },
      orderShipment: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({}),
        upsert: jest.fn().mockResolvedValue({}),
      },
      orderObservation: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { findMany: jest.fn().mockResolvedValue([]) },
    };
    prisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      if (sql.includes('SELECT id')) return order ? [{ ...order, salesId: 'SALES-HELD' }] : [];
      if (sql.includes('responsibleAt')) {
        return [{ ...order, responsibleAt: new Date('2026-11-24T15:00:00.000Z') }];
      }
      return [];
    });
    return prisma;
  };

  const envio = () =>
    makeOrder({
      id: 'uuid-#1727',
      orderNumber: '#1727',
      documentTypeId: 50,
      bsaleDocumentId: 65928,
      shipping_guide_number: '46003610-26',
    });

  it('pedido en retención → 400 «Pedido en retención por contracargo» SIN despachar ni auditar', async () => {
    const prisma = heldPrisma(envio(), true);
    const audit: any = makeAudit();
    const erp = { addDocumentComment: jest.fn() };
    const action = new DispatchFlowAction(prisma, audit, erp as any);

    await expect(
      action.execute('uuid-#1727', { responsibleName: 'Samir' }, user),
    ).rejects.toThrow('Pedido en retención por contracargo — libéralo antes de continuar');

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
    expect(erp.addDocumentComment).not.toHaveBeenCalled();
  });

  it('RETENCIÓN LIBERADA → el despacho vuelve a funcionar (flujo restaurado)', async () => {
    const prisma = heldPrisma(envio(), false);
    const audit: any = makeAudit();
    const erp = { addDocumentComment: jest.fn().mockResolvedValue(undefined) };
    const action = new DispatchFlowAction(prisma, audit, erp as any);

    const result = await action.execute('uuid-#1727', { responsibleName: 'Samir' }, user);

    expect(result.shippingFlowState).toBe('DISPATCHED');
    expect(typedShipmentWrites(prisma)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ flowState: 'DISPATCHED', preparedBy: 'Samir' }),
      ]),
    );
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: 'ORDER_DISPATCHED' }),
    );
  });
});

describe('BSale real dispatch via createDocumentShipping (POST /v1/shippings.json)', () => {
  it('DispatchFlowAction usa createDocumentShipping primero y audita BSALE_SHIPPING_CREATED cuando tiene éxito', async () => {
    const prisma = makePrisma(
      makeOrder({
        id: 'uuid-#1730',
        orderNumber: '#1730',
        documentTypeId: 50,
        bsaleDocumentId: 77100,
        shipping_guide_number: '46009999-26',
      }),
    );
    const audit: any = makeAudit();
    const erp = {
      addDocumentComment: jest.fn().mockResolvedValue(undefined),
      createDocumentShipping: jest.fn().mockResolvedValue({ shippingId: 99123, guideNumber: 551 }),
    };
    const action = new DispatchFlowAction(prisma, audit, erp as any);

    const result = await action.execute('uuid-#1730', { responsibleName: 'Farid' }, user);

    expect(result.success).toBe(true);
    expect(result.shippingFlowState).toBe('DISPATCHED');
    expect(result.reflection).toBe('ok');
    expect(erp.createDocumentShipping).toHaveBeenCalledWith(
      expect.objectContaining({
        bsaleDocumentId: 77100,
        observation: expect.stringContaining('DESPACHADO'),
      }),
    );
    expect(erp.addDocumentComment).not.toHaveBeenCalled();
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'BSALE_SHIPPING_CREATED',
        targetRef: 'uuid-#1730',
        payloadDiff: expect.objectContaining({
          bsaleDocumentId: 77100,
          shippingId: 99123,
        }),
      }),
    );
  });

  it('doc 45 (VENTA ENVIO) despacha y persiste el correlativo DC01 del DESPACHO BSale en shipping_dispatch_serial', async () => {
    const prisma = makePrisma(
      makeOrder({
        id: 'uuid-#1748',
        orderNumber: '#1748',
        documentTypeId: 45,
        bsaleDocumentId: 18207,
        shipping_guide_number: '3299552',
      }),
    );
    const audit: any = makeAudit();
    const erp = {
      addDocumentComment: jest.fn().mockResolvedValue(undefined),
      createDocumentShipping: jest.fn().mockResolvedValue({
        shippingId: 11736,
        guideNumber: 5158,
        guideSerial: 'DC01-5158',
      }),
    };
    const action = new DispatchFlowAction(prisma, audit, erp as any);

    const result = await action.execute('uuid-#1748', { responsibleName: 'Samir' }, user);

    expect(result.success).toBe(true);
    expect(result.dispatchSerial).toBe('DC01-5158');
    // Contract §4.2: sin escritura legada; el correlativo DC01 y el estado
    // de flujo viven en el satélite tipado (nunca `state` fiscal).
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    const writes = typedShipmentWrites(prisma);
    expect(writes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ flowState: 'DISPATCHED', preparedBy: 'Samir' }),
        expect.objectContaining({ dispatchSerial: 'DC01-5158', dispatchRetry: false }),
      ]),
    );
    expect(writes.every((write) => !('state' in write))).toBe(true);
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'BSALE_SHIPPING_CREATED',
        payloadDiff: expect.objectContaining({ dispatchSerial: 'DC01-5158' }),
      }),
    );
  });

  it('DispatchFlowAction es NO FATAL si createDocumentShipping falla: audita BSALE_SHIPPING_FAILED y cae a reflectToBsale', async () => {
    const prisma = makePrisma(
      makeOrder({
        id: 'uuid-#1731',
        orderNumber: '#1731',
        documentTypeId: 50,
        bsaleDocumentId: 77101,
        shipping_guide_number: '46009998-26',
      }),
    );
    const audit: any = makeAudit();
    const erp = {
      addDocumentComment: jest.fn().mockResolvedValue(undefined),
      createDocumentShipping: jest.fn().mockRejectedValue(new Error('BSALE_SHIPPING_NO_DETAILS')),
    };
    const action = new DispatchFlowAction(prisma, audit, erp as any);

    const result = await action.execute('uuid-#1731', { responsibleName: 'Farid' }, user);

    expect(result.success).toBe(true);
    expect(result.shippingFlowState).toBe('DISPATCHED');
    expect(result.reflection).toBe('ok');
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'BSALE_SHIPPING_FAILED',
        targetRef: 'uuid-#1731',
        payloadDiff: expect.objectContaining({
          bsaleDocumentId: 77101,
          reason: expect.stringContaining('BSALE_SHIPPING_NO_DETAILS'),
        }),
      }),
    );
    expect(erp.addDocumentComment).toHaveBeenCalledTimes(1);
  });

  it('DeliverStoreFlowAction usa createDocumentShipping primero y audita BSALE_SHIPPING_CREATED cuando tiene éxito', async () => {
    const prisma = makePrisma(
      makeOrder({
        id: 'uuid-#1732',
        orderNumber: '#1732',
        documentTypeId: 49,
        bsaleDocumentId: 77102,
      }),
    );
    const audit: any = makeAudit();
    const erp = {
      addDocumentComment: jest.fn().mockResolvedValue(undefined),
      createDocumentShipping: jest.fn().mockResolvedValue({ shippingId: 99124, guideNumber: null }),
    };
    const action = new DeliverStoreFlowAction(prisma, audit, erp as any);

    const result = await action.execute(
      'uuid-#1732',
      { dniVerified: true, confirmed: true },
      user,
    );

    expect(result.success).toBe(true);
    expect(result.shippingFlowState).toBe('DELIVERED_STORE');
    expect(result.reflection).toBe('ok');
    expect(erp.createDocumentShipping).toHaveBeenCalledWith(
      expect.objectContaining({
        bsaleDocumentId: 77102,
        observation: expect.stringContaining('ENTREGADO'),
      }),
    );
    expect(erp.addDocumentComment).not.toHaveBeenCalled();
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'BSALE_SHIPPING_CREATED',
        targetRef: 'uuid-#1732',
        payloadDiff: expect.objectContaining({
          bsaleDocumentId: 77102,
          shippingId: 99124,
        }),
      }),
    );
  });

  it('DeliverStoreFlowAction es NO FATAL si createDocumentShipping falla: audita BSALE_SHIPPING_FAILED y cae a reflectToBsale', async () => {
    const prisma = makePrisma(
      makeOrder({
        id: 'uuid-#1733',
        orderNumber: '#1733',
        documentTypeId: 49,
        bsaleDocumentId: 77103,
      }),
    );
    const audit: any = makeAudit();
    const erp = {
      addDocumentComment: jest.fn().mockRejectedValue(new Error('404 Not Found')),
      createDocumentShipping: jest.fn().mockRejectedValue(new Error('BSALE_HTTP_ERROR: 500')),
    };
    const action = new DeliverStoreFlowAction(prisma, audit, erp as any);

    const result = await action.execute(
      'uuid-#1733',
      { dniVerified: true, confirmed: true },
      user,
    );

    expect(result.success).toBe(true);
    expect(result.shippingFlowState).toBe('DELIVERED_STORE');
    expect(result.reflection).toBe('pending');
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'BSALE_SHIPPING_FAILED',
        targetRef: 'uuid-#1733',
        payloadDiff: expect.objectContaining({
          reason: expect.stringContaining('BSALE_HTTP_ERROR: 500'),
        }),
      }),
    );
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: 'REFLECTION_PENDING' }),
    );
  });
});
