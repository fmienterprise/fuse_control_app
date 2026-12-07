import { BadRequestException, NotFoundException } from '@nestjs/common';
import { EmitGuideFlowAction } from './emit-guide.flow-action';
import { RegisterGuideFlowAction } from './register-guide.flow-action';
import { findOrderInWindow } from './guide-persistence';
import { assignCarrier } from '../infrastructure/shipment-mapper.service';

/**
 * Remitente REAL de FUSE: ÚNICAMENTE desde FUSE_SENDER_* (variables de
 * entorno). En estos tests los valores son SINTÉTICOS y obviamente falsos:
 * jamás se usa un RUC/teléfono con forma real (los documentos courier salen
 * del runtime del servidor, nunca de un fixture de test).
 */
const FUSE_SENDER_TEST_ENV = {
  FUSE_SENDER_NAME: 'EMPRESA DE PRUEBA',
  FUSE_SENDER_DOCUMENT: '00000000000',
  FUSE_SENDER_PHONE: '000000000',
  FUSE_SENDER_LAST_NAME: 'APELLIDO PATERNO PRUEBA',
  FUSE_SENDER_MIDDLE_NAME: 'APELLIDO MATERNO PRUEBA',
} as const;

const applySenderEnv = (): void => {
  Object.assign(process.env, FUSE_SENDER_TEST_ENV);
};
const clearSenderEnv = (): void => {
  for (const key of Object.keys(FUSE_SENDER_TEST_ENV)) delete process.env[key];
};

beforeEach(() => applySenderEnv());
afterEach(() => clearSenderEnv());

const makeOrder = (orderNumber: string, overrides: any = {}) => ({
  id: `uuid-${orderNumber}`,
  orderNumber,
  state: 'COMPLETED',
  documentTypeId: 50,
  shippingServiceVariantId: 453,
  customerName: 'Fabrizio Rodriguez Dominguez',
  customerDniRuc: '61137172',
  grossTotalPen: { toString: () => '173.44' },
  createdAt: new Date('2026-11-20T10:00:00Z'),
  paidAt: new Date('2026-11-20T10:05:00Z'),
  ...overrides,
});

const buildOrders = () => [
  makeOrder('#1731', { shippingServiceVariantId: 454, customerName: 'Renzo Fabian Huacan Mogrovejo', customerDniRuc: '72471355' }),
  makeOrder('#1725', { documentTypeId: 49, shippingServiceVariantId: null }),
  makeOrder('#1726', { documentTypeId: 49, shippingServiceVariantId: null }),
  makeOrder('#1727'),
];

const makePrisma = (orders: any[]) => {
  const prisma: any = {
    orderJournal: { findMany: jest.fn().mockResolvedValue(orders) },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn(),
  };
  // Lee de vuelta lo que el último UPDATE persistió (simula SELECT real)
  prisma.$queryRaw.mockImplementation(async () => {
    const upd = prisma.$executeRaw.mock.calls[prisma.$executeRaw.mock.calls.length - 1];
    if (!upd) return [];
    return [
      {
        shipping_carrier: upd[1],
        shipping_guide_number: upd[2],
        shipping_security_code: upd[3],
        shipping_shalom_clave: upd[4],
        shipping_document_url: upd[5],
        shipping_emitted_at: new Date('2026-11-21T20:00:00Z'),
        shipping_emission_source: upd[6],
        shipping_ose_id: upd[7],
      },
    ];
  });
  return prisma;
};

/**
 * Prisma en forma de ESTADO (no eco): el UPDATE escribe la fila y cada
 * lectura la devuelve tal cual, como Postgres. Sirve para probar la
 * CONSERVACIÓN del documento courier (#1731): el PDF de Olva no se puede
 * volver a descargar, por eso el registro manual jamás debe pisarlo con null.
 */
const makeStatefulPrisma = (orders: any[], initial: Record<string, unknown> = {}) => {
  const row: any = {
    shipping_carrier: null,
    shipping_guide_number: null,
    shipping_security_code: null,
    shipping_shalom_clave: null,
    shipping_document_url: null,
    shipping_emission_source: null,
    shipping_ose_id: null,
    ...initial,
  };
  const prisma: any = {
    orderJournal: { findMany: jest.fn().mockResolvedValue(orders) },
    // persistGuideRecord → [carrier, guide, security, shalomClave, document, source, oseId, orderId]
    $executeRaw: jest.fn(async (_tpl: unknown, ...values: any[]) => {
      [
        row.shipping_carrier,
        row.shipping_guide_number,
        row.shipping_security_code,
        row.shipping_shalom_clave,
        row.shipping_document_url,
        row.shipping_emission_source,
        row.shipping_ose_id,
      ] = values;
      return 1;
    }),
    $queryRaw: jest.fn(async () => [
      { ...row, shipping_emitted_at: new Date('2026-11-24T16:59:45Z') },
    ]),
  };
  return prisma;
};

const baseDetails = {
  street: 'Av Andromeda Oeste 180',
  reference: 'Condominio Floresta Sur Edif E Dpto 507',
  addressCard: 'Av Andromeda Oeste 180, Chiclayo, Lambayeque, Perú',
  city: 'Chiclayo',
  province: 'Lambayeque',
  latitude: -12.1695115,
  longitude: -77.0092996,
  deliveryType: 'D',
  receiverPhone: '926713548',
  receiverEmail: 'matiasrodriguezdominguez@hotmail.com',
  cargoFlag: '1',
  polygon: '8317',
  ubigeoId: '1399',
};

