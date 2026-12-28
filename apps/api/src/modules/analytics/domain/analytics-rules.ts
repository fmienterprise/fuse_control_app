/**
 * G-04 — Reglas de negocio del resumen de analítica que vivían en el
 * controlador: derivación de KPIs (IGV, ticket promedio, unidades por
 * pedido) y clasificación de la curva de tallas por umbral de
 * participación. Funciones puras, sin I/O ni dependencias de infraestructura.
 */

/** Divisor IGV: precio bruto = neto * 1.18 (IGV 18%). */
export const IGV_DIVISOR = 1.18;

/** Participación (%) a partir de la cual una talla es CRITICAL. */
export const SIZE_STATUS_CRITICAL_PCT = 40;

/** Participación (%) a partir de la cual una talla es HEALTHY. */
export const SIZE_STATUS_HEALTHY_PCT = 30;

/** Estado de una talla en la curva de tallas del payload. */
export type SizeStatus = 'CRITICAL' | 'HEALTHY' | 'SLOW' | 'NORMAL';

export interface SizeDistributionEntry {
  count: number;
  percentage: number;
  status: SizeStatus;
}

/** Curva de tallas del payload `sizeDistribution` (siempre con S/M/L). */
export type SizeDistribution = Record<string, SizeDistributionEntry>;

/** KPIs del payload `kpis` (contrato JSON de GET analytics/summary). */
export interface AnalyticsKpis {
  totalGrossRevenuePen: number;
  netRevenuePen: number;
  totalOrders: number;
  totalUnitsSold: number;
  aovPen: number;
  upt: number;
  deadStockModelsCount: number;
  deadStockUnits: number;
}

/** Ingreso neto = bruto / (1 + IGV 18%). */
export function netRevenuePen(totalGrossRevenuePen: number): number {
  return totalGrossRevenuePen / IGV_DIVISOR;
}

/** Ticket promedio = bruto / pedidos; 0 pedidos → 0 (sin división por cero). */
export function averageOrderValuePen(
  totalGrossRevenuePen: number,
  totalOrders: number,
): number {
  return totalOrders > 0 ? totalGrossRevenuePen / totalOrders : 0;
}

/** Unidades por pedido = prendas vendidas / pedidos; 0 pedidos → 0. */
export function unitsPerOrder(
  totalUnitsSold: number,
  totalOrders: number,
): number {
  return totalOrders > 0 ? totalUnitsSold / totalOrders : 0;
}

/**
 * Clasifica una talla por su participación (%):
 * `>= 40` → CRITICAL, `>= 30` → HEALTHY, resto → SLOW.
 */
export function classifySizeStatus(percentage: number): SizeStatus {
  if (percentage >= SIZE_STATUS_CRITICAL_PCT) {
    return 'CRITICAL';
  }
  if (percentage >= SIZE_STATUS_HEALTHY_PCT) {
    return 'HEALTHY';
  }
  return 'SLOW';
}

/** Distribución vacía: S/M/L en 0 con estado NORMAL (tallas sin ventas). */
export function emptySizeDistribution(): SizeDistribution {
  return {
    S: { count: 0, percentage: 0, status: 'NORMAL' },
    M: { count: 0, percentage: 0, status: 'NORMAL' },
    L: { count: 0, percentage: 0, status: 'NORMAL' },
  };
}
