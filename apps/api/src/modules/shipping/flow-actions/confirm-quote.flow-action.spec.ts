import { BadRequestException } from '@nestjs/common';
import { ConfirmQuoteFlowAction } from './confirm-quote.flow-action';
import { argsOf, makeAudit, makeOrder, makePrisma, user } from './sales-flow-actions.harness';

/**
 * F5 hallazgo #2 — frontera de confianza de confirm-quote (T15).
 *
 * La tarifa la DERIVA el servidor desde `domain/courier-tariffs` (recojo →
 * S/ 0.00). El `tariffPen` que traiga el cliente solo se acepta si es la
 * tarifa oficial exacta o una tarifa oficial publicada del mismo
 * courier/bulto; un monto plano alterado se ignora y se persiste el valor
 * del servidor (nunca se confía en el dinero del cliente — precedente
 * resolve-review) y un rango que no es tarifa oficial se rechaza con
 * BadRequest. Sin `tariffPen` (el front ya no envía montos) se deriva.
 */
describe('ConfirmQuoteFlowAction — tarifa derivada en el servidor (F5 hallazgo #2)', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let audit: any;
  let action: ConfirmQuoteFlowAction;

  const shippingOrder = () =>
    makeOrder({
      id: 'uuid-#1727',
      orderNumber: '#1727',
      documentTypeId: 50,
      bsaleDocumentId: 65928,
    });

  beforeEach(() => {
    prisma = makePrisma(shippingOrder());
    audit = makeAudit();
    action = new ConfirmQuoteFlowAction(prisma, audit);
  });

  it('match válido: acepta y persiste la tarifa oficial exacta del courier/bulto/zona', async () => {
    const result = await action.execute(
      'uuid-#1727',
      {
        courier: 'olva',
        bulto: 'caja_xs',
        zona: 'lima',
        tariffPen: 'S/ 13.00 – 16.00',
        deliveryAddress: 'Av. Los Olivos 123, Lima',
      },
      user,
    );

    expect(result.quote).toEqual({
      bulto: 'caja_xs',
      zona: 'lima',
      tariffPen: 'S/ 13.00 – 16.00',
    });
    expect(argsOf(prisma.$executeRaw)).toEqual(
      expect.arrayContaining(['S/ 13.00 – 16.00']),
    );
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        payloadDiff: expect.objectContaining({ tariffPen: 'S/ 13.00 – 16.00' }),
      }),
    );
  });

  it('monto alterado: el valor plano del cliente se ignora y se persiste SIEMPRE la tarifa del servidor', async () => {
    const result = await action.execute(
      'uuid-#1727',
      {
        courier: 'shalom',
        bulto: 'caja_xs',
        zona: 'lima',
        tariffPen: 'S/ 1.00',
        deliveryAddress: 'Av. Los Olivos 123, Lima',
      },
      user,
    );

    expect(result.quote.tariffPen).toBe('S/ 12.00');
    expect(argsOf(prisma.$executeRaw)).toEqual(expect.arrayContaining(['S/ 12.00']));
    expect(argsOf(prisma.$executeRaw)).not.toEqual(expect.arrayContaining(['S/ 1.00']));
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        payloadDiff: expect.objectContaining({ tariffPen: 'S/ 12.00' }),
      }),
    );
  });

  it('rango no oficial rechazado: «S/ 13.00 – 18.00» (tarifa de Shalom) no vale en una cotización Olva ni para otro bulto de Shalom', async () => {
    await expect(
      action.execute(
        'uuid-#1727',
        {
          courier: 'olva',
          bulto: 'caja_xs',
          zona: 'lima',
          tariffPen: 'S/ 13.00 – 18.00',
          deliveryAddress: 'Av. Los Olivos 123, Lima',
        },
        user,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      action.execute(
        'uuid-#1727',
        {
          courier: 'shalom',
          bulto: 'caja_xs',
          zona: 'lima',
          tariffPen: 'S/ 13.00 – 18.00',
          deliveryAddress: 'Av. Los Olivos 123, Lima',
        },
        user,
      ),
    ).rejects.toThrow(BadRequestException);

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('sin tariffPen el servidor deriva la tarifa oficial de la tabla (el cliente ya no envía montos)', async () => {
    const result = await action.execute(
      'uuid-#1727',
      {
        courier: 'olva',
        bulto: 'caja_xs',
        zona: 'lima',
        deliveryAddress: 'Av. Los Olivos 123, Lima',
      },
      user,
    );

    expect(result.quote.tariffPen).toBe('S/ 13.00 – 16.00');
    expect(argsOf(prisma.$executeRaw)).toEqual(
      expect.arrayContaining(['S/ 13.00 – 16.00']),
    );
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        payloadDiff: expect.objectContaining({ tariffPen: 'S/ 13.00 – 16.00' }),
      }),
    );
  });

  it('recojo (doc 49) sin tariffPen deriva el flete S/ 0.00', async () => {
    prisma = makePrisma(makeOrder());
    action = new ConfirmQuoteFlowAction(prisma, audit);

    const result = await action.execute(
      'uuid-#1725',
      { courier: 'recojo', bulto: 'recojo', zona: 'lima' },
      user,
    );

    expect(result.quote.tariffPen).toBe('S/ 0.00');
    expect(argsOf(prisma.$executeRaw)).toEqual(expect.arrayContaining(['S/ 0.00']));
  });

  it('bulto sin tarifa oficial publicada para el courier → BadRequest y nada se persiste', async () => {
    await expect(
      action.execute(
        'uuid-#1727',
        {
          courier: 'olva',
          bulto: 'caja_m',
          zona: 'lima',
          tariffPen: 'S/ 18.00 – 25.00',
          deliveryAddress: 'Av. Los Olivos 123, Lima',
        },
        user,
      ),
    ).rejects.toThrow(BadRequestException);

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('paridad con el spec histórico: un rango OFICIAL del mismo courier/bulto se acepta aunque cruce zona', async () => {
    const result = await action.execute(
      'uuid-#1727',
      {
        courier: 'olva',
        bulto: 'caja_s',
        zona: 'provincia',
        tariffPen: 'S/ 18.00 – 22.00',
        deliveryAddress: 'Av. Los Olivos 123, Lima',
      },
      user,
    );

    expect(result.quote.tariffPen).toBe('S/ 18.00 – 22.00');
    expect(argsOf(prisma.$executeRaw)).toEqual(
      expect.arrayContaining(['S/ 18.00 – 22.00']),
    );
  });
});

