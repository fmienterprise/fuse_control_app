import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { RevertFlowAction } from './revert-flow.flow-action';
import { SwitchToPickupFlowAction } from './switch-to-pickup.flow-action';
import { SwitchToShippingFlowAction } from './switch-to-shipping.flow-action';
import { VoidDispatchAndRevertFlowAction } from './void-dispatch-and-revert.flow-action';
import { DeliverStoreFlowAction } from './deliver-store.flow-action';
import { DispatchFlowAction } from './dispatch.flow-action';
import { typedFromFlowOrder } from './sales-flow-actions.harness';

const makeOrder = (overrides: Record<string, any> = {}) => ({
  id: 'f8eb8791-f285-4007-afbb-c9b56a828c9f',
  orderNumber: '#1795',
  bsaleSerialNumber: 'TK08-1100',
  documentTypeId: 50,
  bsaleDocumentId: 20290,
  state: 'COMPLETED',
  errorCode: null,
  shipping_flow_state: 'PREPARED',
  shipping_carrier: 'shalom',
  shipping_guide_number: '109340922',
  shipping_security_code: 'HNK9',
  shipping_shalom_clave: '2212',
  shipping_document_url: 'data:application/pdf;base64,JVBERi0xLjc=',
  shipping_emitted_at: new Date('2026-12-21T22:50:54.662Z'),
  shipping_emission_source: 'shalom_pro',
  shipping_ose_id: 'ose-1',
  shipping_dispatch_serial: null,
  shipping_dispatch_retry: false,
  shipping_tracking_snapshot: { status: 'REGISTERED' },
  quote_bulto: 'caja_xs',
  quote_zona: 'provincia',
  quote_tariff_pen: 'S/ 12.00',
  delivery_mode: 'courier_branch',
  delivery_courier: 'shalom',
  delivery_branch_id: '161',
  delivery_branch_name: 'CHANCAY',
  delivery_branch_address: 'PROL SAN MARTIN 403',
  delivery_branch_department: 'LIMA',
  customer_address: 'PROL SAN MARTIN 403',
  customer_district: 'CHANCAY',
  customer_province: 'LIMA',
  responsibleName: 'FERNANDO',
  responsibleAt: new Date('2026-12-22T00:53:07.734Z'),
  ...overrides,
});

const makeDeps = (order: any, executeRows = 1, withTransaction = false) => {
  const txExecuteCalls: any[] = [];
  const prisma: any = {
    $queryRaw: jest.fn().mockResolvedValue(order ? [order] : []),
    $executeRaw: jest.fn().mockImplementation((...args: any[]) => {
      txExecuteCalls.push(args);
      return Promise.resolve(executeRows);
    }),
    deliveryEvidence: { count: jest.fn().mockResolvedValue(1) },
    // Fase 3 (T5): la carga de flujo (deliver-store/dispatch después del
    // switch) es tipada — MISMA fixture legada proyectada al par tipado.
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
                state: order.state ?? null,
                errorCode: order.errorCode ?? null,
                bsaleSerialNumber: order.bsaleSerialNumber ?? null,
                salesId: 'SALES-REVERT',
              }
            : null,
        ),
      ),
      findMany: jest.fn().mockResolvedValue(order ? [order] : []),
    },
    order: {
      findUnique: jest
        .fn()
        .mockImplementation(async () => (order ? typedFromFlowOrder(order) : null)),
      findMany: jest.fn().mockResolvedValue([]),
    },
    orderShipment: { findMany: jest.fn().mockResolvedValue([]) },
  };
  if (withTransaction) {
    prisma.$transaction = jest.fn(async (cb: (tx: any) => Promise<any>) => cb(prisma));
  }
  const audit: any = { write: jest.fn().mockResolvedValue(undefined) };
  return { prisma, audit, txExecuteCalls };
};

