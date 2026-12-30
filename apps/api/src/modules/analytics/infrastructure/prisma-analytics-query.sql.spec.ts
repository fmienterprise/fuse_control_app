import { PrismaAnalyticsQuery } from './prisma-analytics-query';

function makePrisma() {
  return {
    $queryRaw: jest.fn().mockResolvedValue([]),
    orderJournal: { findMany: jest.fn().mockResolvedValue([]) },
    order: { findMany: jest.fn().mockResolvedValue([]) },
  } as any;
}

/**
 * B2 (T58) — `findDeliveryModeSales` agregaba TODA `orders_journal` y TODA
 * `orders` en JS. La agregación (CASE de 4 ramas, conteo y suma en céntimos)
 * baja a SQL con tagged template; el `share` se sigue calculando en el caso
 * de uso de la MISMA forma (`Number((n*100/total).toFixed(1))`) para que la
 * respuesta byte a byte no cambie.
 */
describe('PrismaAnalyticsQuery — findDeliveryModeSales en SQL (B2/T58)', () => {
  it('agrega en la DB (GROUP BY sobre el CASE) sin cargar orders_journal ni orders completos', async () => {
    const prisma = makePrisma();

    await new PrismaAnalyticsQuery(prisma).findDeliveryModeSales();

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prisma.orderJournal.findMany).not.toHaveBeenCalled();
    expect(prisma.order.findMany).not.toHaveBeenCalled();

    const [strings] = prisma.$queryRaw.mock.calls[0];
    const sql = Array.isArray(strings) ? strings.join('\n') : String(strings);
    expect(sql).toContain('FROM orders_journal');
    expect(sql).toContain('LEFT JOIN orders');
    expect(sql).toContain('LEFT JOIN order_shipments');
    // Las 4 ramas del dominio, byte a byte
    expect(sql).toContain("'Recojo en Tienda Lima Norte'");
    expect(sql).toContain("'Venta en Tienda (Mostrador)'");
    expect(sql).toContain("'Envío Lima & Callao (Olva)'");
    expect(sql).toContain("'Envío Provincias (Shalom / Olva)'");
    expect(sql).toContain("'Envío Redes / General'");
    // WHERE NOT (state = 'FAILED' AND errorCode = 'BSALE_VOIDED') con la
    // semántica NULL exacta del filtro en JS
    expect(sql).toContain("j.state <> 'FAILED'");
    expect(sql).toContain("j.\"errorCode\" = 'BSALE_VOIDED'");
    expect(sql).toContain('GROUP BY');
    expect(sql).toContain('ORDER BY');
  });

  it('traduce las filas agregadas a la MISMA forma DeliveryModeSalesRow y ordena por ordersCount DESC', async () => {
    const prisma = makePrisma();
    prisma.$queryRaw.mockResolvedValue([
      { name: 'Envío Redes / General', ordersCount: 3, revenue: 150.5 },
      { name: 'Venta en Tienda (Mostrador)', ordersCount: 1, revenue: 99.99 },
    ]);

    const rows = await new PrismaAnalyticsQuery(prisma).findDeliveryModeSales();

    // totalOrders = 4 → shares 75.0 y 25.0 vía Number(toFixed(1)), como antes
    expect(rows).toEqual([
      { name: 'Envío Redes / General', ordersCount: 3, share: 75, revenue: 150.5 },
      { name: 'Venta en Tienda (Mostrador)', ordersCount: 1, share: 25, revenue: 99.99 },
    ]);
  });

  it('sin filas → [] (mismo caso vacío que la agregación en JS)', async () => {
    const prisma = makePrisma();

    await expect(new PrismaAnalyticsQuery(prisma).findDeliveryModeSales()).resolves.toEqual([]);
  });
});
