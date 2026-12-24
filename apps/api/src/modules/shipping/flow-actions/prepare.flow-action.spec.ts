import { BadRequestException } from '@nestjs/common';
import { PrepareFlowAction } from './prepare.flow-action';
import {
  argsOf,
  makeAudit,
  makeOrder,
  makePrisma,
  sqlOf,
  user,
} from './sales-flow-actions.harness';

/**
 * Fase 2 (T4) — prepare escribe en orders_journal Y en el espejo
 * orders/order_shipments (dual-write). Las aserciones existentes del flujo
 * (sales-flow-actions.spec) siguen intactas: el servicio es opcional.
 */

const makeDualWrite = () => ({
  syncOrder: jest.fn().mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'updated' }),
});

describe('PrepareFlowAction — dual-write al espejo orders/order_shipments', () => {
  it('doble escritura: persiste responsibleName/responsibleAt + flow state en el legado y sincroniza el espejo', async () => {
    const prisma = makePrisma(makeOrder());
    const audit: any = makeAudit();
    const dualWrite = makeDualWrite();
    const action = new PrepareFlowAction(prisma, audit, undefined, dualWrite as any);

    const result = await action.execute('uuid-#1725', { preparedByName: 'Ana Torres' }, user);

    expect(result.success).toBe(true);
    expect(result.responsibleName).toBe('Ana Torres');
    // Escritura legada intacta (columnas AÑADIDAS con SQL plano).
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(sqlOf(prisma.$executeRaw)).toContain('responsibleName');
    expect(argsOf(prisma.$executeRaw)).toEqual(expect.arrayContaining(['Ana Torres', 'PREPARED']));
    // Espejo sincronizado con el id del journal.
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith('uuid-#1725');
  });

  it('validación fallida (sin responsable) → 400 y SIN dual-write', async () => {
    const prisma = makePrisma(makeOrder());
    const audit: any = makeAudit();
    const dualWrite = makeDualWrite();
    const action = new PrepareFlowAction(prisma, audit, undefined, dualWrite as any);

    await expect(action.execute('uuid-#1725', { preparedByName: '  ' }, user)).rejects.toThrow(
      BadRequestException,
    );
    expect(dualWrite.syncOrder).not.toHaveBeenCalled();
  });
});
