import { NotFoundException } from '@nestjs/common';
import { FraudHoldUseCase } from './fraud-hold.use-case';

/**
 * Fase 2 (T4) — dual-write de `fraud-hold`: `fraud_hold*` se espeja a
 * `orders.is_fraud_held` / `orders.fraud_hold_meta` tras persistir.
 */
const ORDER_ID = '257a2a4d-f4c2-4723-88b6-69492f99f854';

const makeData = (order: { id: string; orderNumber: string } | null) =>
  ({
    findOrderRef: jest.fn().mockResolvedValue(order),
    applyFraudHold: jest.fn().mockResolvedValue(undefined),
    getFraudHold: jest.fn().mockResolvedValue({
      fraud_hold: true,
      fraud_hold_reason: 'Contracargo confirmado por el banco',
      fraud_hold_by: 'Samir (Dirección FUSE)',
      fraud_hold_at: new Date('2026-12-24T10:00:00.000Z'),
      fraud_hold_released_by: null,
      fraud_hold_released_at: null,
    }),
  }) as any;

const makeAudit = () => ({ write: jest.fn().mockResolvedValue(null) }) as any;

const makeDualWrite = () =>
  ({
    syncOrder: jest
      .fn()
      .mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'unchanged' }),
  }) as any;

const owner = { id: 'user-uuid-9', email: 'samir@fuseapprl.com', role: 'OWNER' } as any;

describe('FraudHoldUseCase — dual-write al espejo orders/order_shipments (Fase 2)', () => {
  it('retención persistida → syncOrder del espejo con el id del pedido', async () => {
    const data = makeData({ id: ORDER_ID, orderNumber: '#1731' });
    const audit = makeAudit();
    const dualWrite = makeDualWrite();
    const useCase = new FraudHoldUseCase(data, audit, dualWrite);

    const res = await useCase.execute(ORDER_ID, true, 'Contracargo confirmado por el banco', owner);

    expect(res.success).toBe(true);
    expect(data.applyFraudHold).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith(ORDER_ID);
  });

  it('liberación de retención también sincroniza el espejo', async () => {
    const data = makeData({ id: ORDER_ID, orderNumber: '#1731' });
    data.getFraudHold.mockResolvedValue({
      fraud_hold: false,
      fraud_hold_reason: null,
      fraud_hold_by: null,
      fraud_hold_at: null,
      fraud_hold_released_by: 'Samir (Dirección FUSE)',
      fraud_hold_released_at: new Date('2026-12-24T11:00:00.000Z'),
    });
    const dualWrite = makeDualWrite();
    const useCase = new FraudHoldUseCase(data, makeAudit(), dualWrite);

    await useCase.execute(ORDER_ID, false, undefined, owner);

    expect(data.applyFraudHold).toHaveBeenCalledWith(
      ORDER_ID,
      expect.objectContaining({ held: false }),
    );
    expect(dualWrite.syncOrder).toHaveBeenCalledWith(ORDER_ID);
  });

  it('pedido inexistente → 404 y SIN dual-write', async () => {
    const data = makeData(null);
    const dualWrite = makeDualWrite();
    const useCase = new FraudHoldUseCase(data, makeAudit(), dualWrite);

    await expect(useCase.execute(ORDER_ID, true, 'motivo', owner)).rejects.toThrow(
      NotFoundException,
    );

    expect(data.applyFraudHold).not.toHaveBeenCalled();
    expect(dualWrite.syncOrder).not.toHaveBeenCalled();
  });
});