const detailsProvider = {
  getDetails: jest.fn(),
};

describe('assignCarrier (modalidad real del pedido — T19b, nunca el índice)', () => {
  it('asigna #1727 (variante 453) → olva y #1731 (variante 454) → shalom, igual que GET /shipping/shipments', () => {
    const orders = buildOrders();
    expect(assignCarrier(orders[3])).toBe('olva');
    expect(assignCarrier(orders[0])).toBe('shalom');
  });

  it('marca recojo para órdenes tipo 49', () => {
    expect(assignCarrier(makeOrder('#1725', { documentTypeId: 49 }))).toBe('recojo');
  });
});

describe('EmitGuideFlowAction — emisión real de guía por courier', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let olva: any;
  let shalom: any;
  let audit: any;
  let action: EmitGuideFlowAction;

  beforeEach(() => {
    detailsProvider.getDetails.mockReset();
    detailsProvider.getDetails.mockResolvedValue({ ...baseDetails });
    prisma = makePrisma(buildOrders());
    olva = {
      createShipmentWithDetails: jest.fn().mockResolvedValue({
        success: true,
        trackingNumber: '01439999-26',
        guideNumber: '01439999-26',
        costPen: 7.71,
        securityCode: '3712',
        documentUrl: 'data:application/pdf;base64,JVBERi0=',
      }),
    };
    shalom = {
      createShipment: jest.fn().mockResolvedValue({
        success: true,
        trackingNumber: '103149077',
        guideNumber: '103149077',
        costPen: 12,
        securityCode: 'HC7N',
        series: 'V207',
      }),
    };
    audit = { write: jest.fn().mockResolvedValue({}) };
    action = new EmitGuideFlowAction(
      prisma as any,
      olva,
      shalom,
      detailsProvider as any,
      audit,
    );
  });

  it('S4: override.destinationAddress es la calle efectiva y queda persistida para Olva', async () => {
    // Guide-state reads return no guide; the persistence read at the end keeps
    // the existing mock behavior for the emitted guide.
    prisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      if (strings.join('?').includes('shipping_guide_number')) return [];
      const upd = prisma.$executeRaw.mock.calls[prisma.$executeRaw.mock.calls.length - 1];
      return [{ shipping_guide_number: upd?.[2] ?? null }];
    });
    await action.execute(
      '#1727',
      { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any,
      'olva',
      { destinationAddress: '  Mz A Lt 5, Puente Piedra, Lima  ' },
    );

    const [, details] = olva.createShipmentWithDetails.mock.calls[0];
    expect(details.destination.street).toBe('Mz A Lt 5, Puente Piedra, Lima');
    const addressUpdate = prisma.$executeRaw.mock.calls.find((call) =>
      String(call[0]).includes('customer_address'),
    );
    expect(addressUpdate?.[1]).toBe('Mz A Lt 5, Puente Piedra, Lima');
  });

  it('para #1727 resuelve carrier=olva y emite PREPAGADO (who_pays=STORE) con la dirección real', async () => {
    const result = await action.execute('#1727', { id: 'u1', email: 'samir@fuseapprl.com', fullName: 'Samir', role: 'ADMIN' } as any);

    expect(olva.createShipmentWithDetails).toHaveBeenCalledTimes(1);
    const [input, details] = olva.createShipmentWithDetails.mock.calls[0];
    expect(input.receiverDocument).toBe('61137172');
    expect(input.receiverPhone).toBe('926713548');
    expect(details.destination.street).toContain('Andromeda');
    expect(details.paymentModality ?? 'STORE').toBe('STORE'); // PREPAGADO, jamás DESTINATION

    expect(result.success).toBe(true);
    expect(result.carrier).toBe('olva');
    expect(result.guideNumber).toBe('01439999-26');
    // Olva = envío a DOMICILIO: NO existe PIN. Aunque el mock de la courier
    // devuelva un securityCode, la emisión Olva jamás expone ni persiste uno.
    expect(result.securityCode).toBeUndefined();
    expect(result.documentUrl).toContain('data:application/pdf');
    expect(shalom.createShipment).not.toHaveBeenCalled();
  });

  it('si el pedido YA tiene guía emitida → 400 honesto y NO llama a la courier (nunca una segunda guía)', async () => {
    const statePrisma = makeStatefulPrisma(buildOrders(), {
      shipping_carrier: 'olva',
      shipping_guide_number: '46004330-26',
    });
    const stateAction = new EmitGuideFlowAction(
      statePrisma as any,
      olva,
      shalom,
      detailsProvider as any,
      audit,
    );

    await expect(
      stateAction.execute('#1727', {
        id: 'u1',
        email: 'samir@fuseapprl.com',
        fullName: 'Samir',
        role: 'ADMIN',
      } as any),
    ).rejects.toThrow(/GUIDE_ALREADY_EMITTED/);

    // Cero llamadas a la courier: una segunda guía serían dos envíos reales.
    expect(olva.createShipmentWithDetails).not.toHaveBeenCalled();
    expect(shalom.createShipment).not.toHaveBeenCalled();
    expect(statePrisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('la emisión a Olva NO envía NINGÚN PIN a la courier (sin details.pin ni input.pickupCode)', async () => {
    await action.execute('#1727', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any);

    expect(olva.createShipmentWithDetails).toHaveBeenCalledTimes(1);
    const [input, details] = olva.createShipmentWithDetails.mock.calls[0];
    // Regla FUSE: «NO EXISTEN PIN EN OLVA ENVIO A DOMICILIO».
    expect(details.pin).toBeUndefined();
    expect(input.pickupCode).toBeUndefined();
    // …y el resto del payload sigue intacto (dirección y receptor reales)
    expect(details.destination.street).toContain('Andromeda');
    expect(input.receiverDocument).toBe('61137172');
  });

  it('para #1731 resuelve carrier=shalom y llama al adapter Shalom con flete prepagado (REMITENTE)', async () => {
    const result = await action.execute(
      '#1731',
      { id: 'u1', email: 'samir@fuseapprl.com', fullName: 'Samir', role: 'ADMIN' } as any,
      undefined,
      { shalomClave: '4827' },
    );

    expect(shalom.createShipment).toHaveBeenCalledTimes(1);
    const input = shalom.createShipment.mock.calls[0][0];
    expect(input.receiverDocument).toBe('72471355');
    expect(input.pickupCode).toBe('4827');
    expect(input.paymentType).toBe('REMITENTE'); // flete pagado por la empresa
    expect(input.paymentType).not.toBe('CONTRAENTREGA');
    expect(result.carrier).toBe('shalom');
    expect(result.guideNumber).toBe('103149077');
    expect(result.shalomClave).toBe('4827');
    expect(olva.createShipmentWithDetails).not.toHaveBeenCalled();
  });

  it('S25: Shalom sin shalomClave o con clave inválida → 400 honesto (nunca deriva del DNI ni llama a la courier)', async () => {
    await expect(
      action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any),
    ).rejects.toThrow(/SHALOM_CLAVE_REQUIRED/);

    for (const bad of ['123', 'abcd', '1111', '1234', '2026']) {
      await expect(
        action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, 'shalom', {
          shalomClave: bad,
        }),
      ).rejects.toThrow(/SHALOM_CLAVE_INVALID/);
    }
    expect(shalom.createShipment).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('bulto POR ENVÍO: pasa al adapter la caja de la TIER cotizada del pedido (quote_bulto → package)', async () => {
    // La columna quote_bulto guarda la tier cotizada («Caja M» / «caja_m»):
    // la emisión manda ESA caja, no la constante global.
    prisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      if (sql.includes('quote_bulto')) return [{ quote_bulto: 'Caja M' }];
      const upd = prisma.$executeRaw.mock.calls[prisma.$executeRaw.mock.calls.length - 1];
      if (!upd) return [];
      return [
        {
          shipping_carrier: upd[1],
          shipping_guide_number: upd[2],
          shipping_security_code: upd[3],
          shipping_shalom_clave: upd[4],
          shipping_document_url: upd[5],
          shipping_emitted_at: new Date('2026-11-21T20:00:00Z'),
          shipping_emission_source: upd[6],
        },
      ];
    });

    await action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
      shalomClave: '4827',
    });

    expect(shalom.createShipment).toHaveBeenCalledTimes(1);
    const input = shalom.createShipment.mock.calls[0][0];
    expect(input.package).toEqual({ width: 20, height: 25, length: 15, weight: 0.8 });
  });

  it('bulto POR ENVÍO: sin tier cotizada NO se manda un paquete (el adaptador cae en la constante actual)', async () => {
    await action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
      shalomClave: '4827',
    });

    const input = shalom.createShipment.mock.calls[0][0];
    expect(input.package).toBeUndefined();
  });

  it('resuelve ORIGEN 532 y DESTINO desde el catálogo real de agencias (nunca por índice)', async () => {
    await action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
      shalomClave: '4827',
    });

    const input = shalom.createShipment.mock.calls[0][0];
    // Origen por defecto: MegaPlaza Independencia (id 532)
    expect(input.originAgencyId).toBe(532);
    // Destino: la agencia real de Chiclayo con isDestination:true (catálogo)
    expect(input.destinationAgencyId).toBe(158);
  });

  it('envía originAgencyId elegido por el operador (ej. #588 Calle A con Av. Industrial) y rechaza valores inválidos', async () => {
    await action.execute(
      '#1731',
      { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any,
      'shalom',
      { originAgencyId: 588, shalomClave: '4827' },
    );

    expect(shalom.createShipment).toHaveBeenCalledTimes(1);
    expect(shalom.createShipment.mock.calls[0][0].originAgencyId).toBe(588);

    await expect(
      action.execute(
        '#1731',
        { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any,
        'shalom',
        { originAgencyId: -5, shalomClave: '4827' },
      ),
    ).rejects.toThrow(/SHALOM_INVALID_ORIGIN_AGENCY/);
    expect(shalom.createShipment).toHaveBeenCalledTimes(1);
  });

  it('si el destino no está en el catálogo Shalom falla con 400 honesto y NO llama a la courier', async () => {
    detailsProvider.getDetails.mockResolvedValue({
      ...baseDetails,
      city: 'Atlántida',
      province: 'Narnia',
    });

    await expect(
      action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
        shalomClave: '4827',
      }),
    ).rejects.toThrow(/No se encontró una agencia Shalom para el destino/);
    expect(shalom.createShipment).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('si el distrito no está en el catálogo usa la provincia real como respaldo', async () => {
    detailsProvider.getDetails.mockResolvedValue({
      ...baseDetails,
      city: 'Distrito Inexistente',
      province: 'Ayacucho',
    });

    await action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
      shalomClave: '4827',
    });

    expect(shalom.createShipment).toHaveBeenCalledTimes(1);
    expect(shalom.createShipment.mock.calls[0][0].destinationAgencyId).toBe(21);
  });

  it('TK08-1071: prioriza extractShalomAgencyHint sobre city="Lima" y emite a #432 AV. PRINCIPAL Surquillo (nunca #175 PRO)', async () => {
    detailsProvider.getDetails.mockResolvedValue({
      ...baseDetails,
      street: 'Adam Smith 118, Surquillo, Lima 15038 Shalom Av. Principal Surquillo',
      reference: '',
      city: 'Lima',
      province: 'Lima',
    });

    await action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
      shalomClave: '4827',
    });

    expect(shalom.createShipment).toHaveBeenCalledTimes(1);
    expect(shalom.createShipment.mock.calls[0][0].destinationAgencyId).toBe(432);
  });

  it('TK08-1068: Huaraz ambiguo (2 sedes) rechaza con 400 sin caer en coordenadas y acepta override explícito', async () => {
    detailsProvider.getDetails.mockResolvedValue({
      ...baseDetails,
      street: 'Ancash-Huaraz Shalom Huaraz',
      reference: '',
      city: 'Huaraz',
      province: 'Áncash',
      // Coordenadas reales de Huaraz: jamás deben auto-elegir #125 ni #732
      latitude: -9.5278,
      longitude: -77.5278,
    });

    await expect(
      action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
        shalomClave: '4827',
      }),
    ).rejects.toThrow(/No se encontró una agencia Shalom para el destino/);
    expect(shalom.createShipment).not.toHaveBeenCalled();

    // Con override explícito del operador (#732 HUARAZ INDEPENDENCIA) sí emite
    await action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
      shalomClave: '4827',
      destinationAgencyId: 732,
    });
    expect(shalom.createShipment).toHaveBeenCalledTimes(1);
    expect(shalom.createShipment.mock.calls[0][0].destinationAgencyId).toBe(732);
  });

  it('un pedido Olva no se bloquea cuando Shalom no conoce el destino (su flujo usa la dirección real)', async () => {
    detailsProvider.getDetails.mockResolvedValue({
      ...baseDetails,
      city: 'Distrito Inexistente',
      province: 'Provincia Inexistente',
    });

    const result = await action.execute('#1727', {
      id: 'u1',
      email: 'a@b.c',
      fullName: 'X',
      role: 'ADMIN',
    } as any);

    expect(result.success).toBe(true);
    expect(result.carrier).toBe('olva');
    expect(olva.createShipmentWithDetails).toHaveBeenCalledTimes(1);
    expect(shalom.createShipment).not.toHaveBeenCalled();
  });

  it('persiste lo que devolvió la courier (columnas shipping_*) con source=courier_api', async () => {
    await action.execute('#1727', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any);

    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const sql = prisma.$executeRaw.mock.calls[0][0].join('?');
    expect(sql).toContain('shipping_guide_number');
    expect(sql).toContain('shipping_emission_source');
    const args = prisma.$executeRaw.mock.calls[0].slice(1);
    expect(args).toEqual(expect.arrayContaining(['olva', '01439999-26', 'courier_api']));
    // [carrier, guide, security, shalomClave, document, source, oseId, orderId]: Olva nunca
    // persiste un PIN ni clave Shalom (envío a domicilio — el concepto no existe).
    expect(args[2]).toBeNull();
    expect(args[3]).toBeNull();
  });

  it('si la courier rechaza, devuelve el error crudo sin persistir ni inventar guía', async () => {
    olva.createShipmentWithDetails.mockResolvedValue({
      success: false,
      trackingNumber: '',
      guideNumber: '',
      costPen: 0,
      error: 'OLVA_REGISTRY_HTTP_401: falta X-API-Key',
    });

    const result = await action.execute('#1727', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any);

    expect(result.success).toBe(false);
    expect(result.error).toContain('falta X-API-Key');
    expect(result.guideNumber).toBeUndefined();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('si el catálogo Shalom no contiene el paquete → 400 honesto con el paquete vs. los límites (nunca una categoría que el portal rechazará)', async () => {
    shalom.createShipment.mockResolvedValue({
      success: false,
      trackingNumber: '',
      guideNumber: '',
      costPen: 0,
      error:
        'SHALOM_PACKAGE_EXCEEDS_CATALOG: el paquete FUSE (ancho 25 × alto 8 × largo 30 cm, 0.8 kg) ' +
        'no cabe en ninguna de las 7 categorías del catálogo Shalom — límites del catálogo: «Sobre» 15×10×10 cm/0.25 kg · …',
    });

    await expect(
      action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
        shalomClave: '4827',
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
        shalomClave: '4827',
      }),
    ).rejects.toThrow(/SHALOM_PACKAGE_EXCEEDS_CATALOG/);
    // sin persistir nada: jamás se guarda una guía que no existe
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('si las agencias de la ruta no admiten la categoría que contiene el paquete → 400 honesto (nunca se emite con una categoría que el portal rechaza)', async () => {
    shalom.createShipment.mockResolvedValue({
      success: false,
      trackingNumber: '',
      guideNumber: '',
      costPen: 0,
      error:
        'SHALOM_CATEGORY_NOT_ALLOWED: el paquete FUSE mide 25 × 8 × 30 cm y pesa 0.8 kg. ' +
        'Las agencias de origen/destino no admiten ninguna de las categorías que contienen el paquete. ' +
        'Las agencias de la ruta admiten: 3, 1096, 1090, 5, 1093. FUSE no emite con una categoría que la courier rechazaría.',
    });

    await expect(
      action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
        shalomClave: '4827',
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
        shalomClave: '4827',
      }),
    ).rejects.toThrow(/SHALOM_CATEGORY_NOT_ALLOWED/);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('persiste el OSE id como TEXTO (la columna shipping_ose_id es TEXT: un entero rompería el UPDATE)', async () => {
    shalom.createShipment.mockResolvedValue({
      success: true,
      trackingNumber: '103149077',
      guideNumber: '103149077',
      costPen: 12,
      securityCode: 'HC7N',
      series: 'V207',
      oseId: 106620694,
    });

    const result = await action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
      shalomClave: '4827',
    });

    expect(result.success).toBe(true);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const args = prisma.$executeRaw.mock.calls[0].slice(1);
    // [carrier, guide, security, document, source, oseId, orderId]
    const oseArg = args[args.length - 2];
    expect(oseArg).toBe('106620694');
    expect(typeof oseArg).toBe('string'); // columna TEXT → el UPDATE nunca falla por tipo
  });

  it('SIN FUSE_SENDER_* configurados → 400 honesto ANTES de tocar ninguna courier (cero remitente inventado)', async () => {
    clearSenderEnv();

    const error: any = await action
      .execute('#1727', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any)
      .then(
        () => null,
        (e) => e,
      );

    expect(error).toBeInstanceOf(BadRequestException);
    const message = String(error?.message ?? '');
    expect(message).toContain('FUSE_SENDER_CONFIG_MISSING');
    expect(message).toContain('Falta configurar el remitente real de FUSE (FUSE_SENDER_*)');
    expect(message).toContain('no se emiten guías con datos inventados');
    for (const key of ['FUSE_SENDER_NAME', 'FUSE_SENDER_DOCUMENT', 'FUSE_SENDER_PHONE']) {
      expect(message).toContain(key);
    }
    // CERO llamadas a la courier y cero escrituras: el guard es ANTES de todo
    expect(olva.createShipmentWithDetails).not.toHaveBeenCalled();
    expect(shalom.createShipment).not.toHaveBeenCalled();
    expect(detailsProvider.getDetails).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('con remitente INCOMPLETO → 400 nombra EXACTAMENTE las variables que faltan (nunca completa con un default)', async () => {
    applySenderEnv();
    delete process.env.FUSE_SENDER_DOCUMENT;
    delete process.env.FUSE_SENDER_PHONE;

    const error: any = await action
      .execute('#1727', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any)
      .then(
        () => null,
        (e) => e,
      );

    expect(error).toBeInstanceOf(BadRequestException);
    const message = String(error?.message ?? '');
    expect(message).toContain('FUSE_SENDER_CONFIG_MISSING');
    expect(message).toContain('FUSE_SENDER_DOCUMENT');
    expect(message).toContain('FUSE_SENDER_PHONE');
    // la que SÍ está configurada no se reporta
    expect(message).not.toContain('FUSE_SENDER_NAME');
    expect(olva.createShipmentWithDetails).not.toHaveBeenCalled();
    expect(shalom.createShipment).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('con FUSE_SENDER_* completos → el input de emisión lleva EXACTAMENTE la config (jamás los defaults viejos)', async () => {
    applySenderEnv();

    await action.execute('#1727', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any);

    expect(olva.createShipmentWithDetails).toHaveBeenCalledTimes(1);
    const [input] = olva.createShipmentWithDetails.mock.calls[0];
    expect(input.senderDocument).toBe(process.env.FUSE_SENDER_DOCUMENT);
    expect(input.senderPhone).toBe(process.env.FUSE_SENDER_PHONE);
    // los defaults fabricados que llegaron a un documento real de courier
    expect(input.senderDocument).not.toBe('20601234567');
    expect(input.senderPhone).not.toBe('969165044');
  });

  it('rechaza órdenes de recojo (no llevan guía de courier)', async () => {
    await expect(
      action.execute('#1725', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any),
    ).rejects.toThrow(BadRequestException);
    expect(olva.createShipmentWithDetails).not.toHaveBeenCalled();
  });

  it('retorna NotFoundException para orden inexistente', async () => {
    await expect(
      action.execute('#9999', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any),
    ).rejects.toThrow(NotFoundException);
  });
});

describe('RegisterGuideFlowAction — registro manual de guía emitida en el portal', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let audit: any;
  let action: RegisterGuideFlowAction;

  beforeEach(() => {
    prisma = makePrisma(buildOrders());
    audit = { write: jest.fn().mockResolvedValue({}) };
    action = new RegisterGuideFlowAction(prisma as any, audit);
  });

  it('persiste guía+PIN del operador, escribe auditoría GUIDE_REGISTERED_MANUALLY con el usuario de sesión y devuelve los valores guardados', async () => {
    const user = { id: 'user-uuid-9', email: 'samir@fuseapprl.com', fullName: 'Samir', role: 'ADMIN' } as any;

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

    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const sql = prisma.$executeRaw.mock.calls[0][0].join('?');
    expect(sql).toContain('shipping_guide_number');
    expect(sql).toContain('shipping_shalom_clave');
    expect(sql).toContain('shipping_emission_source');
    const args = prisma.$executeRaw.mock.calls[0].slice(1);
    expect(args).toEqual(expect.arrayContaining(['shalom', '103149077', 'HC7N', '4827', 'manual_operator']));

    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'GUIDE_REGISTERED_MANUALLY',
        userId: 'user-uuid-9',
        targetRef: 'uuid-#1731',
        actorRole: 'ADMIN',
      }),
    );

    expect(result).toEqual(
      expect.objectContaining({
        success: true,
        emissionSource: 'manual_operator',
        guideNumber: '103149077',
        securityCode: 'HC7N',
        shalomClave: '4827',
      }),
    );
  });

  it('lee de vuelta lo persistido (query de confirmación) en lugar de confiar en el eco', async () => {
    const user = { id: 'u2', email: 'op@fuseapprl.com', fullName: 'Op', role: 'OPERATOR' } as any;
    const result = await action.execute(
      '#1731',
      { guideNumber: '103149077', securityCode: 'HC7N', shalomClave: '4827' },
      user,
    );
    // T19b: 1 lectura del courier persistido + 1 confirmación de persistencia
    // + 1 lectura del guard antifraude (fraud_hold, HU-007 CA-5) — 3 en total
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(3);
    expect(result.guideNumber).toBe('103149077'); // valor leído de la BD, no del eco del request
    expect(result.securityCode).toBe('HC7N');
    expect(result.shalomClave).toBe('4827');
  });

  it('Olva SIN PIN → registro exitoso y NINGÚN PIN persistido (Olva = domicilio, sin PIN)', async () => {
    const user = { id: 'u4', email: 'op@f.c', fullName: 'Op', role: 'OPERATOR' } as any;

    // #1727: modalidad 453 → Olva (sin courier persistida en el pedido)
    const result = await action.execute('#1727', { guideNumber: '46003610-26' }, user);

    expect(result.success).toBe(true);
    expect(result.carrier).toBe('olva');
    expect(result.guideNumber).toBe('46003610-26');
    expect(result.securityCode).toBeFalsy();
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const args = prisma.$executeRaw.mock.calls[0].slice(1);
    // [carrier, guide, security, document, source, oseId, orderId]
    expect(args[0]).toBe('olva');
    expect(args[2]).toBeNull(); // shipping_security_code queda NULL, nunca fabricado
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: 'GUIDE_REGISTERED_MANUALLY' }),
    );
  });

  it('Olva CON PIN en el body → lo IGNORA: no lo persiste ni lo devuelve (cero datos fabricados)', async () => {
    const user = { id: 'u5', email: 'op@f.c', fullName: 'Op', role: 'OPERATOR' } as any;

    const result = await action.execute(
      '#1727',
      { guideNumber: '46003610-26', securityCode: '1234' },
      user,
    );

    expect(result.success).toBe(true);
    expect(result.securityCode).toBeFalsy(); // nunca «1234»
    const args = prisma.$executeRaw.mock.calls[0].slice(1);
    expect(args[2]).toBeNull(); // el PIN enviado para Olva no se persiste
    expect(JSON.stringify(result)).not.toContain('1234');
  });

  it('Shalom SIN PIN → 400 honesto (el PIN del portal es obligatorio SOLO para Shalom)', async () => {
    const user = { id: 'u6', email: 'op@f.c', fullName: 'Op', role: 'OPERATOR' } as any;

    await expect(
      action.execute('#1731', { guideNumber: '103149077' }, user),
    ).rejects.toThrow(BadRequestException);
    await expect(
      action.execute('#1731', { guideNumber: '103149077' }, user),
    ).rejects.toThrow(/PIN/);
    // sin persistir ni auditar nada
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('S25: Shalom SIN shalomClave o con clave inválida → 400 honesto sin persistir ni auditar', async () => {
    const user = { id: 'u6b', email: 'op@f.c', fullName: 'Op', role: 'OPERATOR' } as any;

    await expect(
      action.execute('#1731', { guideNumber: '103149077', securityCode: 'P7H7' }, user),
    ).rejects.toThrow(/SHALOM_CLAVE_REQUIRED/);

    for (const bad of ['123', 'abcd', '1111', '1234', '2026']) {
      await expect(
        action.execute('#1731', { guideNumber: '103149077', securityCode: 'P7H7', shalomClave: bad }, user),
      ).rejects.toThrow(/SHALOM_CLAVE_INVALID/);
    }
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('rechaza guideNumber vacío con BadRequest', async () => {
    const user = { id: 'u2', email: 'op@f.c', fullName: 'Op', role: 'OPERATOR' } as any;
    await expect(action.execute('#1731', { guideNumber: '' }, user)).rejects.toThrow(
      BadRequestException,
    );
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('retorna NotFoundException para orden inexistente', async () => {
    const user = { id: 'u2', email: 'op@f.c', fullName: 'Op', role: 'OPERATOR' } as any;
    await expect(action.execute('#9999', { guideNumber: 'X' }, user)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('valida el PIN Shalom EN EL SERVIDOR: alfanumérico de 4 (p. ej. P7H7) → lo acepta; cualquier otra forma → 400 honesto sin persistir', async () => {
    const user = { id: 'u3', email: 'op@f.c', fullName: 'Op', role: 'OPERATOR' } as any;

    // Forma real del PIN del portal Shalom: 4 alfanuméricos
    const ok = await action.execute(
      '#1731',
      { guideNumber: '103149077', securityCode: 'P7H7', shalomClave: '4827' },
      user,
    );
    expect(ok.success).toBe(true);
    expect(ok.securityCode).toBe('P7H7');
    expect(ok.shalomClave).toBe('4827');
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);

    // Mal formado → BadRequest (400) con mensaje honesto, sin tocar la BD
    for (const bad of ['P7H', 'P7H77', 'P-7H', 'PIN 7', 'PIN']) {
      await expect(
        action.execute('#1731', { guideNumber: '103149077', securityCode: bad, shalomClave: '4827' }, user),
      ).rejects.toThrow(BadRequestException);
      await expect(
        action.execute('#1731', { guideNumber: '103149077', securityCode: bad, shalomClave: '4827' }, user),
      ).rejects.toThrow(/PIN/);
    }
    // solo el intento válido llegó a persistirse
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(audit.write).toHaveBeenCalledTimes(1);
  });

  // --- Prevención DATA LOSS #1731 (2026-11-24) ---------------------------
  // El PDF que Olva devuelve en la emisión es IRRECUPERABLE: el registro
  // solo expone GET /v1/shipping-records/cart/{cartId}/label (por carrito,
  // perdido) y el portal público devuelve vacío para TODA guía. Por eso el
  // registro manual nunca destruye un documento persistido sin sustituto.
  const KEPT_DOC = 'data:application/pdf;base64,JVBERi0xLjcK';
  const olvaUser = { id: 'u9', email: 'op@f.c', fullName: 'Op', role: 'OPERATOR' } as any;

  it('conserva el documento courier persistido al re-registrar la MISMA guía sin documento nuevo', async () => {
    const statePrisma = makeStatefulPrisma(buildOrders(), {
      shipping_carrier: 'olva',
      shipping_guide_number: '46003746-26',
      shipping_document_url: KEPT_DOC,
    });
    const stateAction = new RegisterGuideFlowAction(statePrisma as any, audit);

    const result = await stateAction.execute(
      '#1731',
      { guideNumber: '46003746-26', securityCode: '1234' },
      olvaUser,
    );

    expect(statePrisma.$executeRaw).toHaveBeenCalledTimes(1);
    const args = statePrisma.$executeRaw.mock.calls[0].slice(1);
    expect(args[3]).toBeNull(); // shipping_shalom_clave queda null para Olva
    expect(args[4]).toBe(KEPT_DOC); // shipping_document_url NO se pisó con null
    expect(result.documentUrl).toBe(KEPT_DOC);
  });

  it('conserva el documento cuando la guía está oculta (columna vacía): un run e2e interrumpido no pierde el PDF', async () => {
    const statePrisma = makeStatefulPrisma(buildOrders(), {
      shipping_carrier: 'olva',
      shipping_guide_number: '',
      shipping_document_url: KEPT_DOC,
    });
    const stateAction = new RegisterGuideFlowAction(statePrisma as any, audit);

    const result = await stateAction.execute(
      '#1731',
      { guideNumber: 'TEST-REG-0001', securityCode: '1234' },
      olvaUser,
    );

    const args = statePrisma.$executeRaw.mock.calls[0].slice(1);
    expect(args[4]).toBe(KEPT_DOC); // el PDF sobrevive aunque la guía esté oculta
    expect(result.documentUrl).toBe(KEPT_DOC);
  });

  it('descarta el documento al registrar una guía DISTINTA (nunca sirve el PDF de otra guía)', async () => {
    const statePrisma = makeStatefulPrisma(buildOrders(), {
      shipping_carrier: 'olva',
      shipping_guide_number: '46003746-26',
      shipping_document_url: KEPT_DOC,
    });
    const stateAction = new RegisterGuideFlowAction(statePrisma as any, audit);

    const result = await stateAction.execute(
      '#1731',
      { guideNumber: '99999999-26', securityCode: '1234' },
      olvaUser,
    );

    const args = statePrisma.$executeRaw.mock.calls[0].slice(1);
    expect(args[4]).toBeNull(); // guía distinta → el PDF viejo ya no corresponde
    expect(result.documentUrl ?? null).toBeNull();
  });
});

/**
 * HU-007 CA-5 / FT-004 RF-006 — «bloqueo por contracargo» sobre las acciones
 * de GUÍA: un pedido en retención NO puede emitir ni registrar guía. El guard
 * corre ANTES de cualquier llamada externa (courier ni Shopify) y responde con
 * el mensaje de negocio exacto, sin código técnico.
 */
describe('Retención por contracargo — bloqueo de guía (HU-007 CA-5 / RF-006)', () => {
  const user = {
    id: 'user-uuid-9',
    email: 'samir@fuseapprl.com',
    fullName: 'Samir',
    role: 'Ow',
  } as any;

  const heldPrisma = (orders: any[], held: boolean) =>
    ({
      orderJournal: { findMany: jest.fn().mockResolvedValue(orders) },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn(async (strings: TemplateStringsArray) =>
        strings.join('?').includes('fraud_hold')
          ? [{ fraud_hold: held, fraud_hold_reason: held ? 'Contracargo confirmado' : null }]
          : []),
    }) as any;

  it('emit-guide en pedido retenido → 400 con el mensaje de negocio y CERO llamadas externas', async () => {
    const prisma = heldPrisma(buildOrders(), true);
    const olva = { createShipmentWithDetails: jest.fn() };
    const shalom = { createShipment: jest.fn() };
    const detailsProvider = { getDetails: jest.fn() };
    const audit = { write: jest.fn() };
    const action = new EmitGuideFlowAction(
      prisma,
      olva as any,
      shalom as any,
      detailsProvider as any,
      audit as any,
    );

    await expect(action.execute('#1731', user)).rejects.toThrow(
      'Pedido en retención por contracargo — libéralo antes de continuar',
    );

    expect(detailsProvider.getDetails).not.toHaveBeenCalled();
    expect(olva.createShipmentWithDetails).not.toHaveBeenCalled();
    expect(shalom.createShipment).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('register-guide en pedido retenido → 400 sin persistir la guía manual', async () => {
    const prisma = heldPrisma(buildOrders(), true);
    const audit = { write: jest.fn() };
    const action = new RegisterGuideFlowAction(prisma, audit as any);

    await expect(
      action.execute('#1731', { guideNumber: '46003999-26', securityCode: '1234' }, user),
    ).rejects.toThrow('Pedido en retención por contracargo — libéralo antes de continuar');

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });
});

describe('S33 — findOrderInWindow más allá de la ventana de 50 (página 2+, ej. TK08-1065)', () => {
  it('si la orden no está en findMany(50), hace fallback a findFirst por orderNumber o bsaleSerialNumber', async () => {
    const page1 = [makeOrder('#1800'), makeOrder('#1799')];
    const page2Order = makeOrder('TK08-1065', {
      id: '00000000-0000-0000-0000-000000001065',
      bsaleSerialNumber: 'TK08-1065',
    });

    const prismaByOrderNumber: any = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue(page1),
        findFirst: jest.fn().mockResolvedValueOnce(page2Order),
      },
      $executeRaw: jest.fn(),
      $queryRaw: jest.fn(),
    };
    const foundDirect = await findOrderInWindow(prismaByOrderNumber, 'TK08-1065');
    expect(foundDirect).toEqual({ order: page2Order, idx: page1.length });
    expect(prismaByOrderNumber.orderJournal.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orderNumber: 'TK08-1065' } }),
    );

    const bySerial = makeOrder('BSALE-7788', {
      id: '00000000-0000-0000-0000-000000007788',
      bsaleSerialNumber: 'TK08-1065',
    });
    const prismaBySerial: any = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue(page1),
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(bySerial),
      },
      $executeRaw: jest.fn(),
      $queryRaw: jest.fn(),
    };
    const foundSerial = await findOrderInWindow(prismaBySerial, 'TK08-1065');
    expect(foundSerial).toEqual({ order: bySerial, idx: page1.length });
    expect(prismaBySerial.orderJournal.findFirst).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ where: { bsaleSerialNumber: 'TK08-1065' } }),
    );

    const prismaMissing: any = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue(page1),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      $executeRaw: jest.fn(),
      $queryRaw: jest.fn(),
    };
    await expect(findOrderInWindow(prismaMissing, 'TK08-9999')).rejects.toThrow(NotFoundException);
  });
});

