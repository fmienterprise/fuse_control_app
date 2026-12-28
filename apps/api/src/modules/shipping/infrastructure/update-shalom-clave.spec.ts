import { BadGatewayException, BadRequestException, NotFoundException } from '@nestjs/common';
import { makeClaveController } from './shipping-tracking.harness';

describe('ShippingController — updateShalomClave (T29 / S25)', () => {
  const user = { id: 'u1', email: 'op@fuse.test', fullName: 'Operador', role: 'OPERATOR' } as any;

  const makeController = makeClaveController;

  it('rechaza clave distinta de 4 dígitos sin llamar a Shalom ni mutar la BD', async () => {
    const { controller, prisma, shalomPort } = makeController({
      id: 'uuid-1',
      orderNumber: '#1744',
      shipping_carrier: 'shalom',
      shipping_guide_number: '106612405',
      shipping_security_code: 'PTT7',
    });

    for (const bad of ['', '123', '12345', 'abcd']) {
      await expect(
        controller.updateShalomClave('#1744', user, { shalomClave: bad }),
      ).rejects.toThrow(BadRequestException);
    }
    expect(shalomPort.updatePickupCode).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('rechaza si el pedido no existe, no es Shalom o le falta guía/código', async () => {
    const missing = makeController(null);
    await expect(
      missing.controller.updateShalomClave('#9999', user, { shalomClave: '4827' }),
    ).rejects.toThrow(NotFoundException);

    const olva = makeController({
      id: 'uuid-2',
      orderNumber: '#1727',
      shipping_carrier: 'olva',
      shipping_guide_number: '46003610-26',
      shipping_security_code: null,
    });
    await expect(
      olva.controller.updateShalomClave('#1727', user, { shalomClave: '4827' }),
    ).rejects.toThrow(BadRequestException);

    const noCode = makeController({
      id: 'uuid-3',
      orderNumber: '#1745',
      shipping_carrier: 'shalom',
      shipping_guide_number: '106612405',
      shipping_security_code: null,
    });
    await expect(
      noCode.controller.updateShalomClave('#1745', user, { shalomClave: '4827' }),
    ).rejects.toThrow(BadRequestException);
    expect(noCode.shalomPort.updatePickupCode).not.toHaveBeenCalled();
    expect(noCode.prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('llama a shalomPort.updatePickupCode PRIMERO; si Shalom falla/false lanza error honesto y NO muta BD', async () => {
    const updateMock = jest.fn().mockResolvedValue(false);
    const { controller, prisma, shalomPort } = makeController(
      {
        id: 'uuid-1',
        orderNumber: '#1744',
        shipping_carrier: 'shalom',
        shipping_guide_number: '106612405',
        shipping_security_code: 'PTT7',
      },
      updateMock,
    );

    await expect(
      controller.updateShalomClave('#1744', user, { shalomClave: '4827' }),
    ).rejects.toThrow(BadGatewayException);

    expect(shalomPort.updatePickupCode).toHaveBeenCalledWith(
      '106612405',
      'PTT7',
      '4827',
      expect.objectContaining({ emissionDate: null, destinatarioDocument: null }),
    );
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('cuando Shalom confirma updatePickupCode=true actualiza shipping_shalom_clave en BD y devuelve la nueva clave', async () => {
    const callOrder: string[] = [];
    const updateMock = jest.fn(async () => {
      callOrder.push('shalom');
      return true;
    });
    const { controller, prisma, shalomPort } = makeController(
      {
        id: 'uuid-1',
        orderNumber: '#1744',
        shipping_carrier: 'shalom',
        shipping_guide_number: '106612405',
        shipping_security_code: 'PTT7',
      },
      updateMock,
    );
    // Contract §4.2: la persistencia es 100% tipada — el satélite del doble
    // registra el «db» (antes el UPDATE SQL legado).
    prisma.orderShipment.upsert.mockImplementation(async () => {
      callOrder.push('db');
      return {};
    });

    const res = await controller.updateShalomClave('#1744', user, { shalomClave: '4827' });

    expect(callOrder).toEqual(['shalom', 'db']);
    expect(shalomPort.updatePickupCode).toHaveBeenCalledWith(
      '106612405',
      'PTT7',
      '4827',
      expect.objectContaining({ emissionDate: null, destinatarioDocument: null }),
    );
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          pickupPin: '4827',
          courierVerificationCode: 'PTT7',
        }),
      }),
    );
    expect(res).toMatchObject({
      success: true,
      guideNumber: '106612405',
      carrier: 'shalom',
      shalomClave: '4827',
    });
  });
});
