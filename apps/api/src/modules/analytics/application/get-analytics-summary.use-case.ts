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
    // C1/T58 — las 7 lecturas son independientes (cada una alimenta un
    // bloque distinto del payload): se disparan JUNTAS con `Promise.all`
    // en el MISMO orden de invocación de siempre. La semántica de error por
    // consulta no cambia: sin try/catch, el primer rechazo propaga y aborta
    // `execute()` con el mismo error que propagaba el primer await que
    // fallaba (son sólo lecturas; si varias fallan a la vez, cuál rechaza
    // primero depende del tiempo, no del orden).
    const [kpiRow, unitsRow, sizesRaw, categories, deliveryModes, topModels, deadStockRow] =
      await Promise.all([
        this.queries.findOrdersKpi(),
        this.queries.findUnitsSold(),
        this.queries.findSizeSales(),
        this.queries.findCategorySales(),
        this.queries.findDeliveryModeSales(),
        this.queries.findTopModels(),
        this.queries.findDeadStock(),
      ]);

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
