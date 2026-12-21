import { BadGatewayException, BadRequestException, NotFoundException } from '@nestjs/common';
import {
  ShippingController,
  OlvaTrackingPort,
  ShipmentTrackingResponse,
} from './shipping.controller';
import { OlvaWafBlockedError } from '../../../shared/adapters/olva/olva-shipping.adapter';
import { EmitGuideFlowAction } from '../flow-actions/emit-guide.flow-action';
import { RegisterGuideFlowAction } from '../flow-actions/register-guide.flow-action';

/**
 * T19 — GET /api/shipping/shipments/:orderNumber/tracking
 *
 * Contrato de la tarjeta «Seguimiento del envío» del detalle de venta:
 *   · sin guía emitida → available:false (la vista NO pinta nada);
 *   · Shalom → lista real del portal
 *     (`GET /api/v1/service-orders/shipments/tracking`, sesión del servidor):
 *     eventos/fechas REALES de esa guía; si el portal no la devuelve →
 *     available:false con el motivo honesto;
 *   · Olva con datos reales de la courier → available:true + eventos con
 *     fecha/hora reales y etiqueta de estado en español de negocio;
 *   · la courier no devuelve datos para esa guía → available:false.
 * Nunca se inventa un evento: el endpoint solo devuelve lo que la courier
 * respondió (cero datos simulados).
 */
