import { EmitGuideFlowAction } from '../flow-actions/emit-guide.flow-action';
import { RegisterGuideFlowAction } from '../flow-actions/register-guide.flow-action';

/** Último dato escrito al satélite tipado (§4.2 — escritura 100% tipada). */
const typedShipmentWrite = (prisma: any): any => {
  const updates = prisma.orderShipment?.update?.mock?.calls ?? [];
  const upserts = prisma.orderShipment?.upsert?.mock?.calls ?? [];
  if (updates.length > 0) return updates[updates.length - 1][0].data;
  if (upserts.length > 0) return upserts[upserts.length - 1][0].create;
  return {};
};

describe('T29 (S25) — Clave Shalom obligatoria de 4 dígitos separada del Código en emisión y registro', () => {
  const senderEnv = {
    FUSE_SENDER_NAME: 'EMPRESA PRUEBA',
    FUSE_SENDER_DOCUMENT: '00000000000',
    FUSE_SENDER_PHONE: '000000000',
  };

  beforeEach(() => Object.assign(process.env, senderEnv));
  afterEach(() => {
    for (const k of Object.keys(senderEnv)) delete process.env[k];
  });

  const makeOrder = (overrides: Record<string, unknown> = {}) => ({
    id: '00000000-0000-0000-0000-000000001744',
    orderNumber: '#1744',
    state: 'COMPLETED',
    documentTypeId: 50,
    shippingServiceVariantId: 454,
    customerName: 'Cliente Prueba',
    customerDniRuc: '72471355',
    grossTotalPen: { toString: () => '150.00' },
    createdAt: new Date('2026-12-01T10:00:00Z'),
    ...overrides,
  });

  it('EmitGuideFlowAction rechaza Shalom sin shalomClave (nunca deriva del DNI) y persiste shalomClave separado de securityCode', async () => {
    const order = makeOrder();
    const prisma: any = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue([order]),
        // Fase 3 (T5): puente legacy → tipado para courier/tier/retención.
        findFirst: jest.fn().mockResolvedValue({
          id: order.id,
          salesId: `SALES-${order.id}`,
          orderNumber: order.orderNumber,
        }),
      },
      order: {
        findUnique: jest.fn().mockResolvedValue({
          salesId: `SALES-${order.id}`,
          isFraudHeld: false,
          fraudHoldMeta: null,
          shipment: { carrier: null, guideNumber: null, quote: null, destination: null },
        }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      orderShipment: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        if (sql.includes('fraud_hold')) return [{ fraud_hold: false }];
        if (sql.includes('shipping_carrier') && !sql.includes('shipping_guide_number')) return [];
        if (sql.includes('shipping_guide_number') && sql.includes('shipping_document_url') && !sql.includes('shipping_shalom_clave')) return [];
        if (sql.includes('quote_bulto')) return [];
        const upd = prisma.$executeRaw.mock.calls[prisma.$executeRaw.mock.calls.length - 1];
        return upd
          ? [
              {
                shipping_carrier: upd[1],
                shipping_guide_number: upd[2],
                shipping_security_code: upd[3],
                shipping_shalom_clave: upd[4],
                shipping_document_url: upd[5],
                shipping_emission_source: upd[6],
                shipping_ose_id: upd[7],
              },
            ]
          : [];
      }),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    const shalom = {
      createShipment: jest.fn().mockResolvedValue({
        success: true,
        trackingNumber: '106612405',
        guideNumber: '106612405',
        costPen: 12,
        securityCode: 'PTT7',
        oseId: 108614515,
      }),
    };
    const detailsProvider = {
      getDetails: jest.fn().mockResolvedValue({
        street: 'Av. Prueba 123',
        city: 'Chiclayo',
        province: 'Lambayeque',
        receiverPhone: '987654321',
      }),
    };
    const audit = { write: jest.fn().mockResolvedValue(undefined) };
    const action = new EmitGuideFlowAction(prisma, {} as any, shalom, detailsProvider as any, audit as any);

    await expect(action.execute('#1744', undefined, 'shalom')).rejects.toThrow(/SHALOM_CLAVE_REQUIRED/);
    expect(shalom.createShipment).not.toHaveBeenCalled();

    const ok = await action.execute('#1744', undefined, 'shalom', { shalomClave: '4827' });
    expect(shalom.createShipment).toHaveBeenCalledWith(
      expect.objectContaining({ pickupCode: '4827' }),
    );
    expect(ok.securityCode).toBe('PTT7');
    expect(ok.shalomClave).toBe('4827');
    // Nunca reemplaza la clave por el código ni la deriva del DNI ('1355')
    expect(ok.shalomClave).not.toBe('PTT7');
    expect(ok.shalomClave).not.toBe('1355');
  });

  it('RegisterGuideFlowAction exige shalomClave de 4 dígitos para Shalom, lo guarda en shipping_shalom_clave y lo ignora para Olva', async () => {
    const shalomOrder = makeOrder();
    const olvaOrder = makeOrder({ id: '00000000-0000-0000-0000-000000001727', orderNumber: '#1727', shippingServiceVariantId: 453 });
    const makeRegPrisma = (order: any) => {
      const prisma: any = {
        orderJournal: {
          findMany: jest.fn().mockResolvedValue([order]),
          // Fase 3 (T5): puente legacy → tipado para courier/tier/retención.
          findFirst: jest.fn().mockResolvedValue({
            id: order.id,
            salesId: `SALES-${order.id}`,
            orderNumber: order.orderNumber,
          }),
        },
        order: {
          findUnique: jest.fn().mockResolvedValue({
            id: `typed-${order.id}`,
            salesId: `SALES-${order.id}`,
            isFraudHeld: false,
            fraudHoldMeta: null,
            shipment: { carrier: null, guideNumber: null, quote: null, destination: null },
          }),
          findMany: jest.fn().mockResolvedValue([]),
          update: jest.fn().mockResolvedValue({}),
          upsert: jest.fn().mockResolvedValue({ id: 'typed-reg' }),
        },
        orderShipment: {
          findMany: jest.fn().mockResolvedValue([]),
          findUnique: jest.fn().mockResolvedValue(null),
          update: jest.fn().mockResolvedValue({}),
          upsert: jest.fn().mockResolvedValue({}),
        },
        $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
          const sql = strings.join('?');
          if (sql.includes('"grossTotalPen"')) return [{ ...order, salesId: `SALES-${order.id}` }];
          if (sql.includes('fraud_hold')) return [{ fraud_hold: false }];
          if (sql.includes('SELECT shipping_carrier, shipping_guide_number, shipping_document_url')) return [];
          // Fase 3+: loadPersistedGuideState ahora selecciona también delivery_mode.
          if (sql.includes('delivery_mode') && sql.includes('shipping_carrier')) return [];
          const upd = prisma.$executeRaw.mock.calls[prisma.$executeRaw.mock.calls.length - 1];
          return upd
            ? [
                {
                  shipping_carrier: upd[1],
                  shipping_guide_number: upd[2],
                  shipping_security_code: upd[3],
                  shipping_shalom_clave: upd[4],
                  shipping_document_url: upd[5],
                  shipping_emission_source: upd[6],
                },
              ]
            : [];
        }),
        $executeRaw: jest.fn().mockResolvedValue(1),
      };
      return prisma;
    };

    const audit = { write: jest.fn().mockResolvedValue(undefined) };
    const shalomAction = new RegisterGuideFlowAction(makeRegPrisma(shalomOrder), audit as any);

    await expect(
      shalomAction.execute('#1744', { guideNumber: '106612405', securityCode: 'PTT7' }),
    ).rejects.toThrow(/SHALOM_CLAVE_REQUIRED/);

    const regOk = await shalomAction.execute('#1744', {
      guideNumber: '106612405',
      securityCode: 'PTT7',
      shalomClave: '4827',
    });
    expect(regOk.securityCode).toBe('PTT7');
    expect(regOk.shalomClave).toBe('4827');

    const olvaPrisma = makeRegPrisma(olvaOrder);
    const olvaAction = new RegisterGuideFlowAction(olvaPrisma, audit as any);
    const olvaOk = await olvaAction.execute('#1727', {
      guideNumber: '46003610-26',
      securityCode: 'PTT7',
      shalomClave: '4827',
    });
    expect(olvaOk.securityCode).toBeUndefined();
    expect(olvaOk.shalomClave).toBeUndefined();
    // Contract §4.2: sin escritura legada; los códigos viven en el satélite
    // (Olva = domicilio: ni código ni clave).
    expect(olvaPrisma.$executeRaw).not.toHaveBeenCalled();
    expect(typedShipmentWrite(olvaPrisma)).toEqual(
      expect.objectContaining({ courierVerificationCode: null, pickupPin: null }),
    );
  });
});

