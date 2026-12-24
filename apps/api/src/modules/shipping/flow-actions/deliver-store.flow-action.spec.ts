import { BadRequestException } from '@nestjs/common';
import { DeliverStoreFlowAction } from './deliver-store.flow-action';
import {
  argsOf,
  makeAudit,
  makeOrder,
  makePrisma,
  sqlOf,
  user,
} from './sales-flow-actions.harness';

/**
 * Fase 2 (T4) — deliver-store escribe shipping_flow_state en orders_journal
 * Y sincroniza el espejo orders/order_shipments (dual-write).
 */

const makeDualWrite = () => ({
  syncOrder: jest.fn().mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'updated' }),
});

describe('DeliverStoreFlowAction — dual-write al espejo orders/order_shipments', () => {
  it('doble escritura: DELIVERED_STORE en el legado + syncOrder del espejo', async () => {
    const prisma = makePrisma(makeOrder({ documentTypeId: 49 }));
    const audit: any = makeAudit();
    const dualWrite = makeDualWrite();
    const action = new DeliverStoreFlowAction(prisma, audit, undefined, dualWrite as any);

    const result = await action.execute(
      'uuid-#1725',
      { dniVerified: true, confirmed: true },
      user,
    );

    expect(result.success).toBe(true);
    expect(result.shippingFlowState).toBe('DELIVERED_STORE');
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(sqlOf(prisma.$executeRaw)).toContain('shipping_flow_state');
    expect(argsOf(prisma.$executeRaw)).toEqual(expect.arrayContaining(['DELIVERED_STORE']));
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith('uuid-#1725');
  });

  it('validación fallida (sin checkbox DNI) → 400 y SIN dual-write', async () => {
    const prisma = makePrisma(makeOrder({ documentTypeId: 49 }));
    const audit: any = makeAudit();
    const dualWrite = makeDualWrite();
    const action = new DeliverStoreFlowAction(prisma, audit, undefined, dualWrite as any);

    await expect(
      action.execute('uuid-#1725', { dniVerified: false, confirmed: true }, user),
    ).rejects.toThrow(BadRequestException);
    expect(dualWrite.syncOrder).not.toHaveBeenCalled();
  });
});
