import { BadRequestException } from '@nestjs/common';
import { DeliveryPointsController } from './delivery-points.controller';
import { ListDeliveryPointsUseCase } from './application/list-delivery-points.use-case';
import { loadDeliveryPointsCatalog } from './delivery-points.catalog';

function mockRes() {
  const headers: Record<string, string> = {};
  const res: any = {
    headers,
    body: undefined,
    setHeader(key: string, value: string) {
      headers[key.toLowerCase()] = value;
    },
    json(body: any) {
      this.body = body;
      return this;
    },
  };
  return res;
}

describe('P1 — GET /api/v1/public/delivery-points', () => {
  const controller = new DeliveryPointsController(
    new ListDeliveryPointsUseCase({ load: loadDeliveryPointsCatalog }),
  );

  it('devuelve el catálogo Shalom sin sesión, con CORS abierto y caché pública', () => {
    const res = mockRes();
    controller.list('shalom', res);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['cache-control']).toBe('public, max-age=86400');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.body.courier).toBe('shalom');
    expect(res.body.catalog_version).toMatch(/^[0-9a-f]{16}$/);
    expect(res.body.counts.shalom).toBeGreaterThan(0);
    expect(res.body.points).toHaveLength(res.body.counts.shalom);
    expect(res.body.points[0]).toMatchObject({
      courier: 'shalom',
      lat: expect.any(Number),
      lng: expect.any(Number),
    });
  });

  it('sin courier devuelve ambos couriers etiquetados por punto', () => {
    const res = mockRes();
    controller.list(undefined, res);
    expect(res.body.courier).toBeNull();
    expect(res.body.points).toHaveLength(
      res.body.counts.shalom + res.body.counts.olva,
    );
    expect(
      new Set(res.body.points.map((p: any) => p.courier)),
    ).toEqual(new Set(['shalom', 'olva']));
  });

  it('un courier inválido es 400 honesto con el mensaje exacto del contrato', () => {
    let caught: unknown;
    try {
      controller.list('dhl', mockRes());
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(BadRequestException);
    expect((caught as BadRequestException).getResponse()).toMatchObject({
      statusCode: 400,
      message:
        'Parámetro courier inválido: "dhl". Valores aceptados: shalom, olva.',
    });
  });

  it('el parámetro se normaliza en el dominio antes de filtrar (espacios y mayúsculas)', () => {
    const res = mockRes();
    controller.list(' Shalom ', res);
    expect(res.body.courier).toBe('shalom');
    expect(res.body.points).toHaveLength(res.body.counts.shalom);
  });
});
