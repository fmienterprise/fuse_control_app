export interface SharedGroupContext {
  groupId: string;
  totalPhysicalAvailable: number;
  totalSharedMembers: number;
  allocatedCap: number;
}

export interface StockCalculationInput {
  shopifyVariantId: string;
  bsaleVariantId: number;
  bsaleOfficeAvailable: number;
  unfulfilledPaidOrdersQty: number;
  sharedGroup?: SharedGroupContext;
}

export interface StockCalculationResult {
  shopifyVariantId: string;
  bsaleVariantId: number;
  grossAvailable: number;
  reservedUnfulfilled: number;
  effectiveAvailable: number;
  targetShopifyStock: number;
  reason: 'CAPPED_AT_3' | 'EXACT_STOCK' | 'OUT_OF_STOCK' | 'PAID_ORDERS_DEDUCTED' | 'SHARED_GROUP_ALLOCATED';
}

const EXCLUDED_NON_COMMERCIAL_VARIANT_IDS = new Set([453, 454]);
export const COMMERCIAL_STOCK_CAP = 3;

/**
 * Cadena de Políticas de Stock (EffectiveStockPolicy)
 * Implementa las reglas de dominio rescatadas de la laptop ASUS (RES-003):
 * 1. Exclusión de fletes (453/454)
 * 2. Guardia de órdenes pagadas pendientes (dispatch=0)
 * 3. Reparto de capacidad en los 45 grupos compartidos
 * 4. Cota comercial min(Q, 3) (incluyendo 0, 1 y 2)
 */
export class EffectiveStockPolicy {
  public calculate(input: StockCalculationInput): StockCalculationResult {
    // 1. Exclusión de variantes de servicio no comerciales (Flete Lima 453 y Flete Prov 454)
    if (EXCLUDED_NON_COMMERCIAL_VARIANT_IDS.has(input.bsaleVariantId)) {
      throw new Error('NON_COMMERCIAL_VARIANT_EXCLUDED');
    }

    const grossAvailable = Math.max(0, Math.floor(input.bsaleOfficeAvailable));
    const reservedUnfulfilled = Math.max(0, Math.floor(input.unfulfilledPaidOrdersQty || 0));

    // 2. Guardia de órdenes pagadas pendientes de despacho físico en almacén
    const afterPaidGuard = Math.max(0, grossAvailable - reservedUnfulfilled);

    // 3. Control de los 45 grupos compartidos (evitar sobreprometer inventario físico)
    let effectiveAvailable = afterPaidGuard;
    let isGroupCapApplied = false;

    if (input.sharedGroup) {
      const allocated = Math.max(0, Math.floor(input.sharedGroup.allocatedCap));
      if (allocated < effectiveAvailable) {
        effectiveAvailable = allocated;
        isGroupCapApplied = true;
      }
    }

    // 4. Aplicación de la Cota Comercial min(Q, 3)
    const targetShopifyStock = Math.min(effectiveAvailable, COMMERCIAL_STOCK_CAP);

    // 5. Determinación de la razón de auditoría
    let reason: StockCalculationResult['reason'];
    if (targetShopifyStock === 0) {
      reason = 'OUT_OF_STOCK';
    } else if (isGroupCapApplied) {
      reason = 'SHARED_GROUP_ALLOCATED';
    } else if (reservedUnfulfilled > 0) {
      reason = 'PAID_ORDERS_DEDUCTED';
    } else if (effectiveAvailable >= COMMERCIAL_STOCK_CAP) {
      reason = 'CAPPED_AT_3';
    } else {
      reason = 'EXACT_STOCK';
    }

    return {
      shopifyVariantId: input.shopifyVariantId,
      bsaleVariantId: input.bsaleVariantId,
      grossAvailable,
      reservedUnfulfilled,
      effectiveAvailable,
      targetShopifyStock,
      reason,
    };
  }
}
