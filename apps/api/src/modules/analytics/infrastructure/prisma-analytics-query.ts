import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import {
  ANALYTICS_QUERY_PORT,
  AnalyticsQueryPort,
  CategorySalesRow,
  DeadStockRow,
  DeliveryModeSalesRow,
  OrdersKpiRow,
  SizeSalesRow,
  TopModelSalesRow,
  UnitsSoldRow,
} from '../application/analytics-query.port';

/**
 * Adaptador Prisma del puerto de analítica: aquí viven las consultas del
 * resumen, textualmente las que el controlador ejecutaba antes de la
 * extracción hexagonal (G-03: la aplicación no conoce Prisma).
 *
 * Todas las consultas leen columnas DECLARADAS en el schema (sin SQL contra
 * columnas invisibles) y se ejecutan con tagged template / Prisma tipado,
 * jamás con interpolación de texto.
 *
 * T58 (B2): las 3 consultas agregadas — `findDeliveryModeSales` (GROUP BY
 * sobre el CASE de las 4 ramas), `findTopModels` (JOINs + MAX + LIMIT 5) y
 * `findDeadStock` (count DISTINCT + LEFT JOIN IS NULL) — agregan EN SQL en
 * vez de recorrer tablas completas en JS; cada método documenta su paridad
 * byte a byte con la versión anterior. Las 4 restantes (KPI, unidades,
 * tallas, categorías) ya eran `$queryRaw` desde su extracción (G-03).
 */
