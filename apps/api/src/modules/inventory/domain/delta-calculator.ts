import { COMMERCIAL_STOCK_CAP } from './effective-stock-policy';

export interface VariantStockComparison {
  shopifyVariantId: string;
  bsaleVariantId: number;
  targetShopifyStock: number;
  lastPublishedStock: number;
}

export interface SingleDeltaResult {
  shopifyVariantId: string;
  bsaleVariantId: number;
  hasDelta: boolean;
  changeDelta: number;
  newQuantity: number;
  previousQuantity: number;
}

export interface BatchDeltaResult {
  deltas: SingleDeltaResult[];
  totalEvaluated: number;
  omittedCount: number;
  efficiencyPercentage: number;
}

/**
 * Calculador de Deltas de Inventario
 * Responsabilidad única: comparar el stock objetivo (calculado por EffectiveStockPolicy)
 * contra el último snapshot publicado en Shopify, filtrando únicamente las variantes que
 * realmente cambiaron para optimizar la cuota de la API GraphQL.
 */
export class DeltaCalculator {
  public calculateSingle(item: VariantStockComparison): SingleDeltaResult {
    const previousQuantity = Math.max(0, Math.floor(item.lastPublishedStock));
    const newQuantity = Math.max(0, Math.min(COMMERCIAL_STOCK_CAP, Math.floor(item.targetShopifyStock)));
    const changeDelta = newQuantity - previousQuantity;
    const hasDelta = changeDelta !== 0;

    return {
      shopifyVariantId: item.shopifyVariantId,
      bsaleVariantId: item.bsaleVariantId,
      hasDelta,
      changeDelta,
      newQuantity,
      previousQuantity,
    };
  }

  public filterBatchDeltas(items: VariantStockComparison[]): BatchDeltaResult {
    const totalEvaluated = items.length;
    const deltas: SingleDeltaResult[] = [];

    for (const item of items) {
      const res = this.calculateSingle(item);
      if (res.hasDelta) {
        deltas.push(res);
      }
    }

    const omittedCount = totalEvaluated - deltas.length;
    const efficiencyPercentage =
      totalEvaluated > 0 ? (omittedCount / totalEvaluated) * 100 : 100;

    return {
      deltas,
      totalEvaluated,
      omittedCount,
      efficiencyPercentage,
    };
  }
}
