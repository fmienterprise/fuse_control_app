import { ForbiddenException, BadRequestException } from '@nestjs/common';
import { VoidDispatchAndRevertFlowAction } from './void-dispatch-and-revert.flow-action';

/**
 * void-dispatch-and-revert: anula DC01 en BSale y revierte orders_journal en
 * una sola operación; guard de rol (403) y fail-closed cuando BSale rechaza
 * la anulación (400, sin escribir nada).
 * (Fase 4: el dual-write al espejo fue retirado con la feature.)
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
  return { prisma, audit, erp };
};

describe('VoidDispatchAndRevertFlowAction — anula DC01 y revierte el flujo (fail-closed)', () => {
  it('anula DC01 en BSale y revierte orders_journal dentro de la transacción', async () => {
    const { prisma, audit, erp } = makeDeps(makeOrder());
    const action = new VoidDispatchAndRevertFlowAction(prisma, audit, erp);

    const res = await action.execute(
      ORDER_ID,
      { reason: 'Paquete nunca salió físicamente de tienda' },
      { id: 'ow1', role: 'Ow' } as any,
    );

    expect(res.success).toBe(true);
    expect(erp.voidDocumentShipping).toHaveBeenCalledTimes(1);
    const updateSql = prisma.$executeRaw.mock.calls[0][0].join('?');
    expect(updateSql).toContain('UPDATE orders_journal');
  });

  it('rol no autorizado (OPERATOR) → 403 sin llamar a BSale ni escribir nada', async () => {
    const { prisma, audit, erp } = makeDeps(makeOrder());
    const action = new VoidDispatchAndRevertFlowAction(prisma, audit, erp);

    await expect(
      action.execute(ORDER_ID, { reason: 'Despachado por error en almacén' }, {
        id: 'op1',
        role: 'Op',
      } as any),
    ).rejects.toThrow(ForbiddenException);

    expect(erp.voidDocumentShipping).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('BSale rechaza la anulación → 400 fail-closed sin escribir nada', async () => {
    const { prisma, audit } = makeDeps(makeOrder());
    const erp: any = {
      voidDocumentShipping: jest.fn().mockRejectedValue(new Error('BSALE_HTTP_ERROR: 500')),
    };
    const action = new VoidDispatchAndRevertFlowAction(prisma, audit, erp);

    await expect(
      action.execute(ORDER_ID, { reason: 'Despachado por error en almacén' }, {
        id: 'sa1',
        role: 'Sa',
      } as any),
    ).rejects.toThrow(BadRequestException);

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });
});
