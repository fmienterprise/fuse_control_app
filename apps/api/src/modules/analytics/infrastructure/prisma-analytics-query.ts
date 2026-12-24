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
 * Adaptador Prisma del puerto de analítica: aquí viven las 7 consultas
 * `$queryRaw` del resumen, textualmente las que el controlador ejecutaba
 * antes de la extracción hexagonal (G-03: la aplicación no conoce Prisma).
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
    const rows: DeliveryModeSalesRow[] = await this.prisma.$queryRaw`
      SELECT 
        CASE 
          WHEN delivery_mode = 'store_pickup'
            OR ("documentTypeId" IN (49, 51) AND COALESCE(delivery_mode, '') NOT IN ('shipping_override', 'home_delivery', 'courier_branch'))
            THEN 'Recojo en Tienda Lima Norte'
          WHEN UPPER(COALESCE(channel, '')) = 'TIENDA' AND "documentTypeId" NOT IN (49, 51)
            THEN 'Venta en Tienda (Mostrador)'
          WHEN "shippingServiceVariantId" = 453 THEN 'Envío Lima & Callao (Olva)'
          WHEN "shippingServiceVariantId" = 454 THEN 'Envío Provincias (Shalom / Olva)'
          ELSE 'Envío Redes / General'
        END as name,
        count(*)::int as "ordersCount",
        ROUND(count(*) * 100.0 / NULLIF(SUM(count(*)) OVER(), 0), 1)::float as share,
        ROUND(SUM(CAST("grossTotalPen" AS numeric)), 2)::float as revenue
      FROM orders_journal
      WHERE NOT (state = 'FAILED' AND "errorCode" = 'BSALE_VOIDED')
      GROUP BY 1
      ORDER BY "ordersCount" DESC;
    `;
    return rows;
  }

  async findTopModels(): Promise<TopModelSalesRow[]> {
    const rows: TopModelSalesRow[] = await this.prisma.$queryRaw`
      SELECT 
        vm."productName" as name,
        MAX(vm."imageUrl") as "imageUrl",
        SUM(ol.quantity)::int as "qtySold",
        ROUND(SUM(CAST(ol."shopifyUnitPricePen" AS numeric) * ol.quantity), 2)::float as revenue,
        MAX(vm."bsaleSku") as "bsaleSku",
        COALESCE(SUM(snp."bsaleOfficeAvailable"), 0)::int as "stockBsale"
      FROM order_lines ol
      JOIN variant_mappings vm ON ol."shopifyVariantId" = vm."shopifyVariantId"
      LEFT JOIN inventory_snapshots snp ON vm."shopifyVariantId" = snp."shopifyVariantId"
      WHERE ol."isShippingService" = false
      GROUP BY vm."productName"
      ORDER BY "qtySold" DESC
      LIMIT 5;
    `;
    return rows;
  }

  async findDeadStock(): Promise<DeadStockRow | undefined> {
    const rows: DeadStockRow[] = await this.prisma.$queryRaw`
      SELECT 
        count(DISTINCT vm."productName")::int as "deadStockCount",
        COALESCE(SUM(snp."bsaleOfficeAvailable"), 0)::int as "deadStockUnits"
      FROM variant_mappings vm
      JOIN inventory_snapshots snp ON vm."shopifyVariantId" = snp."shopifyVariantId"
      LEFT JOIN order_lines ol ON vm."shopifyVariantId" = ol."shopifyVariantId"
      WHERE ol."id" IS NULL AND snp."bsaleOfficeAvailable" > 5;
    `;
    return rows[0];
  }
}