describe('ShippingController — seguimiento real del envío (T19)', () => {
  const ORDER = '#1727';
  const GUIDE = '46003610-26';

  const makeController = (
    row: Record<string, unknown> | null,
    port: OlvaTrackingPort,
    portal?: { fetchInTransitTracking: jest.Mock },
  ) => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue(row ? [row] : []),
    };
    const shalomPortal = portal ?? { fetchInTransitTracking: jest.fn().mockResolvedValue(null) };
    return new ShippingController(
      {} as any, // ShipmentMapperService
      {} as any, // EmitGuideFlowAction
      {} as any, // RegisterGuideFlowAction
      {} as any, // ShalomHttpClient
      {} as any, // OlvaRegistryClient
      {} as any, // ShalomSessionService
      prisma as any,
      port,
      shalomPortal as any,
      {} as any, // ShalomCatalogReadPort (catálogo/restricciones)
      {} as any, // ShalomPackageFitService (advertencia de ruta T26)
    );
  };

  const noGuidePort: OlvaTrackingPort = { trackShipment: jest.fn() };

  it('un pedido sin guía emitida responde available:false (sin tarjeta de seguimiento)', async () => {
    const controller = makeController(
      { shipping_carrier: 'olva', shipping_guide_number: null },
      noGuidePort,
    );

    const res: ShipmentTrackingResponse = await controller.trackingForOrder(ORDER);

    expect(res.available).toBe(false);
    expect(res.reason).toBe('sin_guia');
    expect(noGuidePort.trackShipment).not.toHaveBeenCalled();
  });

  it('Shalom: la lista REAL del portal devuelve eventos con fecha de la guía y estado en español', async () => {
    const portal = {
      fetchInTransitTracking: jest.fn().mockResolvedValue({
        success: true,
        message: 'Lista de envíos en tránsito.',
        data: {
          success: true,
          message: 'Lista de envíos en tránsito.',
          data: {
            items: [
              {
                guia: '#105008301',
                estado: 'EN_TRÁNSITO',
                origen: 'LOS OLIVOS',
                destino: 'MOQUEGUA',
                eventos: [
                  {
                    fecha: '2026-11-23 09:45',
                    evento: 'Carga despachada hacia el destino',
                    sede: 'LOS OLIVOS',
                  },
                  {
                    fecha: '2026-11-23 14:20',
                    evento: 'En tránsito a agencia de destino',
                    sede: 'PANAMERICANA SUR',
                  },
                ],
              },
              {
                guia: '#999999999',
                estado: 'ENTREGADO',
                eventos: [],
              },
            ],
            meta: { current_page: 1, last_page: 1, per_page: 100, total: 2 },
          },
        },
      }),
    };
    const port: OlvaTrackingPort = { trackShipment: jest.fn() };
    const controller = makeController(
      { shipping_carrier: 'shalom', shipping_guide_number: '105008301' },
      port,
      portal,
    );

    const res: ShipmentTrackingResponse = await controller.trackingForOrder('#1731');

    expect(portal.fetchInTransitTracking).toHaveBeenCalledTimes(1);
    expect(port.trackShipment).not.toHaveBeenCalled(); // la guía Shalom NO pasa por Olva
    expect(res.available).toBe(true);
    expect(res.carrier).toBe('shalom');
    expect(res.guideNumber).toBe('105008301');
    expect(res.status).toBeTruthy();
    expect(res.statusLabel).toBeTruthy();
    expect(res.events).toHaveLength(2);
    expect(res.events![0]).toEqual({
      at: '2026-11-23 09:45',
      description: 'Carga despachada hacia el destino',
      location: 'LOS OLIVOS',
    });
    // diagnóstico SOLO con la forma de la respuesta (claves/tipos, sin valores)
    expect(res).toHaveProperty('diagnostics');
  });

  it('Shalom: si la guía no está en tránsito, consulta el HISTORIAL de envíos entregados del portal y devuelve sus eventos reales', async () => {
    const portal = {
      fetchInTransitTracking: jest.fn().mockResolvedValue({
        success: true,
        data: { success: true, data: { items: [{ guia: '#999999999', estado: 'EN TRÁNSITO' }] } },
      }),
      fetchShipmentsHistory: jest.fn().mockResolvedValue({
        success: true,
        data: {
          success: true,
          data: {
            items: [
              {
                guia: '105008301',
                estado: 'ENTREGADO',
                eventos: [
                  { fecha: '2026-11-24 10:15', evento: 'Entregado al destinatario', sede: 'MOQUEGUA' },
                ],
              },
            ],
            meta: { total: 1 },
          },
        },
      }),
    };
    const controller = makeController(
      { shipping_carrier: 'shalom', shipping_guide_number: '105008301' },
      noGuidePort,
      portal,
    );

    const res = await controller.trackingForOrder('#1731');

    expect(portal.fetchInTransitTracking).toHaveBeenCalledTimes(1);
    expect(portal.fetchShipmentsHistory).toHaveBeenCalledTimes(1);
    expect(res.available).toBe(true);
    expect(res.carrier).toBe('shalom');
    expect(res.statusLabel).toBe('Entregado');
    expect(res.events).toEqual([
      { at: '2026-11-24 10:15', description: 'Entregado al destinatario', location: 'MOQUEGUA' },
    ]);
    expect(res.diagnostics).toMatchObject({ matched: true });
  });

  it('Shalom: si la guía NO está en la lista del portal → available:false honesto (nunca eventos inventados)', async () => {
    const portal = {
      fetchInTransitTracking: jest.fn().mockResolvedValue({
        success: true,
        data: {
          success: true,
          data: { items: [{ guia: '#999999999', estado: 'ENTREGADO', eventos: [] }], meta: { total: 1 } },
        },
      }),
    };
    const controller = makeController(
      { shipping_carrier: 'shalom', shipping_guide_number: '105008301' },
      noGuidePort,
      portal,
    );

    const res = await controller.trackingForOrder('#1731');

    expect(res.available).toBe(false);
    expect(res.reason).toBe('sin_datos_de_la_courier');
    expect(res.events).toBeUndefined();
  });

  it('Shalom: si el portal no responde → available:false (el panel nunca se rompe)', async () => {
    const portal = {
      fetchInTransitTracking: jest.fn().mockResolvedValue(null),
    };
    const controller = makeController(
      { shipping_carrier: 'shalom', shipping_guide_number: '105008301' },
      noGuidePort,
      portal,
    );

    const res = await controller.trackingForOrder('#1731');

    expect(res.available).toBe(false);
    expect(res.reason).toBe('sin_datos_de_la_courier');
  });

  it('con guía Olva y datos reales devuelve los eventos con fecha y estado en español', async () => {
    const port: OlvaTrackingPort = {
      trackShipment: jest.fn().mockResolvedValue({
        carrier: 'olva',
        tracking_number: GUIDE,
        remito: '46003610',
        anio: '2026',
        status: 'in_transit',
        status_raw: 'EN RUTA A SEDE DESTINO',
        estimated_delivery: '2026-11-23T08:30:00-05:00',
        events: [
          {
            timestamp: '2026-11-22T09:45:00-05:00',
            description: 'Carga despachada hacia Chiclayo',
            location: 'PANAMERICANA NORTE',
          },
          {
            timestamp: '2026-11-22T14:20:00-05:00',
            description: 'En tránsito hacia la sede destino',
            location: 'TRUJILLO',
          },
        ],
      }),
    };
    const controller = makeController(
      { shipping_carrier: 'olva', shipping_guide_number: GUIDE },
      port,
    );

    const res = await controller.trackingForOrder(ORDER);

    expect(port.trackShipment).toHaveBeenCalledWith(GUIDE);
    expect(res.available).toBe(true);
    expect(res.carrier).toBe('olva');
    expect(res.guideNumber).toBe(GUIDE);
    expect(res.status).toBe('in_transit');
    expect(res.statusLabel).toBe('En camino al destino');
    expect(res.estimatedDelivery).toBe('2026-11-23T08:30:00-05:00');
    expect(res.events).toHaveLength(2);
    expect(res.events![0]).toEqual({
      at: '2026-11-22T09:45:00-05:00',
      description: 'Carga despachada hacia Chiclayo',
      location: 'PANAMERICANA NORTE',
    });
  });

  it('cuando la courier no tiene datos para la guía responde available:false (nunca un placeholder)', async () => {
    const port: OlvaTrackingPort = { trackShipment: jest.fn().mockResolvedValue(null) };
    const controller = makeController(
      { shipping_carrier: 'olva', shipping_guide_number: GUIDE },
      port,
    );

    const res = await controller.trackingForOrder(ORDER);

    expect(res.available).toBe(false);
    expect(res.reason).toBe('sin_datos_de_la_courier');
    expect(res.events).toBeUndefined();
  });

  it('un fallo del adaptador se traduce en available:false (el panel nunca se rompe)', async () => {
    const port: OlvaTrackingPort = {
      trackShipment: jest.fn().mockRejectedValue(new Error('red caída')),
    };
    const controller = makeController(
      { shipping_carrier: 'olva', shipping_guide_number: GUIDE },
      port,
    );

    const res = await controller.trackingForOrder(ORDER);

    expect(res.available).toBe(false);
    expect(res.reason).toBe('sin_datos_de_la_courier');
  });
});

