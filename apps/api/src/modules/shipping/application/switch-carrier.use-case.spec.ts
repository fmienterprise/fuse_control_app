import { BadRequestException, NotFoundException } from '@nestjs/common';
import { SwitchCarrierUseCase } from './switch-carrier.use-case';

/**
 * Fase 2 (T4) — dual-write de `switch-carrier`: `shipping_carrier` se espeja a
 * `order_shipments.carrier` tras persistir el cambio.
 */
const ORDER_ID = '257a2a4d-f4c2-4723-88b6-69492f99f854';

const makeData = (order: Record<string, any> | null) =>
  ({
    findCarrierSwitchRow: jest.fn().mockResolvedValue(order),
    setShippingCarrier: jest.fn().mockResolvedValue(undefined),
  }) as any;

const pendingOrder = (overrides: Record<string, any> = {}) => ({
  id: ORDER_ID,
  orderNumber: '#1731',
  documentTypeId: 50,
  shipping_carrier: null,
  shipping_guide_number: null,
  delivery_mode: null,
  ...overrides,
});

const makeAudit = () => ({ write: jest.fn().mockResolvedValue(null) }) as any;

const makeDualWrite = () =>
  ({
    syncOrder: jest
      .fn()
      .mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'updated' }),
  }) as any;

const admin = { id: 'user-1', role: 'ADMIN', email: 'samir@fuseapprl.com' } as any;

describe('SwitchCarrierUseCase — dual-write al espejo orders/order_shipments (Fase 2)', () => {
  it('cambio de courier persistido → syncOrder del espejo con el id del pedido', async () => {
    const data = makeData(pendingOrder());
    const dualWrite = makeDualWrite();
    const useCase = new SwitchCarrierUseCase(data, makeAudit(), dualWrite);

    const res = await useCase.execute(ORDER_ID, 'olva', admin);

    expect(res.carrier).toBe('olva');
    expect(data.setShippingCarrier).toHaveBeenCalledWith(ORDER_ID, 'olva');
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith(ORDER_ID);
  });

  it('carrier inválido → 400 y SIN dual-write (nunca se escribe nada)', async () => {
    const data = makeData(pendingOrder());
    const dualWrite = makeDualWrite();
    const useCase = new SwitchCarrierUseCase(data, makeAudit(), dualWrite);

    await expect(useCase.execute(ORDER_ID, 'no-existe', admin)).rejects.toThrow(
      BadRequestException,
    );

    expect(data.setShippingCarrier).not.toHaveBeenCalled();
    expect(dualWrite.syncOrder).not.toHaveBeenCalled();
  });

  it('pedido inexistente → 404 y SIN dual-write', async () => {
    const data = makeData(null);
    const dualWrite = makeDualWrite();
    const useCase = new SwitchCarrierUseCase(data, makeAudit(), dualWrite);

    await expect(useCase.execute(ORDER_ID, 'olva', admin)).rejects.toThrow(NotFoundException);

    expect(dualWrite.syncOrder).not.toHaveBeenCalled();
  });
});