describe('ConfirmQuoteFlowAction — dual-write al espejo orders/order_shipments (Fase 2)', () => {
  const makeDualWrite = () => ({
    syncOrder: jest
      .fn()
      .mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'updated' }),
  });

  const shippingOrder = () =>
    makeOrder({
      id: 'uuid-#1727',
      orderNumber: '#1727',
      documentTypeId: 50,
      bsaleDocumentId: 65928,
    });

  it('doble escritura: cotización en orders_journal + syncOrder del espejo', async () => {
    const prisma = makePrisma(shippingOrder());
    const audit: any = makeAudit();
    const dualWrite = makeDualWrite();
    const action = new ConfirmQuoteFlowAction(prisma, audit, dualWrite as any);

    const result = await action.execute(
      'uuid-#1727',
      { courier: 'olva', bulto: 'caja_xs', zona: 'lima', deliveryAddress: 'Av. Los Olivos 123, Lima' },
      user,
    );

    expect(result.success).toBe(true);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(argsOf(prisma.$executeRaw)).toEqual(
      expect.arrayContaining(['QUOTE_CONFIRMED', 'olva', 'caja_xs', 'lima']),
    );
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith('uuid-#1727');
  });

  it('validación fallida → sin escritura legada y SIN dual-write', async () => {
    const prisma = makePrisma(shippingOrder());
    const audit: any = makeAudit();
    const dualWrite = makeDualWrite();
    const action = new ConfirmQuoteFlowAction(prisma, audit, dualWrite as any);

    await expect(
      action.execute('uuid-#1727', { courier: 'olva', bulto: '', zona: 'lima' }, user),
    ).rejects.toThrow(BadRequestException);

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(dualWrite.syncOrder).not.toHaveBeenCalled();
  });
});
