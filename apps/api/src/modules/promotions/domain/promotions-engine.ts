export interface RawPromotionRow {
  sku: string;
  salePrice: number;
  originalPrice: number;
}

export interface ValidatedPromotionItem {
  sku: string;
  originalPrice: number;
  salePrice: number;
  discountPercent: number;
}

export interface RejectedPromotionRow {
  sku: string;
  salePrice: number;
  originalPrice: number;
  reason: 'SALE_PRICE_NOT_LOWER_THAN_ORIGINAL' | 'INVALID_PRICE' | 'MISSING_SKU';
}

export interface ParseResult {
  valid: ValidatedPromotionItem[];
  rejected: RejectedPromotionRow[];
}

export interface CampaignVariantItem {
  shopifyVariantId: string;
  sku: string;
  originalPrice: number;
  salePrice: number;
}

export interface ShopifyVariantPriceUpdate {
  id: string; // gid://shopify/ProductVariant/{id}
  price: string;
  compareAtPrice: string | null;
}

/**
 * Validador y Parser de Filas de Campaña Promocional
 */
export class ExcelCampaignParser {
  public parseRows(rows: RawPromotionRow[]): ParseResult {
    const valid: ValidatedPromotionItem[] = [];
    const rejected: RejectedPromotionRow[] = [];

    for (const r of rows) {
      const sku = (r.sku || '').trim();
      const sale = Number(r.salePrice);
      const original = Number(r.originalPrice);

      if (!sku) {
        rejected.push({ ...r, reason: 'MISSING_SKU' });
        continue;
      }

      if (isNaN(sale) || sale <= 0 || isNaN(original) || original <= 0) {
        rejected.push({ ...r, reason: 'INVALID_PRICE' });
        continue;
      }

      // Regla de Negocio RN-301: salePrice < originalPrice estricto
      if (sale >= original) {
        rejected.push({ ...r, reason: 'SALE_PRICE_NOT_LOWER_THAN_ORIGINAL' });
        continue;
      }

      const discountPercent = ((original - sale) / original) * 100;
      valid.push({
        sku,
        originalPrice: original,
        salePrice: sale,
        discountPercent,
      });
    }

    return { valid, rejected };
  }
}

/**
 * Motor de Ensamblado de Campañas (PromotionCampaignEngine)
 * Genera las mutaciones GraphQL productVariantsBulkUpdate para:
 * 1. Activación a las 00:00 (price = salePrice, compareAtPrice = originalPrice)
 * 2. Reversión / Rollback a las 23:59 (price = originalPrice, compareAtPrice = null)
 */
export class PromotionCampaignEngine {
  public buildActivationPayload(items: CampaignVariantItem[]): ShopifyVariantPriceUpdate[] {
    return items.map((i) => ({
      id: i.shopifyVariantId.startsWith('gid://')
        ? i.shopifyVariantId
        : `gid://shopify/ProductVariant/${i.shopifyVariantId}`,
      price: i.salePrice.toFixed(2),
      compareAtPrice: i.originalPrice.toFixed(2),
    }));
  }

  public buildRollbackPayload(items: CampaignVariantItem[]): ShopifyVariantPriceUpdate[] {
    return items.map((i) => ({
      id: i.shopifyVariantId.startsWith('gid://')
        ? i.shopifyVariantId
        : `gid://shopify/ProductVariant/${i.shopifyVariantId}`,
      price: i.originalPrice.toFixed(2),
      compareAtPrice: null,
    }));
  }
}
