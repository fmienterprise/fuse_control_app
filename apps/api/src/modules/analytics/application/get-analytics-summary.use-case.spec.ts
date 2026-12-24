import { GetAnalyticsSummaryUseCase } from './get-analytics-summary.use-case';
import { AnalyticsQueryPort } from './analytics-query.port';

function mockPort(): jest.Mocked<AnalyticsQueryPort> {
  return {
    findOrdersKpi: jest.fn().mockResolvedValue(undefined),
    findUnitsSold: jest.fn().mockResolvedValue(undefined),
    findSizeSales: jest.fn().mockResolvedValue([]),
    findCategorySales: jest.fn().mockResolvedValue([]),
    findDeliveryModeSales: jest.fn().mockResolvedValue([]),
    findTopModels: jest.fn().mockResolvedValue([]),
    findDeadStock: jest.fn().mockResolvedValue(undefined),
  } as unknown as jest.Mocked<AnalyticsQueryPort>;
}

describe('GetAnalyticsSummaryUseCase — GET analytics/summary (puerto mockeado)', () => {
  let port: jest.Mocked<AnalyticsQueryPort>;
  let useCase: GetAnalyticsSummaryUseCase;

  beforeEach(() => {
    port = mockPort();
    useCase = new GetAnalyticsSummaryUseCase(port);
  });

  it('arma el payload con el orden exacto de claves del contrato HTTP', async () => {
    const payload = await useCase.execute();

    expect(Object.keys(payload)).toEqual([
      'period',
      'kpis',
      'sizeDistribution',
      'categories',
      'deliveryModes',
      'topModels',
    ]);
    expect(Object.keys(payload.kpis)).toEqual([
      'totalGrossRevenuePen',
      'netRevenuePen',
      'totalOrders',
      'totalUnitsSold',
      'aovPen',
      'upt',
      'deadStockModelsCount',
      'deadStockUnits',
    ]);
  });

  it('deriva los KPIs con las reglas de dominio sobre las filas del puerto', async () => {
    port.findOrdersKpi.mockResolvedValue({
      totalOrders: 10,
      totalGrossRevenuePen: 1180,
    });
    port.findUnitsSold.mockResolvedValue({ totalUnitsSold: 45 });
    port.findDeadStock.mockResolvedValue({
      deadStockCount: 3,
      deadStockUnits: 99,
    });

    const { kpis } = await useCase.execute();

    expect(kpis).toEqual({
      totalGrossRevenuePen: 1180,
      netRevenuePen: expect.closeTo(1000, 6),
      totalOrders: 10,
      totalUnitsSold: 45,
      aovPen: 118,
      upt: 4.5,
      deadStockModelsCount: 3,
      deadStockUnits: 99,
    });
  });

  it('devuelve period "all" sin argumento y el valor recibido cuando llega', async () => {
    expect((await useCase.execute()).period).toBe('all');
    expect((await useCase.execute('month')).period).toBe('month');
    expect((await useCase.execute('')).period).toBe('all');
  });

  it('normaliza tallas, clasifica por umbral y sólo publica S/M/L', async () => {
    port.findSizeSales.mockResolvedValue([
      { size: ' s ', total_qty: 40, percentage: 40 },
      { size: 'M', total_qty: 30, percentage: 30 },
      { size: 'l', total_qty: 10, percentage: 29.9 },
      { size: 'XXL', total_qty: 99, percentage: 99 },
    ]);

    const { sizeDistribution } = await useCase.execute();

    expect(Object.keys(sizeDistribution)).toEqual(['S', 'M', 'L']);
    expect(sizeDistribution).toEqual({
      S: { count: 40, percentage: 40, status: 'CRITICAL' },
      M: { count: 30, percentage: 30, status: 'HEALTHY' },
      L: { count: 10, percentage: 29.9, status: 'SLOW' },
    });
  });

  it('sin filas de tallas mantiene S/M/L en 0 con estado NORMAL', async () => {
    const { sizeDistribution } = await useCase.execute();

    expect(sizeDistribution).toEqual({
      S: { count: 0, percentage: 0, status: 'NORMAL' },
      M: { count: 0, percentage: 0, status: 'NORMAL' },
      L: { count: 0, percentage: 0, status: 'NORMAL' },
    });
  });

  it('sin filas de KPI devuelve todos los KPIs en 0', async () => {
    const { kpis } = await useCase.execute();

    expect(kpis).toEqual({
      totalGrossRevenuePen: 0,
      netRevenuePen: 0,
      totalOrders: 0,
      totalUnitsSold: 0,
      aovPen: 0,
      upt: 0,
      deadStockModelsCount: 0,
      deadStockUnits: 0,
    });
  });

  it('devuelve las lecturas tabulares tal cual las trae el puerto (sin re-formar)', async () => {
    const categories = [
      { name: 'Tees & Polos Boxy', qty: 10, revenue: 250, share: 100 },
    ];
    const deliveryModes = [
      { name: 'Envío Redes / General', ordersCount: 10, share: 100, revenue: 1180 },
    ];
    const topModels = [
      {
        name: 'Polo Box',
        imageUrl: 'https://cdn.example/polo.png',
        qtySold: 12,
        revenue: 300,
        bsaleSku: 'SKU-1',
        stockBsale: 5,
      },
    ];
    port.findCategorySales.mockResolvedValue(categories);
    port.findDeliveryModeSales.mockResolvedValue(deliveryModes);
    port.findTopModels.mockResolvedValue(topModels);

    const payload = await useCase.execute();

    expect(payload.categories).toBe(categories);
    expect(payload.deliveryModes).toBe(deliveryModes);
    expect(payload.topModels).toBe(topModels);
  });

  it('lee las 7 consultas exclusivamente a través del puerto, una vez cada una', async () => {
    await useCase.execute('month');

    expect(port.findOrdersKpi).toHaveBeenCalledTimes(1);
    expect(port.findUnitsSold).toHaveBeenCalledTimes(1);
    expect(port.findSizeSales).toHaveBeenCalledTimes(1);
    expect(port.findCategorySales).toHaveBeenCalledTimes(1);
    expect(port.findDeliveryModeSales).toHaveBeenCalledTimes(1);
    expect(port.findTopModels).toHaveBeenCalledTimes(1);
    expect(port.findDeadStock).toHaveBeenCalledTimes(1);
  });

  it('propaga el error del puerto sin ocultarlo ni traducirlo', async () => {
    port.findSizeSales.mockRejectedValue(new Error('DB_TIMEOUT: consulta lenta'));

    await expect(useCase.execute()).rejects.toThrow('DB_TIMEOUT: consulta lenta');
  });
});
