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

/** Registro homologado de catálogo (`variant_mappings`) usado por las campañas. */
export interface HomologatedSkuMapping {
  id: string;
  bsaleSku: string;
  shopifySku?: string | null;
}

/** Item de campaña listo para persistirse en `campaigns.items` (snapshot). */
export interface CampaignItemDraft {
  variantMappingId: string;
  originalPricePen: number;
  salePricePen: number;
  originalCompareAtPen: number;
}

/**
 * Regla de negocio — Homologación de SKUs con el catálogo: solo las filas
 * válidas cuyo SKU coincide con una prenda homologada (`bsaleSku` o
 * `shopifySku`) pueden volverse items de una campaña; el resto se descarta y
 * el orden de las filas válidas se conserva. El item guarda los precios de la
 * fila y usa el precio original como precio de comparación (etiqueta de
 * oferta en Shopify).
 */
export function matchCampaignItems(
  valid: ValidatedPromotionItem[],
  mappings: HomologatedSkuMapping[],
): CampaignItemDraft[] {
  const mappingBySku = new Map<string, HomologatedSkuMapping>();
  for (const m of mappings) {
    mappingBySku.set(m.bsaleSku, m);
    if (m.shopifySku) mappingBySku.set(m.shopifySku, m);
  }

  const items: CampaignItemDraft[] = [];
  for (const item of valid) {
    const mapping = mappingBySku.get(item.sku);
    if (mapping) {
      items.push({
        variantMappingId: mapping.id,
        originalPricePen: item.originalPrice,
        salePricePen: item.salePrice,
        originalCompareAtPen: item.originalPrice,
      });
    }
  }
  return items;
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