@Injectable()
export class PrismaAnalyticsQuery implements AnalyticsQueryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findOrdersKpi(): Promise<OrdersKpiRow | undefined> {
    const rows: OrdersKpiRow[] = await this.prisma.$queryRaw`
      SELECT 
        count(*)::int as "totalOrders", 
        COALESCE(SUM(CAST("grossTotalPen" AS numeric)), 0)::float as "totalGrossRevenuePen"
      FROM orders_journal;
    `;
    return rows[0];
  }

  async findUnitsSold(): Promise<UnitsSoldRow | undefined> {
    const rows: UnitsSoldRow[] = await this.prisma.$queryRaw`
      SELECT COALESCE(SUM(quantity), 0)::int as "totalUnitsSold"
      FROM order_lines
      WHERE "isShippingService" = false;
    `;
    return rows[0];
  }

  async findSizeSales(): Promise<SizeSalesRow[]> {
    const rows: SizeSalesRow[] = await this.prisma.$queryRaw`
      SELECT 
        vm.size, 
        SUM(ol.quantity)::int as total_qty,
        ROUND(SUM(ol.quantity) * 100.0 / NULLIF(SUM(SUM(ol.quantity)) OVER(), 0), 1)::float as percentage
      FROM order_lines ol
      JOIN variant_mappings vm ON ol."shopifyVariantId" = vm."shopifyVariantId"
      WHERE ol."isShippingService" = false
      GROUP BY vm.size
      ORDER BY total_qty DESC;
    `;
    return rows;
  }

  async findCategorySales(): Promise<CategorySalesRow[]> {
    const rows: CategorySalesRow[] = await this.prisma.$queryRaw`
      SELECT 
        CASE 
          WHEN vm."productName" ILIKE '%HOODIE%' THEN 'Hoodies & Poleras'
          WHEN vm."productName" ILIKE '%JACKET%' THEN 'Casacas & Jackets'
          WHEN vm."productName" ILIKE '%PANT%' THEN 'Pantalones & Baggy'
          WHEN vm."productName" ILIKE '%JORT%' THEN 'Jorts Denim'
          ELSE 'Tees & Polos Boxy'
        END as name,
        SUM(ol.quantity)::int as qty,
        ROUND(SUM(CAST(ol."shopifyUnitPricePen" AS numeric) * ol.quantity), 2)::float as revenue,
        ROUND(SUM(ol.quantity) * 100.0 / NULLIF(SUM(SUM(ol.quantity)) OVER(), 0), 1)::float as share
      FROM order_lines ol
      JOIN variant_mappings vm ON ol."shopifyVariantId" = vm."shopifyVariantId"
      WHERE ol."isShippingService" = false
      GROUP BY 1
      ORDER BY qty DESC;
    `;
    return rows;
  }

  async findDeliveryModeSales(): Promise<DeliveryModeSalesRow[]> {
    // B2 (T58): la agregación baja a SQL (GROUP BY sobre el CASE de las 4
    // ramas) — antes se cargaban TODA `orders_journal` y TODA `orders` y el
    // grupo se armaba en JS. Paridad byte a byte con la versión JS:
    //  · LEFT JOIN orders + LEFT JOIN order_shipments = el mapa
    //    `deliveryModeBySalesId` (pedido sin fila/ sin shipment → null);
    //  · `sh."delivery_mode" = 'store_pickup' OR (doc IN (49,51) AND NOT
    //    COALESCE(delivery_mode IN (…), FALSE))` = la rama 1 del JS,
    //    incluida la coalescencia de `deliveryMode ?? ''` (NULL → rama
    //    activa para doc 49/51, como en JS);
    //  · `WHERE (j.state <> 'FAILED' OR j."errorCode" = 'BSALE_VOIDED')`
    //    = `if (state === 'FAILED' && errorCode !== 'BSALE_VOIDED') skip`
    //    con la MISMA semántica NULL (FAILED + errorCode NULL → excluida);
    //  · `count(*)::int` y la suma en céntimos exactos
    //    (`ROUND(CAST(grossTotalPen AS numeric) * 100)`, sin deriva de
    //    flotantes) / `::float8 / 100` = `revenueCents / 100` de JS;
    //  · `ORDER BY "ordersCount" DESC` = el sort final (los empates eran
    //    arbitrarios antes —orden de `findMany`— y siguen siéndolo);
    //  · el `share` se calcula DESPUÉS en JS con la MISMA fórmula
    //    `Number((n * 100 / total).toFixed(1))` para que el número publicado
    //    no cambie ni una cifra.
    const rows: Array<{ name: string; ordersCount: number; revenue: number }> =
      await this.prisma.$queryRaw`
        SELECT
          CASE
            WHEN sh."delivery_mode" = 'store_pickup'
              OR (j."documentTypeId" IN (49, 51)
                  AND NOT COALESCE(
                    sh."delivery_mode" IN ('shipping_override', 'home_delivery', 'courier_branch'),
                    FALSE
                  ))
              THEN 'Recojo en Tienda Lima Norte'
            WHEN upper(COALESCE(j.channel, '')) = 'TIENDA'
              AND j."documentTypeId" IS NOT NULL
              AND j."documentTypeId" <> 49
              AND j."documentTypeId" <> 51
              THEN 'Venta en Tienda (Mostrador)'
            WHEN j."shippingServiceVariantId" = 453 THEN 'Envío Lima & Callao (Olva)'
            WHEN j."shippingServiceVariantId" = 454 THEN 'Envío Provincias (Shalom / Olva)'
            ELSE 'Envío Redes / General'
          END AS name,
          count(*)::int AS "ordersCount",
          (SUM(ROUND(COALESCE(CAST(j."grossTotalPen" AS numeric), 0) * 100))::float8 / 100) AS revenue
        FROM orders_journal j
        LEFT JOIN orders o ON o."sales_id" = j."salesId"
        LEFT JOIN order_shipments sh ON sh."order_id" = o.id
        WHERE (j.state <> 'FAILED' OR j."errorCode" = 'BSALE_VOIDED')
        GROUP BY 1
        ORDER BY "ordersCount" DESC
      `;
    const totalOrders = (rows ?? []).reduce((sum, row) => sum + row.ordersCount, 0);
    return (rows ?? []).map((row) => ({
      name: row.name,
      ordersCount: row.ordersCount,
      share: totalOrders > 0 ? Number(((row.ordersCount * 100) / totalOrders).toFixed(1)) : 0,
      revenue: row.revenue,
    }));
  }

  async findTopModels(): Promise<TopModelSalesRow[]> {
    // B2 (T58): la agregación vuelve a SQL ($queryRaw con tagged template,
    // sin interpolación) — antes se cargaban TODAS las líneas de pedido y
    // TODOS los mappings y se agrupaba en JS. Paridad byte a byte con la
    // versión JS:
    //  · INNER JOIN variant_mappings → sólo líneas con mapping homologado;
    //  · LEFT JOIN inventory_snapshots (1:1 por shopifyVariantId) → SUM
    //    ignora NULL (COALESCE → 0), como el `if (stock !== null)` de JS;
    //  · MAX(text) → máximo lexicográfico de los no nulos (imageUrl/bsaleSku);
    //  · ROUND(precio × 100) × cantidad en céntimos exactos (Decimal(12,2):
    //    ×100 siempre entero) y `::float8 / 100` = `revenueCents / 100` de
    //    JS (misma división IEEE754 sobre el mismo entero);
    //  · GROUP BY vm."productName" + ORDER BY "qtySold" DESC + LIMIT 5:
    //    los empates eran arbitrarios —orden de `findMany`— y siguen
    //    siéndolo (mismo ORDER BY/LIMIT del SQL original).
    const rows: TopModelSalesRow[] = await this.prisma.$queryRaw`
      SELECT
        vm."productName" AS name,
        SUM(ol.quantity)::int AS "qtySold",
        (SUM(ROUND(CAST(ol."shopifyUnitPricePen" AS numeric) * 100) * ol.quantity)::float8 / 100) AS revenue,
        MAX(vm."imageUrl") AS "imageUrl",
        MAX(vm."bsaleSku") AS "bsaleSku",
        COALESCE(SUM(snp."bsaleOfficeAvailable"), 0)::int AS "stockBsale"
      FROM order_lines ol
      INNER JOIN variant_mappings vm ON vm."shopifyVariantId" = ol."shopifyVariantId"
      LEFT JOIN inventory_snapshots snp ON snp."shopifyVariantId" = vm."shopifyVariantId"
      WHERE ol."isShippingService" = false
      GROUP BY vm."productName"
      ORDER BY "qtySold" DESC
      LIMIT 5
    `;
    return rows ?? [];
  }

  async findDeadStock(): Promise<DeadStockRow | undefined> {
    // B2 (T58): la agregación baja a SQL — antes se cargaban TODOS los
    // snapshots y TODAS las líneas de pedido y se cruzaban en JS. Paridad:
    //  · INNER JOIN variant_mappings → sólo snapshots con mapping (la
    //    relación es requerida, como el acceso `row.variantMapping`);
    //  · LEFT JOIN order_lines WHERE ol.id IS NULL → mappings SIN ninguna
    //    línea de pedido (cualquier valor de isShippingService);
    //  · snp."bsaleOfficeAvailable" > 5 (NULL excluido, como el where tipado);
    //  · count(DISTINCT productName) = el Set; SUM + COALESCE → 0.
    // El aggregate sin GROUP BY devuelve SIEMPRE una fila; el fallback
    // defiende esa misma garantía a nivel de método (contrato del puerto).
    const rows: Array<{ deadStockCount: number; deadStockUnits: number }> =
      await this.prisma.$queryRaw`
        SELECT
          count(DISTINCT vm."productName")::int AS "deadStockCount",
          COALESCE(SUM(snp."bsaleOfficeAvailable"), 0)::int AS "deadStockUnits"
        FROM inventory_snapshots snp
        INNER JOIN variant_mappings vm ON vm."shopifyVariantId" = snp."shopifyVariantId"
        LEFT JOIN order_lines ol ON ol."shopifyVariantId" = vm."shopifyVariantId"
        WHERE snp."bsaleOfficeAvailable" > 5
          AND ol.id IS NULL
      `;
    return rows?.[0] ?? { deadStockCount: 0, deadStockUnits: 0 };
  }
}
