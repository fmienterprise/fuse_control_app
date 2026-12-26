import { PrismaAnalyticsQuery } from './prisma-analytics-query';

function makePrisma() {
  return {
    orderLine: { findMany: jest.fn().mockResolvedValue([]) },
    variantMapping: { findMany: jest.fn().mockResolvedValue([]) },
    inventorySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
  } as any;
}

/**
 * `findTopModels` y `findDeadStock` migradas de `$queryRaw` con JOINs crudos
 * a consultas TIPADAS con agregación en JS: mismas filas de salida, mismo
 * ORDER BY, mismo LIMIT y misma semántica de joins/agregados que el SQL
 * original (INNER/LEFT JOIN, MAX, ROUND, COALESCE, count DISTINCT).
 */
describe('PrismaAnalyticsQuery — findTopModels / findDeadStock tipados (Fase remediación)', () => {
  describe('findTopModels', () => {
    it('agrupa por producto con INNER JOIN a mappings, LEFT JOIN al snapshot, MAX, ROUND y stock COALESCE', async () => {
      const prisma = makePrisma();
      prisma.orderLine.findMany.mockResolvedValue([
        { shopifyVariantId: 'v1', quantity: 2, shopifyUnitPricePen: 10.5 },
        { shopifyVariantId: 'v2', quantity: 3, shopifyUnitPricePen: 10.5 },
        { shopifyVariantId: 'v3', quantity: 1, shopifyUnitPricePen: 99.99 },
        { shopifyVariantId: 'v4', quantity: 4, shopifyUnitPricePen: 0.05 },
        // INNER JOIN: línea sin mapping homologado → se excluye
        { shopifyVariantId: 'vX', quantity: 5, shopifyUnitPricePen: 1 },
      ]);
      prisma.variantMapping.findMany.mockResolvedValue([
        {
          shopifyVariantId: 'v1',
          productName: 'Hoodie A',
          imageUrl: 'https://cdn/a.jpg',
          bsaleSku: 'SK-A',
          snapshot: { bsaleOfficeAvailable: 3 },
        },
        {
          shopifyVariantId: 'v2',
          productName: 'Hoodie A',
          imageUrl: 'https://cdn/z.jpg',
          bsaleSku: null,
          snapshot: null, // LEFT JOIN sin snapshot → no aporta stock
        },
        {
          shopifyVariantId: 'v3',
          productName: 'Pants B',
          imageUrl: null,
          bsaleSku: 'SK-B',
          snapshot: { bsaleOfficeAvailable: 7 },
        },
        {
          shopifyVariantId: 'v4',
          productName: 'Jort D',
          imageUrl: null,
          bsaleSku: 'SK-D',
          snapshot: null,
        },
        // Mapping sin líneas de pedido → no aparece (INNER JOIN order_lines)
        {
          shopifyVariantId: 'v5',
          productName: 'Tee C',
          imageUrl: null,
          bsaleSku: 'SK-C',
          snapshot: { bsaleOfficeAvailable: 1 },
        },
      ]);

      const rows = await new PrismaAnalyticsQuery(prisma).findTopModels();

      expect(prisma.orderLine.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { isShippingService: false } }),
      );
      expect(rows).toEqual([
        {
          name: 'Hoodie A',
          imageUrl: 'https://cdn/z.jpg',
          qtySold: 5,
          revenue: 52.5,
          bsaleSku: 'SK-A',
          stockBsale: 3,
        },
        {
          name: 'Jort D',
          imageUrl: null,
          qtySold: 4,
          revenue: 0.2,
          bsaleSku: 'SK-D',
          stockBsale: 0,
        },
        {
          name: 'Pants B',
          imageUrl: null,
          qtySold: 1,
          revenue: 99.99,
          bsaleSku: 'SK-B',
          stockBsale: 7,
        },
      ]);
    });

    it('ORDER BY qtySold DESC con desempate estable y LIMIT 5', async () => {
      const prisma = makePrisma();
      const qtys = [7, 6, 5, 4, 3, 3, 1];
      prisma.orderLine.findMany.mockResolvedValue(
        qtys.map((qty, i) => ({
          shopifyVariantId: `p${i + 1}`,
          quantity: qty,
          shopifyUnitPricePen: 10,
        })),
      );
      prisma.variantMapping.findMany.mockResolvedValue(
        qtys.map((_, i) => ({
          shopifyVariantId: `p${i + 1}`,
          productName: `Modelo ${i + 1}`,
          imageUrl: null,
          bsaleSku: null,
          snapshot: { bsaleOfficeAvailable: 0 },
        })),
      );

      const rows = await new PrismaAnalyticsQuery(prisma).findTopModels();

      expect(rows).toHaveLength(5);
      expect(rows.map((r) => r.name)).toEqual([
        'Modelo 1',
        'Modelo 2',
        'Modelo 3',
        'Modelo 4',
        'Modelo 5',
      ]);
      expect(rows.map((r) => r.qtySold)).toEqual([7, 6, 5, 4, 3]);
    });
  });

  describe('findDeadStock', () => {
    it('cuenta productos distintos y suma unidades de mappings SIN líneas de pedido con stock > 5', async () => {
      const prisma = makePrisma();
      prisma.inventorySnapshot.findMany.mockResolvedValue([
        // v1 tiene líneas de pedido → excluido (LEFT JOIN … ol.id IS NULL)
        {
          bsaleOfficeAvailable: 6,
          variantMapping: { productName: 'P1', shopifyVariantId: 'v1' },
        },
        { bsaleOfficeAvailable: 9, variantMapping: { productName: 'P2', shopifyVariantId: 'v2' } },
        // el filtro `bsaleOfficeAvailable > 5` vive en el `where` tipado (assert
        // más abajo): la fuente nunca devuelve ≤ 5
        // mismo producto P2 en otra variante → unidades suman, producto distinto cuenta 1
        { bsaleOfficeAvailable: 10, variantMapping: { productName: 'P2', shopifyVariantId: 'v4' } },
      ]);
      prisma.orderLine.findMany.mockResolvedValue([
        { shopifyVariantId: 'v1' },
        { shopifyVariantId: null }, // NULL nunca iguala un id
      ]);

      const row = await new PrismaAnalyticsQuery(prisma).findDeadStock();

      expect(prisma.inventorySnapshot.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { bsaleOfficeAvailable: { gt: 5 } } }),
      );
      expect(row).toEqual({ deadStockCount: 1, deadStockUnits: 19 });
    });

    it('devuelve siempre una fila con ceros cuando nada califica (como el SQL)', async () => {
      const prisma = makePrisma();
      prisma.inventorySnapshot.findMany.mockResolvedValue([]);
      prisma.orderLine.findMany.mockResolvedValue([{ shopifyVariantId: 'v1' }]);

      await expect(new PrismaAnalyticsQuery(prisma).findDeadStock()).resolves.toEqual({
        deadStockCount: 0,
        deadStockUnits: 0,
      });
    });
  });
});