describe('S36-PHONE — EmitGuideFlowAction prioriza orders_journal.customer_phone normalizado sobre Shopify', () => {
  it('lee customer_phone de orders_journal y envía 9 dígitos limpios a Shalom aunque Shopify tenga otro teléfono o +51', async () => {
    const order1741 = makeOrder('#1741', {
      id: '00000000-0000-0000-0000-000000001741',
      shippingServiceVariantId: 454,
    });
    const prisma: any = {
      orderJournal: { findMany: jest.fn().mockResolvedValue([order1741]) },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        if (sql.includes('fraud_hold')) return [{ fraud_hold: false }];
        if (sql.includes('customer_phone')) return [{ customer_phone: '903147673' }];
        if (sql.includes('shipping_guide_number') && sql.includes('shipping_document_url') && !sql.includes('shipping_shalom_clave')) {
          return [];
        }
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
    const detailsProviderMock = {
      getDetails: jest.fn().mockResolvedValue({
        ...baseDetails,
        receiverPhone: '+51 900 000 111',
      }),
    };
    const audit = { write: jest.fn().mockResolvedValue(undefined) };
    const action = new EmitGuideFlowAction(
      prisma,
      {} as any,
      shalom as any,
      detailsProviderMock as any,
      audit as any,
    );

    await action.execute(
      '#1741',
      { id: 'u1', email: 'op@fuse.test', fullName: 'Op', role: 'OPERATOR' } as any,
      'shalom',
      { shalomClave: '4827' },
    );

    expect(shalom.createShipment).toHaveBeenCalledWith(
      expect.objectContaining({ receiverPhone: '903147673' }),
    );
  });

  it('cuando customer_phone está vacío, normaliza delivery.receiverPhone (+51/espacios → 9 dígitos)', async () => {
    const order1741 = makeOrder('#1741', {
      id: '00000000-0000-0000-0000-000000001741',
      shippingServiceVariantId: 454,
    });
    const prisma: any = {
      orderJournal: { findMany: jest.fn().mockResolvedValue([order1741]) },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        if (sql.includes('fraud_hold')) return [{ fraud_hold: false }];
        if (sql.includes('customer_phone')) return [{ customer_phone: null }];
        if (sql.includes('shipping_guide_number') && sql.includes('shipping_document_url') && !sql.includes('shipping_shalom_clave')) {
          return [];
        }
        return [];
      }),
    };
    const shalom = {
      createShipment: jest.fn().mockResolvedValue({
        success: true,
        trackingNumber: '106612405',
        guideNumber: '106612405',
        costPen: 12,
        securityCode: 'PTT7',
      }),
    };
    const detailsProviderMock = {
      getDetails: jest.fn().mockResolvedValue({
        ...baseDetails,
        receiverPhone: '+51 903-147-673',
      }),
    };
    const audit = { write: jest.fn().mockResolvedValue(undefined) };
    const action = new EmitGuideFlowAction(
      prisma,
      {} as any,
      shalom as any,
      detailsProviderMock as any,
      audit as any,
    );

    await action.execute(
      '#1741',
      { id: 'u1', email: 'op@fuse.test', fullName: 'Op', role: 'OPERATOR' } as any,
      'shalom',
      { shalomClave: '4827' },
    );

    expect(shalom.createShipment).toHaveBeenCalledWith(
      expect.objectContaining({ receiverPhone: '903147673' }),
    );
  });
});
