import { MatchStatus } from '@fuse/shared-types';
import { normalizeSku } from '../../../shared/utils/sku';

export { normalizeSku };

export interface ExistingMappingInput {
  id?: string;
  shopifyVariantId: string;
  shopifyProductId?: string | null;
  shopifySku?: string | null;
  /** ID del InventoryItem de Shopify: objetivo real de lectura y escritura de stock. */
  shopifyInventoryItemId?: string | null;
  bsaleVariantId: number;
  bsaleProductId: number;
  bsaleSku: string;
  productName: string;
  size: string;
  imageUrl?: string | null;
  matchStatus: MatchStatus;
  verifiedAt?: Date | string | null;
}

export interface ShopifyVariantInput {
  shopifyVariantId: string;
  shopifyProductId: string;
  shopifyInventoryItemId?: string | null;
  productTitle?: string;
  title: string; // Talla (S, M, L)
  sku: string | null;
  imageUrl?: string | null;
}

export interface BsaleVariantInput {
  bsaleVariantId: number;
  bsaleProductId: number;
  productName: string;
  code: string; // SKU / Código de barras
  description: string; // Talla (S, M, L)
}

export interface ResolvedMapping {
  shopifyVariantId: string;
  shopifyProductId?: string;
  shopifySku?: string | null;
  shopifyInventoryItemId?: string | null;
  bsaleVariantId: number;
  bsaleProductId: number;
  bsaleSku: string;
  productName: string;
  size: string;
  imageUrl?: string | null;
  matchStatus: MatchStatus;
  verifiedAt?: Date | string | null;
}

export interface UnresolvedMapping {
  shopifyVariantId: string;
  shopifyProductId?: string;
  shopifySku?: string | null;
  shopifyInventoryItemId?: string | null;
  productTitle?: string;
  title: string;
  imageUrl?: string | null;
  bsaleVariantId?: number;
  bsaleProductId?: number;
  bsaleSku?: string;
  productName?: string;
  size?: string;
  matchStatus: MatchStatus.REVIEW_REQUIRED;
  reviewReason: 'SKU_NULL_IN_SHOPIFY' | 'NO_BSALE_MATCH' | 'SKU_COLLISION' | 'SIZE_MISMATCH';
}

export interface ResolutionResult {
  resolved: ResolvedMapping[];
  needsReview: UnresolvedMapping[];
}

function normalizeSize(val: string | null | undefined): string {
  const norm = (val || '').trim().toUpperCase();
  if (norm === 'DEFAULT TITLE') return '';
  return norm;
}

