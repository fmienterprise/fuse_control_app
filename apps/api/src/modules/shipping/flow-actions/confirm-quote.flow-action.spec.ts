import { BadRequestException } from '@nestjs/common';
import { ConfirmQuoteFlowAction } from './confirm-quote.flow-action';
import { makeAudit, makeOrder, makePrisma, user } from './sales-flow-actions.harness';

/** Sentencias legadas ejecutadas por la ruta (para el guard §4.2). */
const legacySqlOf = (prisma: any): string =>
  prisma.$executeRaw.mock.calls.map((c: any[]) => c[0].join('?')).join('\n');

/** Tarifa persistida en el satélite tipado (§4.2 — la escritura es tipada). */
const typedTariffOf = (prisma: any): any =>
  prisma.orderShipment.upsert.mock.calls.map((c: any) => c[0].create?.quote?.tariffPen);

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
    // Contract §4.2: la cotización ya no se escribe en columnas dropeadas.
    expect(legacySqlOf(prisma)).not.toMatch(/quote_tariff_pen|shipping_carrier/);
    // Fase 4: el satélite tipado recibe los MISMOS hechos de la cotización.
    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          flowState: 'QUOTE_CONFIRMED',
          carrier: 'olva',
          quote: expect.objectContaining({
            bulto: 'caja_xs',
            zona: 'lima',
            tariffPen: 'S/ 13.00 – 16.00',
          }),
          destination: expect.objectContaining({
            address: 'Av. Los Olivos 123, Lima',
          }),
        }),
      }),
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
    expect(typedTariffOf(prisma)).toContain('S/ 12.00');
    expect(typedTariffOf(prisma)).not.toContain('S/ 1.00');
    expect(legacySqlOf(prisma)).not.toMatch(/quote_tariff_pen/);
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
    expect(prisma.orderShipment.upsert).not.toHaveBeenCalled();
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
    expect(typedTariffOf(prisma)).toContain('S/ 13.00 – 16.00');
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
    expect(typedTariffOf(prisma)).toContain('S/ 0.00');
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
    expect(prisma.orderShipment.upsert).not.toHaveBeenCalled();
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
    expect(typedTariffOf(prisma)).toContain('S/ 18.00 – 22.00');
  });

  it('espejo tipado: la sucursal Olva (courier_branch) llega a destination.branch con la MISMA oficina', async () => {
    const result = await action.execute(
      'uuid-#1727',
      {
        courier: 'olva',
        bulto: 'caja_xs',
        zona: 'lima',
        deliveryAddress: 'Av. Los Olivos 123',
        olvaDeliveryType: 'O',
        olvaOfficeId: '161',
        olvaOfficeName: 'CHANCAY',
        olvaOfficeAddress: 'PROL SAN MARTIN 403',
      },
      user,
    );

    expect(result.success).toBe(true);
    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          deliveryMode: 'courier_branch',
          carrier: 'olva',
          quote: expect.objectContaining({ courier: 'olva', bulto: 'caja_xs' }),
          destination: expect.objectContaining({
            address: 'Av. Los Olivos 123',
            branch: expect.objectContaining({
              id: '161',
              name: 'CHANCAY',
              address: 'PROL SAN MARTIN 403',
              found: false,
            }),
          }),
        }),
      }),
    );
  });
});

/**
 * Auditoría L17 hallazgo HIGH #1 — el alcance Lima/Callao de Olva se impone
 * en el SERVIDOR: con `zona='lima'` (método 453 o sin método) una orden con
 * destino fuera de Lima/Callao no puede confirmar su cotización Olva (400
 * honesto, nada persistido). Método 454, zona `provincia` y pedidos sin
 * evidencia de destino conservan la cobertura nacional de siempre.
 */
describe('ConfirmQuoteFlowAction — alcance Olva Lima/Callao en el servidor (L17 HIGH #1)', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let audit: any;
  let action: ConfirmQuoteFlowAction;

  const shippingOrder = (over: Record<string, any> = {}) =>
    makeOrder({
      id: 'uuid-#1728',
      orderNumber: '#1728',
      documentTypeId: 50,
      bsaleDocumentId: 65929,
      ...over,
    });

  beforeEach(() => {
    prisma = makePrisma(shippingOrder());
    audit = makeAudit();
    action = new ConfirmQuoteFlowAction(prisma, audit);
  });

  const confirm = (body: Record<string, any>) =>
    action.execute(
      'uuid-#1728',
      { deliveryAddress: 'Av. Los Olivos 123, Lima', ...body },
      user,
    );

  it('zona=lima + destino del pedido FUERA de Lima/Callao → 400 y nada se persiste', async () => {
    prisma = makePrisma(
      shippingOrder({
        customer_address: 'Av. Los Olivos 123',
        customer_district: 'HUARAL',
        customer_province: 'HUARAL',
      }),
    );
    action = new ConfirmQuoteFlowAction(prisma, audit);

    await expect(
      confirm({ courier: 'olva', bulto: 'caja_xs', zona: 'lima' }),
    ).rejects.toThrow(/OLVA_SCOPE_LIMA_CALLAO/);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.orderShipment.upsert).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('zona=lima + destino del pedido EN cobertura (Lima Metropolitana) → confirma normal', async () => {
    prisma = makePrisma(
      shippingOrder({
        customer_address: 'Av. Los Olivos 123',
        customer_district: 'LIMA',
        customer_province: 'LIMA',
      }),
    );
    action = new ConfirmQuoteFlowAction(prisma, audit);

    const result = await confirm({ courier: 'olva', bulto: 'caja_xs', zona: 'lima' });

    expect(result.quote.tariffPen).toBe('S/ 13.00 – 16.00');
    expect(typedTariffOf(prisma)).toContain('S/ 13.00 – 16.00');
  });

  it('zona=provincia → sin restricción: destino de provincia se confirma (cobertura nacional)', async () => {
    prisma = makePrisma(
      shippingOrder({
        customer_address: 'Av. 1',
        customer_district: 'HUARAL',
        customer_province: 'HUARAL',
      }),
    );
    action = new ConfirmQuoteFlowAction(prisma, audit);

    const result = await confirm({ courier: 'olva', bulto: 'caja_s', zona: 'provincia' });

    expect(result.success).toBe(true);
  });

  it('método 454 (Envío Provincia) → cobertura nacional aunque la zona sea lima', async () => {
    prisma = makePrisma(
      shippingOrder({
        customer_address: 'Av. 1',
        customer_district: 'HUARAL',
        customer_province: 'HUARAL',
      }),
    );
    prisma.orderJournal.findFirst.mockImplementation(() =>
      Promise.resolve({
        id: 'uuid-#1728',
        orderNumber: '#1728',
        shopifyOrderId: null,
        documentTypeId: 50,
        bsaleDocumentId: 65929,
        salesId: 'SALES-FLOW',
        shippingServiceVariantId: 454,
      }),
    );
    action = new ConfirmQuoteFlowAction(prisma, audit);

    const result = await confirm({ courier: 'olva', bulto: 'caja_xs', zona: 'lima' });

    expect(result.success).toBe(true);
  });

  it('sin evidencia de destino en el pedido → se confirma (la regla nunca inventa cobertura)', async () => {
    const result = await confirm({ courier: 'olva', bulto: 'caja_xs', zona: 'lima' });

    expect(result.success).toBe(true);
  });
});
