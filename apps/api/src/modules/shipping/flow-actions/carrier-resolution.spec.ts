import { BadRequestException } from '@nestjs/common';
import { EmitGuideFlowAction } from './emit-guide.flow-action';
import { RegisterGuideFlowAction } from './register-guide.flow-action';
import { assignCarrier } from '../infrastructure/shipment-mapper.service';

/** Remitente REAL: solo FUSE_SENDER_* (valores sintéticos de test). */
const FUSE_SENDER_TEST_ENV = {
  FUSE_SENDER_NAME: 'EMPRESA DE PRUEBA',
  FUSE_SENDER_DOCUMENT: '00000000000',
  FUSE_SENDER_PHONE: '000000000',
  FUSE_SENDER_LAST_NAME: 'APELLIDO PATERNO PRUEBA',
  FUSE_SENDER_MIDDLE_NAME: 'APELLIDO MATERNO PRUEBA',
} as const;

beforeEach(() => {
  Object.assign(process.env, FUSE_SENDER_TEST_ENV);
});
afterEach(() => {
  for (const key of Object.keys(FUSE_SENDER_TEST_ENV)) delete process.env[key];
});

/**
 * T19b — Resolución de courier de las acciones de guía (regla de consistencia
 * del usuario: «Emitir guía con Olva» NUNCA puede emitir con Shalom).
 *
 * Orden de preferencia (nunca el índice de la lista):
 *   a) `shipping_carrier` persistido en el pedido (lo escribe confirm-quote con
 *      el courier ELEGIDO en la fase 1);
 *   b) el courier que el llamador pide explícitamente en el request;
 *   c) como último recurso, la modalidad real del pedido (doc 49 → recojo,
 *      variante 454 → Shalom, 453/otra → Olva).
 *
 * Si (a) y (b) CONFLICTAN → 400 con mensaje honesto: jamás se elige uno en
 * silencio.
 */

const user = { id: 'u1', email: 'samir@fuseapprl.com', fullName: 'Samir', role: 'ADMIN' } as any;

const makeOrder = (orderNumber: string, overrides: any = {}) => ({
  id: `uuid-${orderNumber}`,
  orderNumber,
  state: 'RECEIVED',
  documentTypeId: 50,
  shippingServiceVariantId: 453,
  customerName: 'Aramis Kend Espino Cuya',
  customerDniRuc: '71821873',
  grossTotalPen: { toString: () => '86.00' },
  createdAt: new Date('2026-11-22T10:00:00Z'),
  paidAt: new Date('2026-11-22T10:05:00Z'),
  ...overrides,
});

/** Ventana de 50 como la usa findOrderInWindow (createdAt desc). */
const makeWindow = (orders: any[]) => orders;

/**
 * Prisma de mentira: el SELECT del courier persistido devuelve `persistedCarrier`
 * y la confirmación de persistGuideRecord devuelve lo que escribió el UPDATE.
 */
