/**
 * Puerto de lectura del resumen de analítica (G-03/G-04): las 7 consultas
 * SQL viven en infraestructura (`infrastructure/prisma-analytics-query.ts`)
 * y la aplicación sólo conoce este puerto con filas tipadas. Nunca importa
 * Prisma ni la capa de infraestructura.
 */
export interface OrdersKpiRow {
  totalOrders: number;
  totalGrossRevenuePen: number;
}

export interface UnitsSoldRow {
  totalUnitsSold: number;
}

export interface SizeSalesRow {
  size: string | null;
  total_qty: number;
  percentage: number;
}

export interface CategorySalesRow {
  name: string;
  qty: number;
  revenue: number;
  share: number;
}

export interface DeliveryModeSalesRow {
  name: string;
  ordersCount: number;
  share: number;
  revenue: number;
}

export interface TopModelSalesRow {
  name: string;
  imageUrl: string | null;
  qtySold: number;
  revenue: number;
  bsaleSku: string | null;
  stockBsale: number;
}

export interface DeadStockRow {
  deadStockCount: number;
  deadStockUnits: number;
}

/**
 * Las consultas se devuelven con la misma forma cruda que el controlador
 * original leía de Prisma (`$queryRaw`): las monocolumna devuelven la
 * primera fila o `undefined`; las agregadas, el arreglo completo.
 */
export interface AnalyticsQueryPort {
  /** 1. KPIs generales (orders_journal). */
  findOrdersKpi(): Promise<OrdersKpiRow | undefined>;

  /** 2. Unidades vendidas (order_lines, excluye envíos). */
  findUnitsSold(): Promise<UnitsSoldRow | undefined>;

  /** 3. Curva de tallas S/M/L sobre prendas vendidas. */
  findSizeSales(): Promise<SizeSalesRow[]>;

  /** 4. Familias de prenda (HOODIE/JACKET/PANT/JORT/ resto). */
  findCategorySales(): Promise<CategorySalesRow[]>;

  /** 5. Modalidad y destinos de entrega. */
  findDeliveryModeSales(): Promise<DeliveryModeSalesRow[]>;

  /** 6. Top 5 modelos con imagen de Shopify (LIMIT 5 en la consulta). */
  findTopModels(): Promise<TopModelSalesRow[]>;

  /** 7. Inventario estancado / stock frío. */
  findDeadStock(): Promise<DeadStockRow | undefined>;
}

export const ANALYTICS_QUERY_PORT = Symbol('AnalyticsQueryPort');