describe('ShippingController — tracking Shalom autenticado vía /rastrea/estados (T26 / S22)', () => {
  it('usa shipping_ose_id y fetchRastreaEstados cuando la guía no aparece en tránsito ni en historial', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          shipping_carrier: 'shalom',
          shipping_guide_number: '106612405',
          shipping_ose_id: '108614515',
        },
      ]),
    };
    const shalomPortal = {
      fetchInTransitTracking: jest.fn().mockResolvedValue({ success: true, data: { items: [] } }),
      fetchShipmentsHistory: jest.fn().mockResolvedValue({ success: true, data: { items: [] } }),
      fetchRastreaEstados: jest.fn().mockResolvedValue({
        success: true,
        message: 'En tránsito',
        data: {
          origen: { fecha: '2026-12-01 09:00:00', sede: 'LOS OLIVOS' },
          transito: { fecha: '2026-12-02 14:20:00', sede: 'TRUJILLO' },
        },
      }),
    };
    const controller = new ShippingController(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      prisma as any,
      { trackShipment: jest.fn() },
      shalomPortal as any,
      {} as any,
      {} as any,
    );

    const res = await controller.trackingForOrder('#1744');

    expect(shalomPortal.fetchRastreaEstados).toHaveBeenCalledWith(108614515);
    expect(res.available).toBe(true);
    expect(res.carrier).toBe('shalom');
    expect(res.statusLabel).toBe('En camino al destino');
    expect(res.events).toHaveLength(2);
    expect(res.events![0]).toMatchObject({
      at: '2026-12-01 09:00:00',
      location: 'LOS OLIVOS',
    });
  });
});

describe('ShippingController — updateShalomClave (T29 / S25)', () => {
  const user = { id: 'u1', email: 'op@fuse.test', fullName: 'Operador', role: 'OPERATOR' } as any;

  const makeController = (row: Record<string, unknown> | null, updatePickupCodeMock?: jest.Mock) => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue(row ? [row] : []),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    const shalomPort = {
      getProductCatalog: jest.fn(),
      getAgencyRestrictions: jest.fn(),
      updatePickupCode: updatePickupCodeMock ?? jest.fn().mockResolvedValue(true),
    };
    const audit = { write: jest.fn().mockResolvedValue(undefined) };
    const controller = new ShippingController(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      prisma as any,
      { trackShipment: jest.fn() },
      {} as any,
      shalomPort as any,
      {} as any,
      audit as any,
    );
    return { controller, prisma, shalomPort, audit };
  };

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
    prisma.$executeRaw.mockImplementation(async () => {
      callOrder.push('db');
      return 1;
    });

    const res = await controller.updateShalomClave('#1744', user, { shalomClave: '4827' });

    expect(callOrder).toEqual(['shalom', 'db']);
    expect(shalomPort.updatePickupCode).toHaveBeenCalledWith(
      '106612405',
      'PTT7',
      '4827',
      expect.objectContaining({ emissionDate: null, destinatarioDocument: null }),
    );
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const args = prisma.$executeRaw.mock.calls[0].slice(1);
    expect(args).toContain('4827');
    expect(res).toMatchObject({
      success: true,
      guideNumber: '106612405',
      carrier: 'shalom',
      shalomClave: '4827',
    });
  });
});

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
      orderJournal: { findMany: jest.fn().mockResolvedValue([order]) },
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
        orderJournal: { findMany: jest.fn().mockResolvedValue([order]) },
        $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
          const sql = strings.join('?');
          if (sql.includes('fraud_hold')) return [{ fraud_hold: false }];
          if (sql.includes('SELECT shipping_carrier, shipping_guide_number, shipping_document_url')) return [];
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
    const args = olvaPrisma.$executeRaw.mock.calls[0].slice(1);
    expect(args[2]).toBeNull(); // shipping_security_code
    expect(args[3]).toBeNull(); // shipping_shalom_clave
  });
});