const makePrisma = (orders: any[], persistedCarrier: string | null) => {
  // Contract §4.2: las escrituras de guía son 100% tipadas — el satélite
  // captura los hechos (el eco del $executeRaw legado ya no recibe el UPDATE).
  const typedShipment: Record<string, any> = {};
  const prisma: any = {
    orderJournal: {
      findMany: jest.fn().mockResolvedValue(makeWindow(orders)),
      // Fase 3 (T5): puente legacy → tipado para courier/tier/retención.
      findFirst: jest.fn().mockImplementation(() =>
        Promise.resolve({ id: 'uuid-carrier', salesId: 'SALES-CARRIER', orderNumber: '#carrier' }),
      ),
    },
    order: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'typed-carrier',
        salesId: 'SALES-CARRIER',
        isFraudHeld: false,
        fraudHoldMeta: null,
        shipment: {
          carrier: persistedCarrier,
          guideNumber: null,
          quote: null,
          destination: null,
          ...typedShipment,
        },
      }),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockResolvedValue({ id: 'typed-carrier' }),
    },
    orderShipment: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockImplementation(async ({ data }: any) => {
        Object.assign(typedShipment, data);
        return {};
      }),
      upsert: jest.fn().mockImplementation(async (args: any) => {
        Object.assign(typedShipment, args?.create);
        return { ...args?.create };
      }),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn(),
  };
  prisma.$queryRaw.mockImplementation(async (strings: any, ...values: any[]) => {
    const sql = String(strings?.join?.('?') ?? strings);
    // Fila COMPLETA que relee writeTypedState (puente por salesId).
    if (sql.includes('FROM orders_journal WHERE id =')) {
      const match = orders.find((order: any) => order.id === values[0]);
      return match ? [{ ...match, salesId: 'SALES-CARRIER' }] : [];
    }
    // Confirmación de persistGuideRecord (única query con shipping_ose_id):
    // trae lo que escribió el último UPDATE.
    if (sql.includes('shipping_ose_id')) {
      const upd = prisma.$executeRaw.mock.calls[prisma.$executeRaw.mock.calls.length - 1];
      if (!upd) return [];
      return [
        {
          shipping_carrier: upd[1],
          shipping_guide_number: upd[2],
          shipping_security_code: upd[3],
          shipping_shalom_clave: upd[4],
          shipping_document_url: upd[5],
          shipping_emitted_at: new Date('2026-11-22T12:00:00Z'),
          shipping_emission_source: upd[6],
          shipping_ose_id: upd[7],
        },
      ];
    }
    // Lectura del estado de guía (emit-guide / register-guide / mapper):
    // courier persistida + guía/documento (este mock no tiene filas: vacíos).
    if (sql.includes('shipping_carrier')) {
      return persistedCarrier
        ? [
            {
              shipping_carrier: persistedCarrier,
              shipping_guide_number: '',
              shipping_document_url: '',
            },
          ]
        : [];
    }
    return [];
  });
  return prisma;
};

const detailsProvider = {
  getDetails: jest.fn().mockResolvedValue({
    street: 'Av Andromeda Oeste 180',
    reference: 'Condominio Floresta Sur Edif E Dpto 507',
    addressCard: 'Av Andromeda Oeste 180, Chorrillos, Lima, Lima, Perú',
    // Distrito y provincia reales (Shopify): con ellos Shalom resuelve la
    // agencia de destino desde el catálogo real (T20).
    city: 'Chorrillos',
    province: 'Lima',
    latitude: -12.1695115,
    longitude: -77.0092996,
    deliveryType: 'D',
    receiverPhone: '926713548',
    cargoFlag: '1',
    polygon: '8317',
    ubigeoId: '1399',
  }),
};

const buildOlvaPort = () => ({
  createShipmentWithDetails: jest.fn().mockResolvedValue({
    success: true,
    trackingNumber: '46009999-26',
    guideNumber: '46009999-26',
    costPen: 13.5,
    securityCode: '3712',
    documentUrl: 'data:application/pdf;base64,JVBERi0=',
  }),
});

const buildShalomPort = () => ({
  createShipment: jest.fn().mockResolvedValue({
    success: true,
    trackingNumber: '103149077',
    guideNumber: '103149077',
    costPen: 12,
    securityCode: 'HC7N',
    series: 'V207',
  }),
});

