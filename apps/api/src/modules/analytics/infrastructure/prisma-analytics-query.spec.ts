import { PrismaAnalyticsQuery } from './prisma-analytics-query';

function makePrisma() {
  return {
    $queryRaw: jest.fn().mockResolvedValue([]),
    orderLine: { findMany: jest.fn().mockResolvedValue([]) },
    variantMapping: { findMany: jest.fn().mockResolvedValue([]) },
    inventorySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
  } as any;
}

/** Texto SQL de una invocación `$queryRaw` (tagged template). */
function sqlOf(prisma: any, call = 0): string {
  const [strings] = prisma.$queryRaw.mock.calls[call];
  return Array.isArray(strings) ? strings.join('\n') : String(strings);
}

/**
 * B2 (T58) — `findTopModels` y `findDeadStock` agregan en SQL ($queryRaw con
 * GROUP BY / count(DISTINCT) / LIMIT): antes cargaban `order_lines`,
 * `variant_mappings` e `inventory_snapshots` COMPLETOS y agrupaban en JS.
 *
 * ESTE spec conserva los MISMOS resultados esperados byte a byte que la
 * versión tipada (mismas filas, mismo orden, mismo límite): sólo cambian las
 * aserciones de implementación (`findMany` → `$queryRaw` + cláusulas SQL) y
 * los mocks devuelven las filas AGREGADAS que la consulta SQL produce para
 * cada fixture. Ninguna expectativa se debilita.
 */
describe('PrismaAnalyticsQuery — findTopModels / findDeadStock en SQL (B2/T58)', () => {
  describe('findTopModels', () => {
    it('agrupa por producto en la DB (INNER JOIN mappings, LEFT JOIN snapshot, MAX, ROUND, COALESCE) sin cargar tablas completas', async () => {
      const prisma = makePrisma();
      // Filas agregadas que la SQL devuelve para el fixture anterior:
      // Hoodie A (v1 2×10.5 + v2 3×10.5 → 5 uds / 52.5; MAX imagen z.jpg;
      // snapshot sólo en v1 → 3), Jort D (v4 4×0.05 → 4 uds / 0.2, sin
      // snapshot → 0), Pants B (v3 1×99.99 → 1 ud / 99.99, snapshot 7);
      // vX queda fuera por el INNER JOIN y v5 por no tener líneas.
      prisma.$queryRaw.mockResolvedValue([
        {
          name: 'Hoodie A',
          imageUrl: 'https://cdn/z.jpg',
          qtySold: 5,
          revenue: 52.5,
          bsaleSku: 'SK-A',
          stockBsale: 3,
        },
        { name: 'Jort D', imageUrl: null, qtySold: 4, revenue: 0.2, bsaleSku: 'SK-D', stockBsale: 0 },
        {
          name: 'Pants B',
          imageUrl: null,
          qtySold: 1,
          revenue: 99.99,
          bsaleSku: 'SK-B',
          stockBsale: 7,
        },
      ]);

      const rows = await new PrismaAnalyticsQuery(prisma).findTopModels();

      // Sin full-scan (B2): ninguna findMany toca las tablas.
      expect(prisma.orderLine.findMany).not.toHaveBeenCalled();
      expect(prisma.variantMapping.findMany).not.toHaveBeenCalled();
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);

      const sql = sqlOf(prisma);
      // WHERE de líneas de producto + INNER JOIN mappings (sin mapping → fuera)
      expect(sql).toContain('FROM order_lines');
      expect(sql).toContain('INNER JOIN variant_mappings');
      expect(sql).toContain('ol."isShippingService" = false');
      // LEFT JOIN snapshot (SUM ignora NULL → COALESCE → 0) y MAX lexicográfico
      expect(sql).toContain('LEFT JOIN inventory_snapshots');
      expect(sql).toContain('MAX(vm."imageUrl")');
      expect(sql).toContain('MAX(vm."bsaleSku")');
      expect(sql).toContain('GROUP BY vm."productName"');
      expect(sql).toContain('ORDER BY "qtySold" DESC');
      expect(sql).toContain('LIMIT 5');

      // MISMOS resultados esperados que la versión tipada (byte-compatibles)
      expect(rows).toEqual([
        {
          name: 'Hoodie A',
          imageUrl: 'https://cdn/z.jpg',
          qtySold: 5,
          revenue: 52.5,
          bsaleSku: 'SK-A',
          stockBsale: 3,
        },
        { name: 'Jort D', imageUrl: null, qtySold: 4, revenue: 0.2, bsaleSku: 'SK-D', stockBsale: 0 },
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

    it('ORDENA por qtySold DESC y acota a LIMIT 5 en la DB (mismo resultado que el slice(0,5) de siempre)', async () => {
      const prisma = makePrisma();
      prisma.$queryRaw.mockResolvedValue([
        { name: 'Modelo 1', imageUrl: null, qtySold: 7, revenue: 70, bsaleSku: null, stockBsale: 0 },
        { name: 'Modelo 2', imageUrl: null, qtySold: 6, revenue: 60, bsaleSku: null, stockBsale: 0 },
        { name: 'Modelo 3', imageUrl: null, qtySold: 5, revenue: 50, bsaleSku: null, stockBsale: 0 },
        { name: 'Modelo 4', imageUrl: null, qtySold: 4, revenue: 40, bsaleSku: null, stockBsale: 0 },
        { name: 'Modelo 5', imageUrl: null, qtySold: 3, revenue: 30, bsaleSku: null, stockBsale: 0 },
      ]);

      const rows = await new PrismaAnalyticsQuery(prisma).findTopModels();

      const sql = sqlOf(prisma);
      expect(sql).toContain('ORDER BY "qtySold" DESC');
      expect(sql).toContain('LIMIT 5');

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
    it('cuenta productos distintos y suma unidades de mappings SIN líneas de pedido con stock > 5, en la DB', async () => {
      const prisma = makePrisma();
      prisma.$queryRaw.mockResolvedValue([{ deadStockCount: 1, deadStockUnits: 19 }]);

      const row = await new PrismaAnalyticsQuery(prisma).findDeadStock();

      // Sin full-scan (B2): ni snapshots ni líneas se cargan en JS.
      expect(prisma.inventorySnapshot.findMany).not.toHaveBeenCalled();
      expect(prisma.orderLine.findMany).not.toHaveBeenCalled();
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);

      const sql = sqlOf(prisma);
      expect(sql).toContain('FROM inventory_snapshots');
      expect(sql).toContain('INNER JOIN variant_mappings');
      expect(sql).toContain('LEFT JOIN order_lines');
      expect(sql).toContain('snp."bsaleOfficeAvailable" > 5');
      expect(sql).toContain('ol.id IS NULL');
      expect(sql).toContain('count(DISTINCT vm."productName")');

      expect(row).toEqual({ deadStockCount: 1, deadStockUnits: 19 });
    });

    it('devuelve siempre una fila con ceros cuando nada calza (como el SQL)', async () => {
      const prisma = makePrisma();
      prisma.$queryRaw.mockResolvedValue([]);

      await expect(new PrismaAnalyticsQuery(prisma).findDeadStock()).resolves.toEqual({
        deadStockCount: 0,
        deadStockUnits: 0,
      });
    });
  });
});
