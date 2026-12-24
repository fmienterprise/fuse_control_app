import { RegisterGuideFlowAction } from './register-guide.flow-action';
import {
  applySenderEnv,
  buildOrders,
  clearSenderEnv,
  makePrisma,
} from './guide-flow-actions.harness';

/**
 * Fase 2 (T4) — register-guide escribe shipping_* en orders_journal
 * (persistGuideRecord) Y sincroniza el espejo orders/order_shipments
 * (dual-write). Sin servicio inyectado el flujo queda idéntico
 * (guide-flow-actions.register.spec intacto).
 */

beforeEach(() => applySenderEnv());
afterEach(() => clearSenderEnv());

const user = { id: 'user-uuid-9', email: 'samir@fuseapprl.com', fullName: 'Samir', role: 'ADMIN' } as any;

const makeDualWrite = () => ({
  syncOrder: jest
    .fn()
    .mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'updated' }),
});

describe('RegisterGuideFlowAction — dual-write al espejo orders/order_shipments (Fase 2)', () => {
  it('doble escritura: guía+PIN persistidos en el legado + syncOrder del espejo', async () => {
    const prisma = makePrisma(buildOrders());
    const audit: any = { write: jest.fn().mockResolvedValue({}) };
    const dualWrite = makeDualWrite();
    const action = new RegisterGuideFlowAction(prisma as any, audit, dualWrite as any);

    const result = await action.execute(
      '#1731',
      {
        guideNumber: '103149077',
        securityCode: 'HC7N',
        shalomClave: '4827',
        documentUrl: 'https://fileserver.shalomcontrol.com/rotulo/x.pdf',
      },
      user,
    );

    expect(result.success).toBe(true);
    expect(result.guideNumber).toBe('103149077');
    // Escritura legada intacta (una sola sentencia sobre orders_journal).
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const sql = prisma.$executeRaw.mock.calls[0][0].join('?');
    expect(sql).toContain('shipping_guide_number');
    expect(prisma.$executeRaw.mock.calls[0].slice(1)).toEqual(
      expect.arrayContaining(['shalom', '103149077', 'HC7N', '4827', 'manual_operator']),
    );
    // Espejo sincronizado con el id del journal.
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith('uuid-#1731');
  });

  it('validación fallida (sin guideNumber) → 400 y SIN dual-write', async () => {
    const prisma = makePrisma(buildOrders());
    const audit: any = { write: jest.fn().mockResolvedValue({}) };
    const dualWrite = makeDualWrite();
    const action = new RegisterGuideFlowAction(prisma as any, audit, dualWrite as any);

    await expect(action.execute('#1731', { guideNumber: '' }, user)).rejects.toThrow(
      'guideNumber es obligatorio',
    );
    expect(dualWrite.syncOrder).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });
});