describe('RevertFlowAction — full transactional snapshot & pre-dispatch guards', () => {
  it('reverts PREPARED shipping order and preserves COMPLETE previousSnapshot in audit log', async () => {
    const { prisma, audit } = makeDeps(makeOrder());
    const action = new RevertFlowAction(prisma, audit);

    const res = await action.execute(
      'f8eb8791-f285-4007-afbb-c9b56a828c9f',
      { reason: 'Rótulo Shalom vencido' },
      { id: 'u1', role: 'Sa' } as any,
    );

    expect(res).toEqual({
      success: true,
      orderNumber: '#1795',
      previousFlowState: 'PREPARED',
      previousGuideNumber: '109340922',
      shippingFlowState: null,
      deliveryMode: 'courier_branch',
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'SHIPPING_FLOW_REVERTED',
        payloadDiff: expect.objectContaining({
          reason: 'Rótulo Shalom vencido',
          previousSnapshot: expect.objectContaining({
            shippingGuideNumber: '109340922',
            shippingShalomClave: '2212',
            shippingDocumentUrl: 'data:application/pdf;base64,JVBERi0xLjc=',
            quoteBulto: 'caja_xs',
            quoteTariffPen: 'S/ 12.00',
            responsibleName: 'FERNANDO',
            responsibleAt: '2026-12-22T00:53:07.734Z',
            deliveryBranchName: 'CHANCAY',
          }),
        }),
      }),
    );
  });

  it('runs UPDATE and audit_logs INSERT inside the same $transaction with proper ::uuid cast on userId', async () => {
    const { prisma, audit, txExecuteCalls } = makeDeps(makeOrder(), 1, true);
    const action = new RevertFlowAction(prisma, audit);
    const realUuid = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';

    await action.execute(
      'f8eb8791-f285-4007-afbb-c9b56a828c9f',
      { reason: 'Rótulo vencido en producción' },
      { id: realUuid, role: 'Ow' } as any,
    );

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(txExecuteCalls).toHaveLength(2);
    const insertSql = txExecuteCalls[1][0].join(' ');
    expect(insertSql).toContain('INSERT INTO audit_logs');
    expect(insertSql).toContain('::uuid');
    expect(txExecuteCalls[1][1]).toBe(realUuid);
  });

  it('uses tx.auditLog.create inside $transaction when Prisma delegate is present', async () => {
    const { prisma, audit } = makeDeps(makeOrder(), 1, true);
    prisma.auditLog = { create: jest.fn().mockResolvedValue({ id: 'aud-1' }) };
    const realUuid = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';

    await new RevertFlowAction(prisma, audit).execute(
      'f8eb8791-f285-4007-afbb-c9b56a828c9f',
      { reason: 'Rótulo vencido en producción' },
      { id: realUuid, role: 'Ow' } as any,
    );

    expect(prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: realUuid,
          actorRole: 'Ow',
          actionCode: 'SHIPPING_FLOW_REVERTED',
        }),
      }),
    );
  });

  it('supports restorePickup=true on a native doc 51 RT order switched to shipping', async () => {
    const { prisma, audit } = makeDeps(
      makeOrder({
        orderNumber: 'TK09-1110',
        documentTypeId: 51,
        delivery_mode: 'shipping_override',
        shipping_flow_state: null,
        shipping_guide_number: null,
      }),
    );
    const res = await new RevertFlowAction(prisma, audit).execute(
      'f8eb8791-f285-4007-afbb-c9b56a828c9f',
      { reason: 'Cliente volvió a pedir recojo en tienda', restorePickup: true },
    );

    expect(res.success).toBe(true);
    expect(res.deliveryMode).toBeNull();
  });

  it('rejects DISPATCHED, DC01 present, voided, initial phase, short reason, and unknown order', async () => {
    for (const bad of [
      makeOrder({ shipping_flow_state: 'DISPATCHED' }),
      makeOrder({ shipping_flow_state: 'PREPARED', shipping_dispatch_serial: 'DC01-5251' }),
      makeOrder({ state: 'FAILED', errorCode: 'BSALE_VOIDED' }),
      makeOrder({ shipping_flow_state: null }),
    ]) {
      const { prisma, audit } = makeDeps(bad);
      await expect(
        new RevertFlowAction(prisma, audit).execute('f8eb8791-f285-4007-afbb-c9b56a828c9f', {
          reason: 'Motivo válido',
        }),
      ).rejects.toThrow(BadRequestException);
    }

    const short = makeDeps(makeOrder());
    await expect(
      new RevertFlowAction(short.prisma, short.audit).execute(
        'f8eb8791-f285-4007-afbb-c9b56a828c9f',
        { reason: 'abc' },
      ),
    ).rejects.toThrow(BadRequestException);

    const missing = makeDeps(null);
    await expect(
      new RevertFlowAction(missing.prisma, missing.audit).execute(
        'f8eb8791-f285-4007-afbb-c9b56a828c9f',
        { reason: 'Motivo válido' },
      ),
    ).rejects.toThrow(NotFoundException);
  });
});