describe('main 91033bf portado — delivery_mode efectivo y PIN Olva courier_branch', () => {
  const makeOrder = (overrides: Record<string, unknown> = {}) => ({
    id: '00000000-0000-0000-0000-000000001850',
    orderNumber: '#1850',
    state: 'COMPLETED',
    documentTypeId: 49,
    shippingServiceVariantId: null,
    customerName: 'Cliente Override',
    customerDniRuc: '72471355',
    customer_address: 'Av. Los Olivos 123',
    customer_district: 'Independencia',
    customer_province: 'Lima',
    grossTotalPen: { toString: () => '150.00' },
    createdAt: new Date('2026-12-01T10:00:00Z'),
    ...overrides,
  });

  const makePrisma = (order: any, shipment: any) => {
    let persisted: any = null;
    const prisma: any = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue([order]),
        findFirst: jest.fn().mockResolvedValue({
          id: order.id,
          salesId: `SALES-${order.id}`,
          orderNumber: order.orderNumber,
        }),
      },
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: `typed-${order.id}`,
          salesId: `SALES-${order.id}`,
          isFraudHeld: false,
          fraudHoldMeta: null,
          shipment,
        }),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
        upsert: jest.fn().mockResolvedValue({ id: 'typed-reg2' }),
      },
      orderShipment: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({}),
        upsert: jest.fn().mockResolvedValue({}),
      },
      $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        if (sql.includes('"grossTotalPen"')) return [{ ...order, salesId: `SALES-${order.id}` }];
        if (sql.includes('fraud_hold')) return [{ fraud_hold: false }];
        // loadPersistedGuideState (lectura de estado ANTES de escribir):
        // refleja la guía/modalidad persistida del pedido. Sin UPDATE aún,
        // devuelve la modalidad del shipment del fixture (o vacío).
        const upd = prisma.$executeRaw.mock.calls[prisma.$executeRaw.mock.calls.length - 1];
        if (sql.includes('shipping_document_url') && !upd) {
          return shipment
            ? [{ shipping_carrier: shipment.carrier ?? null, shipping_guide_number: shipment.guideNumber ?? null, shipping_document_url: null, delivery_mode: shipment.deliveryMode ?? null }]
            : [];
        }
        if (!upd) return [];
        persisted = {
          shipping_carrier: upd[1],
          shipping_guide_number: upd[2],
          shipping_security_code: upd[3],
          shipping_shalom_clave: upd[4],
          shipping_document_url: upd[5],
          shipping_emission_source: upd[6],
          shipping_ose_id: upd[7],
        };
        return [persisted];
      }),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    return prisma;
  };

  it('RegisterGuideFlowAction persiste el PIN de 4 dígitos de Olva cuando es Tienda/Agente (courier_branch) y lo devuelve', async () => {
    const order = makeOrder({ documentTypeId: 50, shippingServiceVariantId: 453 });
    const prisma = makePrisma(order, {
      carrier: 'olva',
      guideNumber: null,
      quote: null,
      destination: null,
      deliveryMode: 'courier_branch',
    });
    const audit = { write: jest.fn().mockResolvedValue(undefined) };
    const action = new RegisterGuideFlowAction(prisma, audit as any);

    const res = await action.execute('#1850', {
      guideNumber: '46003610-26',
      securityCode: '2212',
    });

    expect(res.carrier).toBe('olva');
    expect(res.securityCode).toBe('2212');
    // Contract §4.2: sin escritura legada; el PIN vive en pickupPin (§2.2).
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(typedShipmentWrite(prisma)).toEqual(
      expect.objectContaining({ pickupPin: '2212', courierVerificationCode: null }),
    );
  });

  it('RegisterGuideFlowAction ignora el PIN de Olva Domicilio (siempre null)', async () => {
    const order = makeOrder({ documentTypeId: 50, shippingServiceVariantId: 453 });
    const prisma = makePrisma(order, {
      carrier: 'olva',
      guideNumber: null,
      quote: null,
      destination: null,
      deliveryMode: 'home_delivery',
    });
    const audit = { write: jest.fn().mockResolvedValue(undefined) };
    const action = new RegisterGuideFlowAction(prisma, audit as any);

    const res = await action.execute('#1850', {
      guideNumber: '46003610-26',
      securityCode: '2212',
    });

    expect(res.securityCode).toBeUndefined();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(typedShipmentWrite(prisma)).toEqual(
      expect.objectContaining({ pickupPin: null, courierVerificationCode: null }),
    );
  });

  it('EmitGuideFlowAction usa el delivery_mode persistido (shipping_override): un RT 49 con título RECOJO emite courier, no recojo', async () => {
    const order = makeOrder({ shippingTitle: 'RECOJO EN TIENDA' });
    const prisma = makePrisma(order, {
      carrier: null,
      guideNumber: null,
      quote: null,
      destination: null,
      deliveryMode: 'shipping_override',
    });
    const shalom = {
      createShipment: jest.fn().mockResolvedValue({
        success: true,
        trackingNumber: '106612499',
        guideNumber: '106612499',
        costPen: 12,
        securityCode: 'PTT7',
        oseId: 108614599,
      }),
    };
    const detailsProvider = {
      getDetails: jest.fn().mockResolvedValue({
        street: 'Av. Prueba 123',
        city: 'Chiclayo',
        province: 'Lambayeque',
        receiverPhone: '987654321',
      }),
    };
    const audit = { write: jest.fn().mockResolvedValue(undefined) };
    Object.assign(process.env, {
      FUSE_SENDER_NAME: 'EMPRESA PRUEBA',
      FUSE_SENDER_DOCUMENT: '00000000000',
      FUSE_SENDER_PHONE: '000000000',
    });
    const action = new EmitGuideFlowAction(prisma, {} as any, shalom, detailsProvider as any, audit as any);

    // Sin el delivery_mode efectivo, un RT 49 con título RECOJO clasificaría
    // como recojo y rechazaría con 400. Con shipping_override persistido, emite.
    const res = await action.execute('#1850', undefined, 'shalom', { shalomClave: '4827' });
    expect(res.success).toBe(true);
    expect(shalom.createShipment).toHaveBeenCalledTimes(1);
  });
});
