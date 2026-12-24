import { BadGatewayException, BadRequestException, NotFoundException } from '@nestjs/common';
import { UpdateShalomClaveUseCase } from './update-shalom-clave.use-case';

/**
 * Fase 2 (T4) — dual-write de `update-shalom-clave`: `shipping_shalom_clave`
 * se espeja a `order_shipments.pickup_pin` tras persistir la clave.
 */
const ORDER_ID = '257a2a4d-f4c2-4723-88b6-69492f99f854';
const ORDER_NUMBER = '#1731';

const makeData = (order: Record<string, any> | null) =>
  ({
    findClaveOrder: jest.fn().mockResolvedValue(order),
    setShalomClave: jest.fn().mockResolvedValue(undefined),
  }) as any;

const shalomOrder = (overrides: Record<string, any> = {}) => ({
  id: ORDER_ID,
  orderNumber: ORDER_NUMBER,
  shipping_carrier: 'shalom',
  shipping_guide_number: '109340922',
  shipping_security_code: 'HNK9',
  shipping_emitted_at: null,
  customerDniRuc: '72188944',
  customer_phone: '999888777',
  delivery_branch_id: '161',
  ...overrides,
});

const makeSettings = () =>
  ({
    senderDocument: jest.fn().mockReturnValue('20123456789'),
    senderPhone: jest.fn().mockReturnValue('999000111'),
  }) as any;

const makeAudit = () => ({ write: jest.fn().mockResolvedValue(null) }) as any;

const makeDualWrite = () =>
  ({
    syncOrder: jest
      .fn()
      .mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'updated' }),
  }) as any;

const makeShalomPort = (updated = true) =>
  ({
    getProductCatalog: jest.fn().mockResolvedValue({ success: true, products: [] }),
    getAgencyRestrictions: jest.fn().mockResolvedValue(null),
    updatePickupCode: jest.fn().mockResolvedValue(updated),
  }) as any;

const user = { id: 'user-1', role: 'ADMIN', email: 'samir@fuseapprl.com' } as any;

describe('UpdateShalomClaveUseCase — dual-write al espejo orders/order_shipments (Fase 2)', () => {
  it('clave actualizada en Shalom y FUSE → syncOrder del espejo con el id del pedido', async () => {
    const data = makeData(shalomOrder());
    const dualWrite = makeDualWrite();
    const useCase = new UpdateShalomClaveUseCase(
      data,
      makeShalomPort(),
      makeSettings(),
      makeAudit(),
      dualWrite,
    );

    const res = await useCase.execute(ORDER_NUMBER, '4829', user);

    expect(res.success).toBe(true);
    expect(data.setShalomClave).toHaveBeenCalledWith(ORDER_ID, '4829');
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith(ORDER_ID);
  });

  it('Shalom no confirma el cambio → error SIN persistir y SIN dual-write', async () => {
    const data = makeData(shalomOrder());
    const dualWrite = makeDualWrite();
    const useCase = new UpdateShalomClaveUseCase(
      data,
      makeShalomPort(false),
      makeSettings(),
      makeAudit(),
      dualWrite,
    );

    await expect(useCase.execute(ORDER_NUMBER, '4829', user)).rejects.toThrow(BadGatewayException);

    expect(data.setShalomClave).not.toHaveBeenCalled();
    expect(dualWrite.syncOrder).not.toHaveBeenCalled();
  });

  it('formato de clave inválido → 400 y SIN dual-write', async () => {
    const data = makeData(shalomOrder());
    const dualWrite = makeDualWrite();
    const useCase = new UpdateShalomClaveUseCase(
      data,
      makeShalomPort(),
      makeSettings(),
      makeAudit(),
      dualWrite,
    );

    await expect(useCase.execute(ORDER_NUMBER, '48', user)).rejects.toThrow(BadRequestException);

    expect(dualWrite.syncOrder).not.toHaveBeenCalled();
  });

  it('pedido inexistente → 404 y SIN dual-write', async () => {
    const data = makeData(null);
    const dualWrite = makeDualWrite();
    const useCase = new UpdateShalomClaveUseCase(
      data,
      makeShalomPort(),
      makeSettings(),
      makeAudit(),
      dualWrite,
    );

    await expect(useCase.execute(ORDER_NUMBER, '4829', user)).rejects.toThrow(NotFoundException);

    expect(dualWrite.syncOrder).not.toHaveBeenCalled();
  });
});
