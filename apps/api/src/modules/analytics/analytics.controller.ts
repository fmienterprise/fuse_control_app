import { Controller, Get, UseGuards, Query } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/infrastructure/guards/jwt-auth.guard';
import { PrismaService } from '../../shared/infrastructure/prisma.service';

@Controller('analytics')
@UseGuards(JwtAuthGuard)
export class AnalyticsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('summary')
  async getSummary(@Query('period') period?: string) {
    // 1. KPIs Generales Reales
    const kpisRaw: any[] = await this.prisma.$queryRaw`
      SELECT 
        count(*)::int as "totalOrders", 
        COALESCE(SUM(CAST("grossTotalPen" AS numeric)), 0)::float as "totalGrossRevenuePen"
      FROM orders_journal;
    `;

    const totalOrders = kpisRaw[0]?.totalOrders || 0;
    const totalGrossRevenuePen = kpisRaw[0]?.totalGrossRevenuePen || 0;
    const netRevenuePen = totalGrossRevenuePen / 1.18;
    const aovPen = totalOrders > 0 ? totalGrossRevenuePen / totalOrders : 0;

    // Total de prendas vendidas reales
    const totalUnitsRaw: any[] = await this.prisma.$queryRaw`
      SELECT COALESCE(SUM(quantity), 0)::int as "totalUnitsSold"
      FROM order_lines
      WHERE "isShippingService" = false;
    `;
    const totalUnitsSold = totalUnitsRaw[0]?.totalUnitsSold || 0;
    const upt = totalOrders > 0 ? totalUnitsSold / totalOrders : 0;

    // 2. Curva de Tallas Real (S / M / L) calculada sobre prendas vendidas
    const sizesRaw: any[] = await this.prisma.$queryRaw`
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

    // daysOfInventory eliminado del payload: la consulta sólo agrupa ventas por talla
    // y no dispone de velocidad diaria real por talla; se evita enviar constantes inventadas.
    const sizesMap: Record<string, { count: number; percentage: number; status: string }> = {
      S: { count: 0, percentage: 0, status: 'NORMAL' },
      M: { count: 0, percentage: 0, status: 'NORMAL' },
      L: { count: 0, percentage: 0, status: 'NORMAL' },
    };

    for (const r of sizesRaw) {
      const sz = (r.size || '').toUpperCase().trim();
      if (sizesMap[sz]) {
        sizesMap[sz] = {
          count: r.total_qty,
          percentage: r.percentage,
          status: r.percentage >= 40 ? 'CRITICAL' : r.percentage >= 30 ? 'HEALTHY' : 'SLOW',
        };
      }
    }

    // 3. Familias de Prenda Reales
    const categoriesRaw: any[] = await this.prisma.$queryRaw`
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

    // 4. Modalidad y Destinos de Entrega Reales (Shopify + BSale Redes + overrides operativos)
    const deliveryModesRaw: any[] = await this.prisma.$queryRaw`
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

    // 5. Top Modelos Reales con Imagen de Shopify
    const topProductsRaw: any[] = await this.prisma.$queryRaw`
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

    // 6. Inventario Estancado / Stock Frío Real (Prendas con stock en BSale y 0 ventas en la web)
    const deadStockRaw: any[] = await this.prisma.$queryRaw`
      SELECT 
        count(DISTINCT vm."productName")::int as "deadStockCount",
        COALESCE(SUM(snp."bsaleOfficeAvailable"), 0)::int as "deadStockUnits"
      FROM variant_mappings vm
      JOIN inventory_snapshots snp ON vm."shopifyVariantId" = snp."shopifyVariantId"
      LEFT JOIN order_lines ol ON vm."shopifyVariantId" = ol."shopifyVariantId"
      WHERE ol."id" IS NULL AND snp."bsaleOfficeAvailable" > 5;
    `;

    return {
      period: period || 'all',
      kpis: {
        totalGrossRevenuePen,
        netRevenuePen,
        totalOrders,
        totalUnitsSold,
        aovPen,
        upt,
        deadStockModelsCount: deadStockRaw[0]?.deadStockCount || 0,
        deadStockUnits: deadStockRaw[0]?.deadStockUnits || 0,
      },
      sizeDistribution: sizesMap,
      categories: categoriesRaw,
      deliveryModes: deliveryModesRaw,
      topModels: topProductsRaw,
    };
  }
}
