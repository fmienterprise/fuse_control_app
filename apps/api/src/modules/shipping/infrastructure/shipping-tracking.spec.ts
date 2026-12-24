import {
  ShippingController,
  OlvaTrackingPort,
  ShipmentTrackingResponse,
} from './shipping.controller';
import {
  makeTrackingController,
  makeTrackingControllerWithPrisma,
} from './shipping-tracking.harness';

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
  ) => makeTrackingController(row, port, portal).controller;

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
    const controller = makeTrackingControllerWithPrisma(
      prisma,
      { trackShipment: jest.fn() },
      shalomPortal,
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
