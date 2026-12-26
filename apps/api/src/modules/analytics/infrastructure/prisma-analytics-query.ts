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
 * Fase 3 (T5/S2): `findDeliveryModeSales` lee `delivery_mode` del satélite
 * tipado `order_shipments` (sin SQL contra columnas invisibles); las demás
 * consultas usan columnas declaradas y permanecen idénticas.
 *
 * Remediación (guardian-remediation-v1, hallazgo 3): `findTopModels` y
 * `findDeadStock` salen de `$queryRaw` (JOINs crudos sobre variant_mappings /
 * inventory_snapshots / order_lines) a consultas TIPADAS con agregación en JS
 * que replica la semántica SQL exacta (ver cada método). Ninguna consulta
 * nueva en SQL crudo.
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
    // Fase 3 (T5/S2): `delivery_mode` vive en el satélite tipado
    // `order_shipments`; el CASE y las agregaciones del SQL se replican en JS
    // con la MISMA semántica (inclusive la lógica de tres valores de
    // `NOT (state = 'FAILED' AND errorCode = 'BSALE_VOIDED')`), el mismo
    // redondeo y el mismo orden por conteo descendente.
    const [journalRows, typedRows]: [any[], any[]] = await Promise.all([
      this.prisma.orderJournal.findMany({
        select: {
          state: true,
          errorCode: true,
          documentTypeId: true,
          channel: true,
          shippingServiceVariantId: true,
          grossTotalPen: true,
          salesId: true,
        },
      }),
      this.prisma.order.findMany({
        select: { salesId: true, shipment: { select: { deliveryMode: true } } },
      }),
    ]);
    const deliveryModeBySalesId = new Map<string, string | null>(
      (typedRows ?? []).map((row: any) => [
        String(row?.salesId),
        row?.shipment?.deliveryMode ?? null,
      ]),
    );
    const NOT_BRANCH_MODES = ['shipping_override', 'home_delivery', 'courier_branch'];
    const groups = new Map<string, { ordersCount: number; revenueCents: number }>();
    for (const row of journalRows ?? []) {
      // WHERE NOT (state = 'FAILED' AND errorCode = 'BSALE_VOIDED') — en SQL,
      // state FAILED con errorCode NULL produce NULL → la fila se excluye.
      if (row.state === 'FAILED' && row.errorCode !== 'BSALE_VOIDED') continue;
      const deliveryMode = deliveryModeBySalesId.get(String(row.salesId)) ?? null;
      const doc = row.documentTypeId;
      let name: string;
      if (
        deliveryMode === 'store_pickup' ||
        ((doc === 49 || doc === 51) && !NOT_BRANCH_MODES.includes(deliveryMode ?? ''))
      ) {
        name = 'Recojo en Tienda Lima Norte';
      } else if (
        String(row.channel ?? '').toUpperCase() === 'TIENDA' &&
        doc !== null &&
        doc !== 49 &&
        doc !== 51
      ) {
        name = 'Venta en Tienda (Mostrador)';
      } else if (row.shippingServiceVariantId === 453) {
        name = 'Envío Lima & Callao (Olva)';
      } else if (row.shippingServiceVariantId === 454) {
        name = 'Envío Provincias (Shalom / Olva)';
      } else {
        name = 'Envío Redes / General';
      }
      const group = groups.get(name) ?? { ordersCount: 0, revenueCents: 0 };
      group.ordersCount += 1;
      // Decimal(12,2): suma exacta en céntimos (evita deriva de flotantes).
      group.revenueCents += Math.round(Number(row.grossTotalPen ?? 0) * 100);
      groups.set(name, group);
    }
    const totalOrders = [...groups.values()].reduce(
      (sum, group) => sum + group.ordersCount,
      0,
    );
    const rows: DeliveryModeSalesRow[] = [...groups.entries()].map(([name, group]) => ({
      name,
      ordersCount: group.ordersCount,
      share: totalOrders > 0 ? Number(((group.ordersCount * 100) / totalOrders).toFixed(1)) : 0,
      revenue: group.revenueCents / 100,
    }));
    // ORDER BY "ordersCount" DESC (en SQL el desempate era arbitrario; acá es
    // estable: conserva el orden de primera aparición).
    rows.sort((a, b) => b.ordersCount - a.ordersCount);
    return rows;
  }

  async findTopModels(): Promise<TopModelSalesRow[]> {
    // Remediación (hallazgo 3): la agregación SQL se replica en JS sobre filas
    // tipadas con la MISMA semántica:
    //  · INNER JOIN variant_mappings → sólo líneas con mapping homologado;
    //  · LEFT JOIN inventory_snapshots → SUM ignora NULL (COALESCE → 0);
    //  · MAX(text) → máximo lexicográfico de los no nulos (mismo resultado
    //    cuando el grupo tiene un solo valor, caso habitual);
    //  · ROUND(SUM(precio × cantidad), 2) → exacto vía céntimos enteros
    //    (columna Decimal(12,2): sin deriva de flotantes);
    //  · ORDER BY qtySold DESC con desempate ESTABLE por primera aparición
    //    (en SQL el desempate era arbitrario) y LIMIT 5.
    const [lines, mappings] = await Promise.all([
      this.prisma.orderLine.findMany({
        where: { isShippingService: false },
        select: { shopifyVariantId: true, quantity: true, shopifyUnitPricePen: true },
      }),
      this.prisma.variantMapping.findMany({
        select: {
          shopifyVariantId: true,
          productName: true,
          imageUrl: true,
          bsaleSku: true,
          snapshot: { select: { bsaleOfficeAvailable: true } },
        },
      }),
    ]);

    const mappingById = new Map<
      string,
      {
        productName: string;
        imageUrl: string | null;
        bsaleSku: string | null;
        stock: number | null;
      }
    >(
      (mappings ?? []).map((m: any) => [
        m.shopifyVariantId,
        {
          productName: m.productName,
          imageUrl: m.imageUrl ?? null,
          bsaleSku: m.bsaleSku ?? null,
          stock: m.snapshot?.bsaleOfficeAvailable ?? null,
        },
      ]),
    );

    const groups = new Map<
      string,
      {
        qtySold: number;
        revenueCents: number;
        imageUrl: string | null;
        bsaleSku: string | null;
        stockBsale: number;
      }
    >();
    for (const line of lines ?? []) {
      const mapping =
        line.shopifyVariantId != null ? mappingById.get(line.shopifyVariantId) : undefined;
      if (!mapping) continue; // INNER JOIN variant_mappings
      const group = groups.get(mapping.productName) ?? {
        qtySold: 0,
        revenueCents: 0,
        imageUrl: null,
        bsaleSku: null,
        stockBsale: 0,
      };
      const qty = Number(line.quantity ?? 0);
      group.qtySold += qty;
      group.revenueCents += Math.round(Number(line.shopifyUnitPricePen ?? 0) * 100) * qty;
      if (mapping.imageUrl !== null && (group.imageUrl === null || mapping.imageUrl > group.imageUrl)) {
        group.imageUrl = mapping.imageUrl;
      }
      if (mapping.bsaleSku !== null && (group.bsaleSku === null || mapping.bsaleSku > group.bsaleSku)) {
        group.bsaleSku = mapping.bsaleSku;
      }
      if (mapping.stock !== null) group.stockBsale += mapping.stock;
      groups.set(mapping.productName, group);
    }

    const rows: TopModelSalesRow[] = [...groups.entries()].map(([name, group]) => ({
      name,
      imageUrl: group.imageUrl,
      qtySold: group.qtySold,
      revenue: group.revenueCents / 100,
      bsaleSku: group.bsaleSku,
      stockBsale: group.stockBsale,
    }));
    rows.sort((a, b) => b.qtySold - a.qtySold); // estable: desempate por aparición
    return rows.slice(0, 5); // LIMIT 5
  }

  async findDeadStock(): Promise<DeadStockRow | undefined> {
    // Remediación (hallazgo 3): los JOINs crudos se replican con filas tipadas
    // y la MISMA semántica:
    //  · INNER JOIN inventory_snapshots → sólo snapshots con mapping;
    //  · LEFT JOIN order_lines WHERE ol.id IS NULL → mappings SIN ninguna
    //    línea de pedido (cualquier valor de isShippingService);
    //  · snp."bsaleOfficeAvailable" > 5 → en el `where` tipado (NULL excluido);
    //  · count(DISTINCT productName) → Set; SUM + COALESCE → 0.
    // El SQL devolvía SIEMPRE una fila: acá también.
    const [snapshots, lines] = await Promise.all([
      this.prisma.inventorySnapshot.findMany({
        where: { bsaleOfficeAvailable: { gt: 5 } },
        select: {
          bsaleOfficeAvailable: true,
          variantMapping: { select: { productName: true, shopifyVariantId: true } },
        },
      }),
      this.prisma.orderLine.findMany({ select: { shopifyVariantId: true } }),
    ]);

    const variantIdsWithLines = new Set(
      (lines ?? [])
        .map((line: any) => line.shopifyVariantId)
        .filter((id: any) => id != null), // NULL nunca iguala un id
    );
    const productNames = new Set<string>();
    let deadStockUnits = 0;
    for (const row of snapshots ?? []) {
      const mapping = row.variantMapping; // INNER JOIN: sólo filas con mapping
      if (!mapping) continue;
      if (variantIdsWithLines.has(mapping.shopifyVariantId)) continue; // ol.id IS NULL
      productNames.add(mapping.productName);
      deadStockUnits += row.bsaleOfficeAvailable ?? 0; // SUM ignora NULL
    }
    return { deadStockCount: productNames.size, deadStockUnits };
  }
}
