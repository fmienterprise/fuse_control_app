import { ConfigService } from '@nestjs/config';
import {
  OlvaShippingAdapter,
  OlvaWafBlockedError,
  normalizeOlvaTracking,
} from './olva-shipping.adapter';

import { applySenderEnv, clearSenderEnv } from './olva-shipping.harness';

beforeEach(() => applySenderEnv());
afterEach(() => clearSenderEnv());

describe('OlvaShippingAdapter — seguimiento REAL (T19: jamás eventos inventados)', () => {
  const trackingConfig = {
    get: jest.fn((key: string) =>
      key === 'OLVA_TRACKING_URL' ? 'https://tracking.olvacourier.com' : null,
    ),
  } as unknown as ConfigService;

  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;

  const okJson = (body: unknown) => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
  });
  const notFoundHtml = () => ({
    ok: false,
    status: 404,
    text: async () => '<!DOCTYPE html><html lang="es"><body>404</body></html>',
  });

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('consulta el endpoint documentado GET /v1/tracking y devuelve los eventos reales', async () => {
    fetchMock.mockResolvedValueOnce(
      okJson({
        success: true,
        carrier: 'olva',
        tracking_number: '46003610-26',
        remito: '46003610',
        year: 2026,
        status: 'in_transit',
        status_raw: 'EN RUTA A SEDE DESTINO',
        estimated_delivery: '2026-11-23T08:30:00-05:00',
        events: [
          {
            timestamp: '2026-11-22T09:45:00-05:00',
            description: 'Carga despachada hacia Chiclayo',
            location: 'PANAMERICANA NORTE',
          },
        ],
      }),
    );

    const adapter = new OlvaShippingAdapter(trackingConfig);
    const tracking = await adapter.trackShipment('46003610-26');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain('https://tracking.olvacourier.com/v1/tracking?');
    expect(url).toContain('carrier=olva');
    expect(url).toContain('number=46003610-26');
    expect(tracking).not.toBeNull();
    expect(tracking.status).toBe('in_transit');
    expect(tracking.status_raw).toBe('EN RUTA A SEDE DESTINO');
    expect(tracking.estimated_delivery).toBe('2026-11-23T08:30:00-05:00');
    expect(tracking.events).toHaveLength(1);
    expect(tracking.events[0].timestamp).toBe('2026-11-22T09:45:00-05:00');
    expect(tracking.events[0].description).toBe('Carga despachada hacia Chiclayo');
    expect(tracking.events[0].location).toBe('PANAMERICANA NORTE');
  });

  it('si el endpoint documentado no existe, usa el endpoint público real del portal de tracking', async () => {
    fetchMock
      .mockResolvedValueOnce(notFoundHtml())
      .mockResolvedValueOnce(
        okJson({
          success: true,
          data: {
            estado: 'ENTREGADO',
            historial: [
              { fecha: '22/11/2026 10:15', titulo: 'Entregado en destino', sede: 'CHICLAYO' },
            ],
          },
        }),
      );

    const adapter = new OlvaShippingAdapter(trackingConfig);
    const tracking = await adapter.trackShipment('46003610-26');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const liveUrl = String(fetchMock.mock.calls[1][0]);
    expect(liveUrl).toContain('action=olva_get_tracking');
    expect(liveUrl).toContain('tracking=46003610');
    expect(liveUrl).toContain('emision=26');
    expect(tracking).not.toBeNull();
    expect(tracking.status).toBe('ENTREGADO');
    expect(tracking.events[0].description).toBe('Entregado en destino');
    expect(tracking.events[0].location).toBe('CHICLAYO');
    expect(tracking.events[0].timestamp).toBe('22/11/2026 10:15');
  });

  it('sin datos reales devuelve null (la vista oculta la tarjeta): cero eventos inventados', async () => {
    fetchMock
      .mockResolvedValueOnce(notFoundHtml())
      .mockResolvedValueOnce(
        okJson({ success: false, data: { msg: 'No se encontró información para el criterio.' } }),
      );

    const adapter = new OlvaShippingAdapter(trackingConfig);
    const tracking = await adapter.trackShipment('46003610-26');

    expect(tracking).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('un cliente HTTP inyectado sin datos reales también devuelve null (nunca el fallback fabricado)', async () => {
    const mockClient = {
      get: jest.fn().mockResolvedValue({}),
      post: jest.fn(),
      delete: jest.fn(),
    };
    const adapter = new OlvaShippingAdapter(trackingConfig, mockClient);

    expect(await adapter.trackShipment('46003610-26')).toBeNull();
    expect(mockClient.get).toHaveBeenCalledWith(expect.stringContaining('number=46003610-26'));
  });

  it('T33 (S29): parsea el payload REAL de admin-ajax olva_get_tracking (currentStatus + timeline[].name/legend/macro.detail) para 3275316 -> 3275316-26', async () => {
    const shortYear = new Date().getFullYear().toString().slice(-2);
    fetchMock
      .mockResolvedValueOnce(notFoundHtml())
      .mockResolvedValueOnce(
        okJson({
          success: true,
          data: {
            tracking: {
              number: '26-03275316',
              destinationAddress: 'LINCE, LIMA',
            },
            currentStatus: {
              code: 'RECEPCIONADO',
              name: 'Recepcionado',
              date: '2026-12-04T19:55:36+00:00',
            },
            timeline: [
              {
                code: 'ORIGEN',
                name: 'Origen',
                legend: 'En curso',
                order: 1,
                completed: false,
                macro: { code: 'ORIGEN', name: 'Origen', detail: 'LIMA' },
              },
              {
                code: 'DESTINO',
                name: 'Destino',
                legend: 'Pendiente',
                order: 2,
                completed: false,
                macro: { code: 'DESTINO', name: 'Destino', detail: 'LINCE' },
              },
            ],
          },
        }),
      );

    const adapter = new OlvaShippingAdapter(trackingConfig);
    const tracking = await adapter.trackShipment('3275316');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const liveUrl = String(fetchMock.mock.calls[1][0]);
    expect(liveUrl).toContain('action=olva_get_tracking');
    expect(liveUrl).toContain('tracking=3275316');
    expect(liveUrl).toContain(`emision=${shortYear}`);

    expect(tracking).not.toBeNull();
    expect(tracking.tracking_number).toBe(`3275316-${shortYear}`);
    expect(tracking.status).toBe('Recepcionado');
    expect(tracking.status_raw).toBe('RECEPCIONADO');
    expect(tracking.events.length).toBeGreaterThanOrEqual(2);
    expect(tracking.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          timestamp: '2026-12-04T19:55:36+00:00',
          description: 'Recepcionado',
          status: 'RECEPCIONADO',
        }),
        expect.objectContaining({
          description: 'Origen · En curso',
          location: 'LIMA',
          status: 'ORIGEN',
        }),
      ]),
    );
    // La etapa futura puramente pendiente no se muestra como evento ocurrido
    expect(tracking.events.some((e: any) => e.description.includes('Destino · Pendiente'))).toBe(false);
  });

  it('T33 (S29): normalizeOlvaTracking soporta timeline con eventos anidados (events/details) y currentStatus sin timeline', () => {
    const withNested = normalizeOlvaTracking(
      {
        success: true,
        data: {
          currentStatus: { code: 'EN_RUTA', name: 'En ruta', date: '2026-12-05T10:00:00+00:00' },
          timeline: [
            {
              code: 'ORIGEN',
              name: 'Origen',
              legend: 'Completado',
              completed: true,
              macro: { code: 'ORIGEN', name: 'Origen', detail: 'LIMA' },
              details: [
                {
                  date: '2026-12-04T19:55:36+00:00',
                  description: 'Recepcionado en sede Lima',
                },
              ],
            },
          ],
        },
      },
      '3275316-26',
      '3275316',
      '26',
    );
    expect(withNested).not.toBeNull();
    expect(withNested!.status).toBe('En ruta');
    expect(withNested!.status_raw).toBe('EN_RUTA');
    expect(withNested!.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          timestamp: '2026-12-04T19:55:36+00:00',
          description: 'Recepcionado en sede Lima',
          location: 'LIMA',
        }),
      ]),
    );

    const statusOnly = normalizeOlvaTracking(
      {
        success: true,
        data: {
          currentStatus: {
            code: 'RECEPCIONADO',
            name: 'Recepcionado',
            date: '2026-12-04T19:55:36+00:00',
          },
          timeline: [],
        },
      },
      '3275316-26',
      '3275316',
      '26',
    );
    expect(statusOnly).not.toBeNull();
    expect(statusOnly!.status).toBe('Recepcionado');
    expect(statusOnly!.events).toEqual([
      {
        timestamp: '2026-12-04T19:55:36+00:00',
        description: 'Recepcionado',
        location: null,
        status: 'RECEPCIONADO',
      },
    ]);
  });

  it('S35-API: detecta bloqueo SiteGround WAF (HTTP 202 o /.well-known/sgcaptcha/) lanzando OlvaWafBlockedError sin reintentar ni resolver CAPTCHA', async () => {
    fetchMock
      .mockResolvedValueOnce(notFoundHtml())
      .mockResolvedValueOnce({
        ok: true,
        status: 202,
        text: async () =>
          '<html><head><meta http-equiv="refresh" content="0;/.well-known/sgcaptcha/"></head></html>',
      } as unknown as Response);

    const adapter = new OlvaShippingAdapter(trackingConfig);

    await expect(adapter.trackShipment('3287402-26')).rejects.toThrow(OlvaWafBlockedError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
