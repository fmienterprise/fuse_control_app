import { ForbiddenException, BadRequestException } from '@nestjs/common';
import { VoidDispatchAndRevertFlowAction } from './void-dispatch-and-revert.flow-action';

/**
 * Fase 2 (T4) — dual-write de `void-dispatch-and-revert`: al revertir el flujo
 * el espejo orders/order_shipments debe quedar sincronizado dentro del MISMO
 * tx que escribe `orders_journal` (patrón de revert-flow.flow-action.ts).
 */
const ORDER_ID = 'f8eb8791-f285-4007-afbb-c9b56a828c9f';

const makeOrder = (overrides: Record<string, any> = {}) => ({
  id: ORDER_ID,
  orderNumber: '#1795',
  bsaleSerialNumber: 'TK08-1100',
  documentTypeId: 50,
  bsaleDocumentId: 20290,
  state: 'COMPLETED',
  errorCode: null,
  shipping_flow_state: 'DISPATCHED',
  shipping_carrier: 'shalom',
  shipping_guide_number: '109340922',
  shipping_security_code: 'HNK9',
  shipping_shalom_clave: '2212',
  shipping_document_url: 'shipping-docs/guia/4f2c.pdf',
  shipping_emitted_at: new Date('2026-12-21T22:50:54.662Z'),
  shipping_emission_source: 'shalom_pro',
  shipping_ose_id: 'ose-1',
  shipping_dispatch_serial: 'DC01-5251',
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

const makeDeps = (order: any, withTransaction = true) => {
  const prisma: any = {
    $queryRaw: jest.fn().mockResolvedValue(order ? [order] : []),
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  if (withTransaction) {
    prisma.$transaction = jest.fn(async (cb: (tx: any) => Promise<any>) => cb(prisma));
  }
  const audit: any = { write: jest.fn().mockResolvedValue(undefined) };
  const erp: any = {
    voidDocumentShipping: jest
      .fn()
      .mockResolvedValue({ voidedShippingIds: [11987], alreadyVoided: false }),
  };
  const dualWrite: any = {
    syncOrder: jest
      .fn()
      .mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'cleared' }),
  };
  return { prisma, audit, erp, dualWrite };
};

describe('VoidDispatchAndRevertFlowAction — dual-write al espejo orders/order_shipments (Fase 2)', () => {
  it('doble escritura: anula DC01 + revierte orders_journal y sincroniza el espejo', async () => {
    const { prisma, audit, erp, dualWrite } = makeDeps(makeOrder());
    const action = new VoidDispatchAndRevertFlowAction(prisma, audit, erp, dualWrite);

    const res = await action.execute(
      ORDER_ID,
      { reason: 'Paquete nunca salió físicamente de tienda' },
      { id: 'ow1', role: 'Ow' } as any,
    );

    expect(res.success).toBe(true);
    const updateSql = prisma.$executeRaw.mock.calls[0][0].join('?');
    expect(updateSql).toContain('UPDATE orders_journal');
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder.mock.calls[0][0]).toBe(ORDER_ID);
    // Corre dentro del mismo tx que escribe el legado.
    expect(dualWrite.syncOrder.mock.calls[0][1]).toBe(prisma);
  });

  it('rol no autorizado (OPERATOR) → 403 y SIN dual-write', async () => {
    const { prisma, audit, erp, dualWrite } = makeDeps(makeOrder());
    const action = new VoidDispatchAndRevertFlowAction(prisma, audit, erp, dualWrite);

    await expect(
      action.execute(ORDER_ID, { reason: 'Despachado por error en almacén' }, {
        id: 'op1',
        role: 'Op',
      } as any),
    ).rejects.toThrow(ForbiddenException);

    expect(dualWrite.syncOrder).not.toHaveBeenCalled();
  });

  it('BSale rechaza la anulación → 400 fail-closed y SIN dual-write', async () => {
    const { prisma, audit, dualWrite } = makeDeps(makeOrder());
    const erp: any = {
      voidDocumentShipping: jest.fn().mockRejectedValue(new Error('BSALE_HTTP_ERROR: 500')),
    };
    const action = new VoidDispatchAndRevertFlowAction(prisma, audit, erp, dualWrite);

    await expect(
      action.execute(ORDER_ID, { reason: 'Despachado por error en almacén' }, {
        id: 'sa1',
        role: 'Sa',
      } as any),
    ).rejects.toThrow(BadRequestException);

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(dualWrite.syncOrder).not.toHaveBeenCalled();
  });
});