describe('assignCarrier — persisted > solicitado > modalidad (T19b, nunca el índice)', () => {
  it('prefiere la courier persistida aunque la modalidad y la posición del listado digan otra', () => {
    // #1732: variante 454 (modalidad → Shalom) y posición 0 del listado
    // (paridad vieja → Shalom), pero confirm-quote guardó OLVA.
    const order = makeOrder('#1732', {
      shippingServiceVariantId: 454,
      shipping_carrier: 'olva',
    });
    expect(assignCarrier(order)).toBe('olva');
    // Si además el llamador pidiera Shalom, NO se elige en silencio: va al
    // caso de conflicto (400) verificado más abajo.
  });

  it('usa la courier que pide el llamador cuando no hay nada persistido', () => {
    const order = makeOrder('#1799', { shippingServiceVariantId: 453, shipping_carrier: null });
    expect(assignCarrier(order, 'shalom')).toBe('shalom');
    expect(assignCarrier(order, 'olva')).toBe('olva');
  });

  it('si la persistida y la pedida CONFLICTAN lanza 400 con mensaje honesto (nunca elige en silencio)', () => {
    const order = makeOrder('#1732', {
      shippingServiceVariantId: 454,
      shipping_carrier: 'olva',
    });
    expect(() => assignCarrier(order, 'shalom')).toThrow(BadRequestException);
    try {
      assignCarrier(order, 'shalom');
    } catch (err: any) {
      const message = String(err.message ?? err);
      expect(message).toContain('#1732');
      expect(message).toContain('Olva');
      expect(message).toContain('Shalom');
    }
  });

  it('recojo (doc 49) sigue resolviendo recojo pase lo que pase', () => {
    const order = makeOrder('#1725', { documentTypeId: 49, shippingServiceVariantId: null });
    expect(assignCarrier(order)).toBe('recojo');
    expect(assignCarrier(order, 'olva')).toBe('recojo');
  });

  it('RT LN (doc 51) también resuelve recojo: no es un envío de courier', () => {
    const order = makeOrder('TK09-1092', { documentTypeId: 51, shippingServiceVariantId: null });
    expect(assignCarrier(order)).toBe('recojo');
    expect(assignCarrier(order, 'olva')).toBe('recojo');
  });

  it('sin persistida ni solicitud cae en la modalidad real del pedido (454 → Shalom, 453 → Olva)', () => {
    expect(assignCarrier(makeOrder('#1731', { shippingServiceVariantId: 454 }))).toBe('shalom');
    expect(assignCarrier(makeOrder('#1727', { shippingServiceVariantId: 453 }))).toBe('olva');
    expect(assignCarrier(makeOrder('#1788', { shippingServiceVariantId: null }))).toBe('olva');
  });

  it('S34: shippingTitle con SHALOM + "(Recojo en agencia)" resuelve shalom (jamás recojo en tienda)', () => {
    const order = makeOrder('#1810', {
      shippingServiceVariantId: 453,
      shippingTitle: 'SHALOM AV.PACHACUTEC (Recojo en agencia)',
    });
    expect(assignCarrier(order)).toBe('shalom');
  });
});

describe('EmitGuideFlowAction — emite con la courier del pedido (T19b)', () => {
  const window = () => [
    // Posición 0: la paridad vieja habría elegido Shalom para ambos.
    makeOrder('#1732', { shippingServiceVariantId: 454 }),
    makeOrder('#1731', { shippingServiceVariantId: 454 }),
    makeOrder('#1727', { shippingServiceVariantId: 453 }),
  ];

  const buildAction = (persistedCarrier: string | null) => {
    const prisma = makePrisma(window(), persistedCarrier);
    const olva = buildOlvaPort();
    const shalom = buildShalomPort();
    const audit = { write: jest.fn().mockResolvedValue({}) };
    const action = new EmitGuideFlowAction(
      prisma as any,
      olva as any,
      shalom as any,
      detailsProvider as any,
      audit as any,
    );
    return { action, olva, shalom, prisma, audit };
  };

  it('pedido en posición 0 con shipping_carrier=olva → emite con OLVA (jamás con Shalom)', async () => {
    const { action, olva, shalom } = buildAction('olva');

    const result = await action.execute('#1732', user);

    expect(olva.createShipmentWithDetails).toHaveBeenCalledTimes(1);
    // jamás se emite con la courier equivocada
    expect(shalom.createShipment).not.toHaveBeenCalled();
    expect(result.success).toBe(true);
    expect(result.carrier).toBe('olva');
    expect(result.guideNumber).toBe('46009999-26');
  });

  it('si el request pide una courier distinta a la persistida → 400 sin tocar ninguna courier', async () => {
    const { action, olva, shalom } = buildAction('olva');

    await expect(action.execute('#1732', user, 'shalom')).rejects.toThrow(BadRequestException);

    expect(olva.createShipmentWithDetails).not.toHaveBeenCalled();
    expect(shalom.createShipment).not.toHaveBeenCalled();
  });

  it('sin courier persistida usa la modalidad del pedido (454 → Shalom)', async () => {
    const { action, olva, shalom } = buildAction(null);

    const result = await action.execute('#1731', user, undefined, { shalomClave: '4827' });

    expect(shalom.createShipment).toHaveBeenCalledTimes(1);
    expect(olva.createShipmentWithDetails).not.toHaveBeenCalled();
    expect(result.carrier).toBe('shalom');
    expect(result.shalomClave).toBe('4827');
  });

  it('S25: Shalom sin shalomClave o con clave inválida rechaza con 400 antes de llamar a la courier', async () => {
    const { action, olva, shalom } = buildAction(null);

    await expect(action.execute('#1731', user)).rejects.toThrow(/SHALOM_CLAVE_REQUIRED/);
    await expect(
      action.execute('#1731', user, 'shalom', { shalomClave: '1234' }),
    ).rejects.toThrow(/SHALOM_CLAVE_INVALID/);

    expect(shalom.createShipment).not.toHaveBeenCalled();
    expect(olva.createShipmentWithDetails).not.toHaveBeenCalled();
  });
});

