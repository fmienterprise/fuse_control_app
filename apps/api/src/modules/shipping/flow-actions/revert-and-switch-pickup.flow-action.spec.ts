import { BadRequestException, NotFoundException } from '@nestjs/common';
import { RevertFlowAction } from './revert-flow.flow-action';
import { SwitchToPickupFlowAction } from './switch-to-pickup.flow-action';
import { DeliverStoreFlowAction } from './deliver-store.flow-action';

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
  shipping_dispatch_serial: null,
  delivery_mode: 'courier_branch',
  responsibleName: 'FERNANDO',
  ...overrides,
});

const makeDeps = (order: any, executeRows = 1) => {
  const prisma: any = {
    $queryRaw: jest.fn().mockResolvedValue(order ? [order] : []),
    $executeRaw: jest.fn().mockResolvedValue(executeRows),
    deliveryEvidence: { count: jest.fn().mockResolvedValue(1) },
  };
  const audit: any = { write: jest.fn().mockResolvedValue(undefined) };
  return { prisma, audit };
};

describe('RevertFlowAction — POST /api/sales/orders/:orderId/revert-flow', () => {
  it('reverts PREPARED shipping order to pre-quote phase and writes audit log', async () => {
    const { prisma, audit } = makeDeps(makeOrder());
    const action = new RevertFlowAction(prisma, audit);

    const res = await action.execute(
      'f8eb8791-f285-4007-afbb-c9b56a828c9f',
      { reason: 'Rótulo Shalom vencido' },
      { id: 'u1', role: 'ADMIN' } as any,
    );

    expect(res).toEqual({
      success: true,
      orderNumber: '#1795',
      previousFlowState: 'PREPARED',
      previousGuideNumber: '109340922',
      shippingFlowState: null,
      deliveryMode: 'courier_branch',
    });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'SHIPPING_FLOW_REVERTED',
        targetRef: 'f8eb8791-f285-4007-afbb-c9b56a828c9f',
        payloadDiff: expect.objectContaining({
          previousFlowState: 'PREPARED',
          previousGuideNumber: '109340922',
          reason: 'Rótulo Shalom vencido',
        }),
      }),
    );
  });

  it('allows restoreShipping=true on an operationally switched store_pickup order even from phase 1', async () => {
    const { prisma, audit } = makeDeps(
      makeOrder({
        documentTypeId: 45,
        shipping_flow_state: null,
        shipping_carrier: 'recojo',
        shipping_guide_number: null,
        delivery_mode: 'store_pickup',
      }),
    );
    const action = new RevertFlowAction(prisma, audit);

    const res = await action.execute(
      'f8eb8791-f285-4007-afbb-c9b56a828c9f',
      { reason: 'Cliente volvió a pedir envío por Olva', restoreShipping: true },
    );

    expect(res.success).toBe(true);
    expect(res.deliveryMode).toBeNull();
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'SHIPPING_FLOW_REVERTED',
        payloadDiff: expect.objectContaining({
          restoreShipping: true,
          previousDeliveryMode: 'store_pickup',
          nextDeliveryMode: null,
        }),
      }),
    );
  });

  it('rejects DISPATCHED orders (already crossed with BSale)', async () => {
    const { prisma, audit } = makeDeps(makeOrder({ shipping_flow_state: 'DISPATCHED' }));
    const action = new RevertFlowAction(prisma, audit);

    await expect(
      action.execute('f8eb8791-f285-4007-afbb-c9b56a828c9f', { reason: 'Cambio de dirección' }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('rejects orders that already have a BSale dispatch serial (DC01)', async () => {
    const { prisma, audit } = makeDeps(
      makeOrder({ shipping_flow_state: 'PREPARED', shipping_dispatch_serial: 'DC01-5251' }),
    );
    const action = new RevertFlowAction(prisma, audit);

    await expect(
      action.execute('f8eb8791-f285-4007-afbb-c9b56a828c9f', { reason: 'Cambio de dirección' }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('rejects voided orders, initial-phase orders, missing/short reasons, and unknown IDs', async () => {
    const voided = makeDeps(makeOrder({ state: 'FAILED', errorCode: 'BSALE_VOIDED' }));
    await expect(
      new RevertFlowAction(voided.prisma, voided.audit).execute('f8eb8791-f285-4007-afbb-c9b56a828c9f', {
        reason: 'Motivo válido',
      }),
    ).rejects.toThrow(BadRequestException);

    const initial = makeDeps(makeOrder({ shipping_flow_state: null }));
    await expect(
      new RevertFlowAction(initial.prisma, initial.audit).execute('f8eb8791-f285-4007-afbb-c9b56a828c9f', {
        reason: 'Motivo válido',
      }),
    ).rejects.toThrow(BadRequestException);

    const shortReason = makeDeps(makeOrder());
    await expect(
      new RevertFlowAction(shortReason.prisma, shortReason.audit).execute(
        'f8eb8791-f285-4007-afbb-c9b56a828c9f',
        { reason: 'abc' },
      ),
    ).rejects.toThrow(BadRequestException);

    const missing = makeDeps(null);
    await expect(
      new RevertFlowAction(missing.prisma, missing.audit).execute('f8eb8791-f285-4007-afbb-c9b56a828c9f', {
        reason: 'Motivo válido',
      }),
    ).rejects.toThrow(NotFoundException);
  });
});

describe('SwitchToPickupFlowAction — POST /api/sales/orders/:orderId/switch-to-pickup', () => {
  it('switches a pre-dispatch BSale Redes shipping order (doc 45, e.g. TK05-2026) to store_pickup', async () => {
    const { prisma, audit } = makeDeps(
      makeOrder({
        orderNumber: 'TK05-2026',
        bsaleSerialNumber: 'TK05-2026',
        documentTypeId: 45,
        shipping_flow_state: 'PREPARED',
        shipping_carrier: 'olva',
        shipping_guide_number: '3506983',
        delivery_mode: 'home_delivery',
      }),
    );
    const action = new SwitchToPickupFlowAction(prisma, audit);

    const res = await action.execute(
      'f8eb8791-f285-4007-afbb-c9b56a828c9f',
      { reason: 'Cliente ya no quiere envío Olva, recogerá en tienda' },
      { id: 'u2', role: 'ADMIN' } as any,
    );

    expect(res).toEqual({
      success: true,
      orderNumber: 'TK05-2026',
      deliveryMode: 'store_pickup',
      shippingFlowState: null,
      previousGuideNumber: '3506983',
    });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'DELIVERY_MODE_CHANGED_TO_PICKUP',
        payloadDiff: expect.objectContaining({
          documentTypeId: 45,
          previousGuideNumber: '3506983',
        }),
      }),
    );
  });

  it('rejects already-pickup, dispatched, voided, and short-reason requests', async () => {
    const rt = makeDeps(makeOrder({ documentTypeId: 49 }));
    await expect(
      new SwitchToPickupFlowAction(rt.prisma, rt.audit).execute('f8eb8791-f285-4007-afbb-c9b56a828c9f', {
        reason: 'Motivo válido',
      }),
    ).rejects.toThrow(BadRequestException);

    const alreadySwitched = makeDeps(makeOrder({ delivery_mode: 'store_pickup' }));
    await expect(
      new SwitchToPickupFlowAction(alreadySwitched.prisma, alreadySwitched.audit).execute(
        'f8eb8791-f285-4007-afbb-c9b56a828c9f',
        { reason: 'Motivo válido' },
      ),
    ).rejects.toThrow(BadRequestException);

    const dispatched = makeDeps(makeOrder({ shipping_flow_state: 'DISPATCHED' }));
    await expect(
      new SwitchToPickupFlowAction(dispatched.prisma, dispatched.audit).execute(
        'f8eb8791-f285-4007-afbb-c9b56a828c9f',
        { reason: 'Motivo válido' },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('DeliverStoreFlowAction accepts a doc 45 shipping order switched to delivery_mode=store_pickup', async () => {
    const { prisma, audit } = makeDeps(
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
    const deliver = new DeliverStoreFlowAction(prisma, audit, erp);

    const res = await deliver.execute(
      'f8eb8791-f285-4007-afbb-c9b56a828c9f',
      { dniVerified: true, confirmed: true },
      { id: 'u2', role: 'ADMIN' } as any,
    );

    expect(res.success).toBe(true);
    expect(res.shippingFlowState).toBe('DELIVERED_STORE');
    expect(erp.createDocumentShipping).toHaveBeenCalledWith(
      expect.objectContaining({ bsaleDocumentId: 20290 }),
    );
  });
});
