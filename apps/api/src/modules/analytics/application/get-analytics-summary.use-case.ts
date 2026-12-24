import { Inject, Injectable } from '@nestjs/common';
import {
  ANALYTICS_QUERY_PORT,
  AnalyticsQueryPort,
  CategorySalesRow,
  DeliveryModeSalesRow,
  TopModelSalesRow,
} from './analytics-query.port';
import {
  AnalyticsKpis,
  SizeDistribution,
  averageOrderValuePen,
  classifySizeStatus,
  emptySizeDistribution,
  netRevenuePen,
  unitsPerOrder,
} from '../domain/analytics-rules';

/** Payload JSON de `GET analytics/summary` (contrato HTTP sin cambios). */
export interface AnalyticsSummaryResponse {
  period: string;
  kpis: AnalyticsKpis;
  sizeDistribution: SizeDistribution;
  categories: CategorySalesRow[];
  deliveryModes: DeliveryModeSalesRow[];
  topModels: TopModelSalesRow[];
}

/**
 * G-04 — Caso de uso del resumen de analítica: todas las lecturas van por
 * `AnalyticsQueryPort` (7 consultas) y las derivaciones de negocio —
 * neto sin IGV, ticket promedio, unidades por pedido y clasificación de
 * tallas por umbral — aplican las reglas puras del dominio. El controlador
 * sólo recibe el parámetro `period` y devuelve este payload tal cual.
 */
@Injectable()
export class GetAnalyticsSummaryUseCase {
  constructor(
    @Inject(ANALYTICS_QUERY_PORT)
    private readonly queries: AnalyticsQueryPort,
  ) {}

  async execute(period?: string): Promise<AnalyticsSummaryResponse> {
    // Lecturas secuenciales: mismo orden de consultas que el controlador
    // original (cada una alimenta un bloque independiente del payload).
    const kpiRow = await this.queries.findOrdersKpi();
    const unitsRow = await this.queries.findUnitsSold();
    const sizesRaw = await this.queries.findSizeSales();
    const categories = await this.queries.findCategorySales();
    const deliveryModes = await this.queries.findDeliveryModeSales();
    const topModels = await this.queries.findTopModels();
    const deadStockRow = await this.queries.findDeadStock();

    const totalOrders = kpiRow?.totalOrders || 0;
    const totalGrossRevenuePen = kpiRow?.totalGrossRevenuePen || 0;
    const totalUnitsSold = unitsRow?.totalUnitsSold || 0;

    // Curva de tallas: se normaliza la etiqueta (mayúsculas/sin espacios),
    // sólo se publican S/M/L y cada talla se clasifica por su participación.
    // daysOfInventory sigue fuera del payload: la consulta sólo agrupa
    // ventas por talla y no dispone de velocidad diaria real por talla.
    const sizeDistribution = emptySizeDistribution();
    for (const r of sizesRaw) {
      const sz = (r.size || '').toUpperCase().trim();
      if (sizeDistribution[sz]) {
        sizeDistribution[sz] = {
          count: r.total_qty,
          percentage: r.percentage,
          status: classifySizeStatus(r.percentage),
        };
      }
    }

    return {
      period: period || 'all',
      kpis: {
        totalGrossRevenuePen,
        netRevenuePen: netRevenuePen(totalGrossRevenuePen),
        totalOrders,
        totalUnitsSold,
        aovPen: averageOrderValuePen(totalGrossRevenuePen, totalOrders),
        upt: unitsPerOrder(totalUnitsSold, totalOrders),
        deadStockModelsCount: deadStockRow?.deadStockCount || 0,
        deadStockUnits: deadStockRow?.deadStockUnits || 0,
      },
      sizeDistribution,
      categories,
      deliveryModes,
      topModels,
    };
  }
}
