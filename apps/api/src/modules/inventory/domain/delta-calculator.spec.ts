import { DeltaCalculator, VariantStockComparison } from './delta-calculator';
import { COMMERCIAL_STOCK_CAP } from './effective-stock-policy';

describe('DeltaCalculator (TDD Suite — Ahorro de Cuota GraphQL / HU-002)', () => {
  let calculator: DeltaCalculator;

  beforeEach(() => {
    calculator = new DeltaCalculator();
  });

  it('no debe generar delta si el stock objetivo es idéntico al publicado en Shopify', () => {
    const item: VariantStockComparison = {
      shopifyVariantId: 'sh-var-1',
      bsaleVariantId: 1563,
      targetShopifyStock: 3,
      lastPublishedStock: 3,
    };

    const delta = calculator.calculateSingle(item);

    expect(delta.hasDelta).toBe(false);
    expect(delta.changeDelta).toBe(0);
  });

  it('debe generar delta positivo cuando el stock en Shopify debe subir', () => {
    const item: VariantStockComparison = {
      shopifyVariantId: 'sh-var-2',
      bsaleVariantId: 1519,
      targetShopifyStock: 3,
      lastPublishedStock: 1, // Subió de 1 a 3
    };

    const delta = calculator.calculateSingle(item);

    expect(delta.hasDelta).toBe(true);
    expect(delta.changeDelta).toBe(2); // +2 unidades
    expect(delta.newQuantity).toBe(3);
  });

  it('debe generar delta negativo cuando el stock en Shopify debe bajar o llegar a 0', () => {
    const item: VariantStockComparison = {
      shopifyVariantId: 'sh-var-3',
      bsaleVariantId: 1534,
      targetShopifyStock: 0,
      lastPublishedStock: 2, // Se agotó: de 2 a 0
    };

    const delta = calculator.calculateSingle(item);

    expect(delta.hasDelta).toBe(true);
    expect(delta.changeDelta).toBe(-2);
    expect(delta.newQuantity).toBe(0);
  });

  it('debe filtrar en lote y retornar ÚNICAMENTE las variantes con deltas reales', () => {
    // Simulación: Catálogo de 200 variantes donde solo 3 cambiaron
    const catalog: VariantStockComparison[] = Array.from({ length: 200 }, (_, i) => ({
      shopifyVariantId: `sh-var-${i + 1}`,
      bsaleVariantId: 1000 + i,
      targetShopifyStock: 3,
      lastPublishedStock: 3, // 197 idénticas
    }));

    // Forzar cambios en 3 variantes
    catalog[10].targetShopifyStock = 2; // de 3 a 2
    catalog[45].targetShopifyStock = 0; // de 3 a 0
    catalog[180].targetShopifyStock = 1; // de 3 a 1

    const result = calculator.filterBatchDeltas(catalog);

    expect(result.deltas).toHaveLength(3);
    expect(result.omittedCount).toBe(197);
    expect(result.efficiencyPercentage).toBeCloseTo(98.5, 1); // 98.5% de llamadas ahorradas
    expect(result.deltas.map((d) => d.shopifyVariantId)).toEqual([
      'sh-var-11',
      'sh-var-46',
      'sh-var-181',
    ]);
  });

  it('usa el mismo tope comercial que la política de stock (una sola fuente de verdad)', () => {
    const delta = calculator.calculateSingle({
      shopifyVariantId: 'sh-var-cap',
      bsaleVariantId: 1500,
      targetShopifyStock: COMMERCIAL_STOCK_CAP + 7,
      lastPublishedStock: 0,
    });

    expect(delta.newQuantity).toBe(COMMERCIAL_STOCK_CAP);
  });
});