describe('S33 — Órdenes en página 2+ (ej. TK08-1065) en listShipments(?orderNumber=) y trackingForOrder', () => {
  it('GET /shipping/shipments?orderNumber=TK08-1065 pasa el filtro al mapper y devuelve el envío mapeado', async () => {
    const mappedItem = {
      id: 'ord-tk08-1065',
      orderNumber: 'TK08-1065',
      carrier: 'olva',
      guideNumber: '3287402-26',
    };
    const mapper = {
      listShipments: jest.fn().mockResolvedValue({ total: 1, items: [mappedItem] }),
    };
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([]) };
    const controller = new ShippingController(
      mapper as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      prisma as any,
      { trackShipment: jest.fn() },
      {} as any,
      {} as any,
      { tierLabel: jest.fn().mockReturnValue(null), defaultPackage: jest.fn() } as any,
    );

    const res = await (controller as any).listShipments('TK08-1065');

    expect(mapper.listShipments).toHaveBeenCalledWith('TK08-1065');
    expect(res.total).toBe(1);
    expect(res.items[0]).toMatchObject({
      orderNumber: 'TK08-1065',
      carrier: 'olva',
      guideNumber: '3287402-26',
    });
  });

  it('trackingForOrder encuentra TK08-1065 por orderNumber o bsaleSerialNumber y devuelve eventos Olva', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([
        { shipping_carrier: 'olva', shipping_guide_number: '3287402-26', shipping_ose_id: null },
      ]),
    };
    const olvaPort: OlvaTrackingPort = {
      trackShipment: jest.fn().mockResolvedValue({
        carrier: 'olva',
        tracking_number: '3287402-26',
        remito: '3287402',
        anio: '26',
        status: 'Recepcionado',
        status_raw: 'RECEPCIONADO',
        estimated_delivery: null,
        events: [
          {
            timestamp: '2026-12-04T19:55:36+00:00',
            description: 'Recepcionado',
            location: 'LIMA',
          },
        ],
      }),
    };
    const controller = new ShippingController(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      prisma as any,
      olvaPort,
      {} as any,
      {} as any,
      {} as any,
    );

    const res = await controller.trackingForOrder('TK08-1065');

    const sql = String(prisma.$queryRaw.mock.calls[0][0].join('?'));
    expect(sql).toContain('bsaleSerialNumber');
    expect(olvaPort.trackShipment).toHaveBeenCalledWith('3287402-26');
    expect(res.available).toBe(true);
    expect(res.guideNumber).toBe('3287402-26');
    expect(res.events).toHaveLength(1);
  });
});

