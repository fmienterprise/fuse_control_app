import { Test } from '@nestjs/testing';
import { DeliveryPointsModule } from './delivery-points.module';
import { DeliveryPointsController } from './delivery-points.controller';
import { ListDeliveryPointsUseCase } from './application/list-delivery-points.use-case';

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

describe('DeliveryPointsModule — composición hexagonal del catálogo público', () => {
  it('compone el caso de uso con su puerto de catálogo y responde por el grafo real', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [DeliveryPointsModule],
    }).compile();

    // Resolver el caso de uso exige que DELIVERY_POINTS_CATALOG_PORT esté
    // provisto: un provider ausente o con token distinto revienta aquí.
    const controller = moduleRef.get(DeliveryPointsController);
    const useCase = moduleRef.get(ListDeliveryPointsUseCase);
    expect(controller).toBeInstanceOf(DeliveryPointsController);
    expect(useCase).toBeInstanceOf(ListDeliveryPointsUseCase);

    const res = mockRes();
    controller.list('shalom', res);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['cache-control']).toBe('public, max-age=86400');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.body.courier).toBe('shalom');
    expect(res.body.catalog_version).toMatch(/^[0-9a-f]{16}$/);
    expect(res.body.points).toHaveLength(res.body.counts.shalom);

    await moduleRef.close();
  });
});