describe('RegisterGuideFlowAction — registra con la courier del pedido (T19b)', () => {
  const window = () => [
    makeOrder('#1732', { shippingServiceVariantId: 454 }),
    makeOrder('#1731', { shippingServiceVariantId: 454 }),
  ];

  const buildAction = (persistedCarrier: string | null) => {
    const prisma = makePrisma(window(), persistedCarrier);
    const audit = { write: jest.fn().mockResolvedValue({}) };
    return {
      action: new RegisterGuideFlowAction(prisma as any, audit as any),
      prisma,
      audit,
    };
  };

  it('registra la guía con la courier persistida aunque el listado la ponga en posición 0', async () => {
    const { action, prisma } = buildAction('olva');

    const result = await action.execute(
      '#1732',
      { guideNumber: '46003610-26', securityCode: '3712' },
      user,
    );

    expect(result.success).toBe(true);
    expect(result.carrier).toBe('olva');
    // Contract §4.2: shipping_carrier/guía son dropeadas — sin escritura
    // legada; la courier persistida debe quedar en el satélite tipado.
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          carrier: 'olva',
          guideNumber: '46003610-26',
        }),
      }),
    );
  });

  it('si el request pide otra courier que la persistida → 400 y NO persiste nada', async () => {
    const { action, prisma } = buildAction('olva');

    await expect(
      action.execute('#1732', { guideNumber: '46003610-26', carrier: 'shalom' }, user),
    ).rejects.toThrow(BadRequestException);

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('sin courier persistida usa la modalidad del pedido (454 → Shalom)', async () => {
    const { action } = buildAction(null);

    const result = await action.execute(
      '#1731',
      { guideNumber: '103149077', securityCode: 'P7H7', shalomClave: '4827' },
      user,
    );

    expect(result.carrier).toBe('shalom');
    expect(result.shalomClave).toBe('4827');
  });

  it('S25: registro manual Shalom sin shalomClave o con clave inválida rechaza con 400 sin persistir', async () => {
    const { action, prisma } = buildAction(null);

    await expect(
      action.execute('#1731', { guideNumber: '103149077', securityCode: 'P7H7' }, user),
    ).rejects.toThrow(/SHALOM_CLAVE_REQUIRED/);
    await expect(
      action.execute('#1731', { guideNumber: '103149077', securityCode: 'P7H7', shalomClave: '1234' }, user),
    ).rejects.toThrow(/SHALOM_CLAVE_INVALID/);

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });
});