describe('SwitchToPickupFlowAction & SwitchToShippingFlowAction — symmetric doc 45/50/49/51 support', () => {
  it('switches doc 45 BSale Redes shipping (TK05-2026) to store_pickup and allows DeliverStoreFlowAction', async () => {
    const { prisma, audit } = makeDeps(
      makeOrder({
        orderNumber: 'TK05-2026',
        documentTypeId: 45,
        shipping_flow_state: 'PREPARED',
        shipping_carrier: 'olva',
        shipping_guide_number: '3506983',
        delivery_mode: 'home_delivery',
      }),
    );

    const res = await new SwitchToPickupFlowAction(prisma, audit).execute(
      'f8eb8791-f285-4007-afbb-c9b56a828c9f',
      { reason: 'Cliente ya no quiere Olva, recogerá en tienda' },
      { id: 'u2', role: 'Ow' } as any,
    );
    expect(res.deliveryMode).toBe('store_pickup');
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'DELIVERY_MODE_CHANGED_TO_PICKUP',
        payloadDiff: expect.objectContaining({
          previousSnapshot: expect.objectContaining({
            shippingGuideNumber: '3506983',
            shippingDocumentUrl: 'data:application/pdf;base64,JVBERi0xLjc=',
          }),
        }),
      }),
    );

    const deliverDeps = makeDeps(
      makeOrder({
        orderNumber: 'TK05-2026',
        documentTypeId: 45,
        delivery_mode: 'store_pickup',
        shipping_flow_state: 'PREPARED',
        shipping_guide_number: null,
      }),
    );
    const erp: any = {
      createDocumentShipping: jest.fn().mockResolvedValue({ shippingId: 999, guideNumber: 'DC01-9999' }),
    };
    const delivered = await new DeliverStoreFlowAction(deliverDeps.prisma, deliverDeps.audit, erp).execute(
      'f8eb8791-f285-4007-afbb-c9b56a828c9f',
      { dniVerified: true, confirmed: true },
    );
    expect(delivered.shippingFlowState).toBe('DELIVERED_STORE');
  });

  it('switches doc 51 BSale Redes RT LN (TK09-1110, no shopifyOrderId) to shipping_override and allows DispatchFlowAction', async () => {
    const { prisma, audit } = makeDeps(
      makeOrder({
        orderNumber: 'TK09-1110',
        bsaleSerialNumber: 'TK09-1110',
        documentTypeId: 51,
        bsaleDocumentId: 20589,
        shipping_flow_state: null,
        shipping_carrier: 'recojo',
        shipping_guide_number: null,
        delivery_mode: null,
        customer_address: 'calle jose maria arguedas mz f lt 10',
        customer_district: 'san juan de miraflores',
        customer_province: 'lima',
      }),
    );

    const switched = await new SwitchToShippingFlowAction(prisma, audit).execute(
      'f8eb8791-f285-4007-afbb-c9b56a828c9f',
      { reason: 'Cliente solicitó envío a domicilio en SJM' },
      { id: 'u2', role: 'Ow' } as any,
    );

    expect(switched).toEqual({
      success: true,
      orderNumber: 'TK09-1110',
      deliveryMode: 'shipping_override',
      shippingFlowState: null,
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'DELIVERY_MODE_CHANGED_TO_SHIPPING',
        payloadDiff: expect.objectContaining({
          documentTypeId: 51,
          customerAddress: 'calle jose maria arguedas mz f lt 10',
        }),
      }),
    );

    // DispatchFlowAction must accept a doc 51 order switched to shipping_override / home_delivery
    const dispatchDeps = makeDeps(
      makeOrder({
        orderNumber: 'TK09-1110',
        documentTypeId: 51,
        bsaleDocumentId: 20589,
        delivery_mode: 'home_delivery',
        shipping_flow_state: 'PREPARED',
        shipping_guide_number: '3510001',
      }),
    );
    // Mock fraud_hold query returning false + loadSalesFlowOrder returning our row
    dispatchDeps.prisma.$queryRaw = jest.fn((strings: TemplateStringsArray) => {
      const sql = strings.join(' ');
      if (sql.includes('fraud_hold')) return Promise.resolve([{ fraud_hold: false, fraud_hold_reason: null }]);
      return Promise.resolve([
        makeOrder({
          orderNumber: 'TK09-1110',
          documentTypeId: 51,
          bsaleDocumentId: 20589,
          delivery_mode: 'home_delivery',
          shipping_flow_state: 'PREPARED',
          shipping_guide_number: '3510001',
        }),
      ]);
    });
    const erp: any = {
      createDocumentShipping: jest.fn().mockResolvedValue({ shippingId: 12001, guideNumber: 'DC01-5300' }),
    };
    const dispatched = await new DispatchFlowAction(dispatchDeps.prisma, dispatchDeps.audit, erp).execute(
      'f8eb8791-f285-4007-afbb-c9b56a828c9f',
      { responsibleName: 'FERNANDO' },
    );
    expect(dispatched.shippingFlowState).toBe('DISPATCHED');
    expect(erp.createDocumentShipping).toHaveBeenCalledWith(
      expect.objectContaining({ bsaleDocumentId: 20589 }),
    );
  });

  it('rejects SwitchToShipping when address is empty or order is already delivered', async () => {
    const noAddr = makeDeps(
      makeOrder({
        documentTypeId: 51,
        delivery_mode: null,
        shipping_flow_state: null,
        customer_address: null,
      }),
    );
    await expect(
      new SwitchToShippingFlowAction(noAddr.prisma, noAddr.audit).execute(
        'f8eb8791-f285-4007-afbb-c9b56a828c9f',
        { reason: 'Cambio a envío' },
      ),
    ).rejects.toThrow(BadRequestException);

    const delivered = makeDeps(
      makeOrder({
        documentTypeId: 51,
        delivery_mode: null,
        shipping_flow_state: 'DELIVERED_STORE',
      }),
    );
    await expect(
      new SwitchToShippingFlowAction(delivered.prisma, delivered.audit).execute(
        'f8eb8791-f285-4007-afbb-c9b56a828c9f',
        { reason: 'Cambio a envío' },
      ),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('VoidDispatchAndRevertFlowAction — ADMIN-only BSale DC01 void + full snapshot', () => {
  it('forbids OPERATOR role with 403 ForbiddenException', async () => {
    const { prisma, audit } = makeDeps(
      makeOrder({ shipping_flow_state: 'DISPATCHED', shipping_dispatch_serial: 'DC01-5251' }),
    );
    const erp: any = { voidDocumentShipping: jest.fn() };
    await expect(
      new VoidDispatchAndRevertFlowAction(prisma, audit, erp).execute(
        'f8eb8791-f285-4007-afbb-c9b56a828c9f',
        { reason: 'Despachado por error en almacén' },
        { id: 'op1', role: 'Op' } as any,
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(erp.voidDocumentShipping).not.toHaveBeenCalled();
  });

  it('fails closed when BSale rejects DELETE /shippings/:id.json (does not touch DB)', async () => {
    const { prisma, audit } = makeDeps(
      makeOrder({ shipping_flow_state: 'DISPATCHED', shipping_dispatch_serial: 'DC01-5251' }),
    );
    const erp: any = {
      voidDocumentShipping: jest.fn().mockRejectedValue(new Error('BSALE_HTTP_ERROR: 500')),
    };
    await expect(
      new VoidDispatchAndRevertFlowAction(prisma, audit, erp).execute(
        'f8eb8791-f285-4007-afbb-c9b56a828c9f',
        { reason: 'Despachado por error en almacén' },
        { id: 'sa1', role: 'Sa' } as any,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('voids DC01 in BSale and reverts order with full audit snapshot for OWNER/SUPER_ADMIN', async () => {
    const { prisma, audit } = makeDeps(
      makeOrder({ shipping_flow_state: 'DISPATCHED', shipping_dispatch_serial: 'DC01-5251' }),
    );
    const erp: any = {
      voidDocumentShipping: jest
        .fn()
        .mockResolvedValue({ voidedShippingIds: [11987], alreadyVoided: false }),
    };

    const res = await new VoidDispatchAndRevertFlowAction(prisma, audit, erp).execute(
      'f8eb8791-f285-4007-afbb-c9b56a828c9f',
      { reason: 'Paquete nunca salió físicamente de tienda' },
      { id: 'ow1', role: 'Ow' } as any,
    );

    expect(res).toEqual({
      success: true,
      orderNumber: '#1795',
      previousFlowState: 'DISPATCHED',
      previousDispatchSerial: 'DC01-5251',
      voidedShippingIds: [11987],
      alreadyVoidedInBsale: false,
      shippingFlowState: null,
    });
    expect(erp.voidDocumentShipping).toHaveBeenCalledWith(20290, 'DC01-5251');
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'BSALE_DISPATCH_VOIDED_AND_REVERTED',
        payloadDiff: expect.objectContaining({
          voidedShippingIds: [11987],
          previousDispatchSerial: 'DC01-5251',
          previousSnapshot: expect.objectContaining({
            shippingDispatchSerial: 'DC01-5251',
            shippingGuideNumber: '109340922',
          }),
        }),
      }),
    );
  });
});