function normalizeProductName(val: string | null | undefined): string {
  return (val || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Resolvedor de Equivalencias de Catálogo (SkuEquivalenceResolver)
 * Reglas de estados (MatchStatus):
 * - Códigos iguales (SKU normalizado: uppercase, trim, sin espacios ni guiones) y fila ya verificada
 *   → MATCH_CONFIRMADO (conservar verifiedAt).
 * - Códigos iguales y nunca verificada → AUTO_SKU.
 * - Códigos distintos o alguno ausente / colisión / discrepancia de talla → REVIEW_REQUIRED.
 */
export class SkuEquivalenceResolver {
  public resolve(params: {
    existingMappings: ExistingMappingInput[];
    shopifyVariants: ShopifyVariantInput[];
    bsaleVariants: BsaleVariantInput[];
  }): ResolutionResult {
    const existingMap = new Map<string, ExistingMappingInput>();
    for (const em of params.existingMappings) {
      existingMap.set(em.shopifyVariantId, em);
    }

    // Indexar BSale por SKU normalizado y por (nombre de producto, talla) como soporte para revisión
    const bsaleSkuMap = new Map<string, BsaleVariantInput[]>();
    const bsaleByNameAndSize = new Map<string, BsaleVariantInput>();
    for (const bv of params.bsaleVariants) {
      const normSku = normalizeSku(bv.code);
      if (normSku) {
        if (!bsaleSkuMap.has(normSku)) {
          bsaleSkuMap.set(normSku, []);
        }
        bsaleSkuMap.get(normSku)!.push(bv);
      }
      const nameKey = `${normalizeProductName(bv.productName)}::${normalizeSize(bv.description)}`;
      if (normalizeProductName(bv.productName) && !bsaleByNameAndSize.has(nameKey)) {
        bsaleByNameAndSize.set(nameKey, bv);
      }
    }

    const resolved: ResolvedMapping[] = [];
    const needsReview: UnresolvedMapping[] = [];

    for (const sv of params.shopifyVariants) {
      const exist = existingMap.get(sv.shopifyVariantId);
      const normShopifySku = normalizeSku(sv.sku);
      const fallbackBsale =
        bsaleByNameAndSize.get(
          `${normalizeProductName(sv.productTitle || exist?.productName)}::${normalizeSize(sv.title || exist?.size)}`,
        ) ?? undefined;

      // 1. Verificar si la variante en Shopify tiene SKU
      if (!normShopifySku) {
        needsReview.push({
          shopifyVariantId: sv.shopifyVariantId,
          shopifyProductId: sv.shopifyProductId,
          shopifySku: sv.sku,
          shopifyInventoryItemId: sv.shopifyInventoryItemId ?? exist?.shopifyInventoryItemId ?? null,
          productTitle: sv.productTitle,
          title: sv.title,
          imageUrl: sv.imageUrl ?? exist?.imageUrl ?? null,
          bsaleVariantId: exist?.bsaleVariantId ?? fallbackBsale?.bsaleVariantId,
          bsaleProductId: exist?.bsaleProductId ?? fallbackBsale?.bsaleProductId,
          bsaleSku: exist?.bsaleSku ?? fallbackBsale?.code,
          productName: exist?.productName || fallbackBsale?.productName || sv.productTitle,
          size: exist?.size || sv.title || fallbackBsale?.description,
          matchStatus: MatchStatus.REVIEW_REQUIRED,
          reviewReason: 'SKU_NULL_IN_SHOPIFY',
        });
        continue;
      }

      // 2. Buscar coincidencia en BSale por SKU normalizado
      const candidates = bsaleSkuMap.get(normShopifySku) || [];

      if (candidates.length === 0) {
        needsReview.push({
          shopifyVariantId: sv.shopifyVariantId,
          shopifyProductId: sv.shopifyProductId,
          shopifySku: sv.sku,
          shopifyInventoryItemId: sv.shopifyInventoryItemId ?? exist?.shopifyInventoryItemId ?? null,
          productTitle: sv.productTitle,
          title: sv.title,
          imageUrl: sv.imageUrl ?? exist?.imageUrl ?? null,
          bsaleVariantId: exist?.bsaleVariantId ?? fallbackBsale?.bsaleVariantId,
          bsaleProductId: exist?.bsaleProductId ?? fallbackBsale?.bsaleProductId,
          bsaleSku: exist?.bsaleSku ?? fallbackBsale?.code,
          productName: exist?.productName || fallbackBsale?.productName || sv.productTitle,
          size: exist?.size || sv.title || fallbackBsale?.description,
          matchStatus: MatchStatus.REVIEW_REQUIRED,
          reviewReason: 'NO_BSALE_MATCH',
        });
        continue;
      }

      if (candidates.length > 1) {
        const primary = candidates[0];
        needsReview.push({
          shopifyVariantId: sv.shopifyVariantId,
          shopifyProductId: sv.shopifyProductId,
          shopifySku: sv.sku,
          shopifyInventoryItemId: sv.shopifyInventoryItemId ?? exist?.shopifyInventoryItemId ?? null,
          productTitle: sv.productTitle,
          title: sv.title,
          imageUrl: sv.imageUrl ?? exist?.imageUrl ?? null,
          bsaleVariantId: exist?.bsaleVariantId ?? primary.bsaleVariantId,
          bsaleProductId: exist?.bsaleProductId ?? primary.bsaleProductId,
          bsaleSku: exist?.bsaleSku ?? primary.code,
          productName: exist?.productName || primary.productName || sv.productTitle,
          size: exist?.size || sv.title || primary.description,
          matchStatus: MatchStatus.REVIEW_REQUIRED,
          reviewReason: 'SKU_COLLISION',
        });
        continue;
      }

      // 3. Exactamente 1 coincidencia en BSale: validar concordancia de talla
      const match = candidates[0];
      const normShopifySize = normalizeSize(sv.title);
      const normBsaleSize = normalizeSize(match.description);

      if (normShopifySize && normBsaleSize && normShopifySize !== normBsaleSize) {
        needsReview.push({
          shopifyVariantId: sv.shopifyVariantId,
          shopifyProductId: sv.shopifyProductId,
          shopifySku: sv.sku,
          shopifyInventoryItemId: sv.shopifyInventoryItemId ?? exist?.shopifyInventoryItemId ?? null,
          productTitle: sv.productTitle,
          title: sv.title,
          imageUrl: sv.imageUrl ?? exist?.imageUrl ?? null,
          bsaleVariantId: match.bsaleVariantId,
          bsaleProductId: match.bsaleProductId,
          bsaleSku: match.code,
          productName: match.productName || exist?.productName || sv.productTitle,
          size: sv.title || match.description || exist?.size,
          matchStatus: MatchStatus.REVIEW_REQUIRED,
          reviewReason: 'SIZE_MISMATCH',
        });
        continue;
      }

      // 4. Códigos iguales 1-a-1: determinar si ya estaba verificada o es AUTO_SKU
      // Una fila marcada MATCH_CONFIRMADO conserva esa decisión aunque venga sin
      // verifiedAt: el estado es la marca del equipo y una sincronización no debe
      // borrarla (solo se degrada a AUTO_SKU si nunca fue confirmada).
      // Una fila marcada MATCH_CONFIRMADO conserva esa decisión aunque venga sin
      // verifiedAt: el estado es la marca del equipo y una sincronización no debe
      // borrarla (solo se degrada a AUTO_SKU si nunca fue confirmada).
      const isAlreadyVerified = Boolean(
        exist && (exist.verifiedAt != null || exist.matchStatus === MatchStatus.MATCH_CONFIRMADO),
      );

      resolved.push({
        shopifyVariantId: sv.shopifyVariantId,
        shopifyProductId: sv.shopifyProductId,
        shopifySku: sv.sku,
          shopifyInventoryItemId: sv.shopifyInventoryItemId ?? exist?.shopifyInventoryItemId ?? null,
        bsaleVariantId: match.bsaleVariantId,
        bsaleProductId: match.bsaleProductId,
        bsaleSku: match.code,
        productName: match.productName || exist?.productName || sv.productTitle || '',
        size: match.description || sv.title || exist?.size || '',
        imageUrl: sv.imageUrl ?? exist?.imageUrl ?? null,
        matchStatus: isAlreadyVerified ? MatchStatus.MATCH_CONFIRMADO : MatchStatus.AUTO_SKU,
        verifiedAt: isAlreadyVerified ? (exist?.verifiedAt ?? null) : null,
      });
    }

    return { resolved, needsReview };
  }
}