describe('S35-API — Detección WAF Olva + snapshot desde extensión FUSE × Olva', () => {
  it('devuelve reason:bloqueado_por_waf con trackingUrl cuando Olva responde WAF 202 y no hay snapshot en BD', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          shipping_carrier: 'olva',
          shipping_guide_number: '3287402',
          shipping_ose_id: null,
          shipping_tracking_snapshot: null,
        },
      ]),
    };
    const olvaPort: OlvaTrackingPort = {
      trackShipment: jest.fn().mockRejectedValue(new OlvaWafBlockedError('HTTP 202 sgcaptcha', 202)),
    };
    const controller = new ShippingController(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      prisma as any,
      olvaPort,
      {} as any,
      {} as any,
      {} as any,
    );

    const shortYear = new Date().getFullYear().toString().slice(-2);
    const res = await controller.trackingForOrder('TK08-1065');

    expect(res.available).toBe(false);
    expect(res.reason).toBe('bloqueado_por_waf');
    expect(res.guideNumber).toBe(`3287402-${shortYear}`);
    expect((res as any).trackingUrl).toBe(
      `https://tracking.olvacourier.com/?q=${encodeURIComponent(`3287402-${shortYear}`)}`,
    );
  });

  it('sirve shipping_tracking_snapshot persistido cuando live tracking falla por WAF 202 o devuelve null', async () => {
    const snapshot = {
      trackingNumber: '3287402-26',
      status: 'Recepcionado',
      statusLabel: 'Recepcionado',
      estimatedDelivery: null,
      events: [{ at: '2026-12-04T19:55:36+00:00', description: 'Recepcionado', location: 'LIMA' }],
      source: 'fuse_x_olva_extension',
      syncedAt: '2026-12-06T00:10:00.000Z',
    };
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          shipping_carrier: 'olva',
          shipping_guide_number: '3287402-26',
          shipping_ose_id: null,
          shipping_tracking_snapshot: snapshot,
        },
      ]),
    };
    const olvaWaf: OlvaTrackingPort = {
      trackShipment: jest.fn().mockRejectedValue(new OlvaWafBlockedError()),
    };
    const controllerWaf = new ShippingController(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      prisma as any,
      olvaWaf,
      {} as any,
      {} as any,
      {} as any,
    );

    const resWaf = await controllerWaf.trackingForOrder('TK08-1065');
    expect(resWaf).toMatchObject({
      available: true,
      orderNumber: 'TK08-1065',
      carrier: 'olva',
      guideNumber: '3287402-26',
      trackingUrl: 'https://tracking.olvacourier.com/?q=3287402-26',
      status: 'Recepcionado',
      statusLabel: 'Recepcionado',
      source: 'fuse_x_olva_extension',
      syncedAt: '2026-12-06T00:10:00.000Z',
      events: [{ at: '2026-12-04T19:55:36+00:00', description: 'Recepcionado', location: 'LIMA' }],
    });

    const olvaNull: OlvaTrackingPort = { trackShipment: jest.fn().mockResolvedValue(null) };
    const controllerNull = new ShippingController(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      prisma as any,
      olvaNull,
      {} as any,
      {} as any,
      {} as any,
    );
    const resNull = await controllerNull.trackingForOrder('TK08-1065');
    expect(resNull.available).toBe(true);
    expect((resNull as any).source).toBe('fuse_x_olva_extension');
  });

  it('POST /shipments/:orderNumber/olva-tracking-snapshot normaliza rawPayload real de Olva y persiste shipping_tracking_snapshot en JSONB', async () => {
    const order = { id: 'uuid-1065', orderNumber: 'TK08-1065' };
    const prisma = {
      orderJournal: { findMany: jest.fn().mockResolvedValue([order]) },
      $queryRaw: jest.fn().mockResolvedValue([{ shipping_guide_number: '3287402-26', shipping_carrier: 'olva' }]),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    const audit = { write: jest.fn().mockResolvedValue(undefined) };
    const controller = new ShippingController(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      prisma as any,
      { trackShipment: jest.fn() },
      {} as any,
      {} as any,
      {} as any,
      audit as any,
    );

    const res = await (controller as any).saveOlvaTrackingSnapshot(
      'TK08-1065',
      {
        rawPayload: {
          success: true,
          data: {
            tracking: { number: '26-03287402', destinationAddress: 'LINCE, LIMA' },
            currentStatus: { code: 'RECEPCIONADO', name: 'Recepcionado', date: '2026-12-04T19:55:36+00:00' },
            timeline: [
              { code: 'ORIGEN', name: 'Origen', legend: 'En curso', completed: false, macro: { detail: 'LIMA' } },
            ],
          },
        },
      },
      { id: 'u1', email: 'op@fuse.test', role: 'OPERATOR' } as any,
    );

    expect(res).toMatchObject({
      ok: true,
      orderNumber: 'TK08-1065',
      trackingNumber: '3287402-26',
      status: 'Recepcionado',
    });
    expect(res.eventsCount).toBeGreaterThanOrEqual(2);
    expect(typeof res.syncedAt).toBe('string');
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const sql = String(prisma.$executeRaw.mock.calls[0][0].join('?'));
    expect(sql).toContain('shipping_tracking_snapshot');
    const savedJson = JSON.parse(prisma.$executeRaw.mock.calls[0][1]);
    expect(savedJson).toMatchObject({
      trackingNumber: '3287402-26',
      status: 'Recepcionado',
      source: 'fuse_x_olva_extension',
    });
  });
});
