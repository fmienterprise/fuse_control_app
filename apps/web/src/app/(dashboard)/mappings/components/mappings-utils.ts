// Shared data shaping and honest display formatting for /mappings.
// Rule: NEVER fabricate data. Missing values render honest placeholders.

export interface MappingRecord {
  id: string;
  shopifyVariantId: string;
  shopifyProductId: string | null;
  shopifySku: string | null;
  bsaleProductId: number;
  bsaleVariantId: number;
  bsaleSku: string;
  productName: string;
  size: string;
  imageUrl?: string | null;
  matchStatus: string;
  sharedGroupId?: string | null;
  verifiedAt: string | null;
  listingType?: 'CREA_TU_PACK' | 'INDIVIDUAL';
  listingLabel?: string;
}

export interface MappingMetrics {
  total: number;
  confirmed: number;
  autoSku: number;
  reviewReq: number;
  missingSku: number;
}

export type SizeChipTone = 'ok' | 'auto' | 'rev' | 'out';

export interface GroupedMappingProduct {
  productName: string;
  imageUrl: string | null;
  shopifyProductId: string | null;
  variants: MappingRecord[];
  confirmedCount: number;
  autoCount: number;
  reviewCount: number;
  missingCount: number;
  semLabel: string;
  metaSummary: string;
  listingSummary: string;
}

import { sizeSortIndex } from '@/lib/utils/size-sort';

export { sizeSortIndex };

export function isMissingWebSku(v: MappingRecord): boolean {
  return !v.shopifySku || v.shopifySku.trim() === '' || v.matchStatus === 'MISSING_SKU';
}

export function isReviewRequired(v: MappingRecord): boolean {
  if (isMissingWebSku(v)) return false;
  if (v.matchStatus === 'REVIEW_REQUIRED') return true;
  return v.bsaleSku.trim() !== (v.shopifySku || '').trim();
}

export function variantTone(v: MappingRecord): SizeChipTone {
  if (isMissingWebSku(v)) return 'out';
  if (isReviewRequired(v)) return 'rev';
  if (v.matchStatus === 'AUTO_SKU') return 'auto';
  return 'ok';
}

export function variantStatusLabel(v: MappingRecord): string {
  const tone = variantTone(v);
  if (tone === 'out') return 'Sin código';
  if (tone === 'rev') return 'REV';
  if (tone === 'auto') return 'AUTO';
  return 'OK';
}

export function productSemLabel(variants: MappingRecord[]): string {
  if (variants.length === 0) return 'Sin tallas';
  const missingCount = variants.filter((v) => isMissingWebSku(v)).length;
  if (missingCount > 0) {
    return 'Falta código en la web';
  }
  const reviewCount = variants.filter((v) => isReviewRequired(v)).length;
  if (reviewCount > 0) {
    return `${reviewCount} por confirmar`;
  }
  return 'Todo alineado';
}

/** "Pack y venta individual" / "Crea Tu Pack" / "Venta individual". */
export function listingSummary(variants: MappingRecord[]): string {
  const hasPack = variants.some((v) => v.listingType === 'CREA_TU_PACK');
  const hasIndividual = variants.some((v) => v.listingType !== 'CREA_TU_PACK');
  if (hasPack && hasIndividual) return 'Pack y venta individual';
  if (hasPack) return 'Crea Tu Pack';
  return 'Venta individual';
}

export function productMetaSummary(variants: MappingRecord[]): string {
  const total = variants.length;
  const sizeWord = total === 1 ? '1 talla' : `${total} tallas`;
  const summary = listingSummary(variants);
  const missingCount = variants.filter((v) => isMissingWebSku(v)).length;
  const reviewCount = variants.filter((v) => isReviewRequired(v)).length;
  const alignedCount = total - missingCount - reviewCount;

  if (total === 1 && missingCount === 1) {
    return `${sizeWord} · ${summary} · sin código`;
  }
  if (missingCount > 0 && alignedCount === 0) {
    return `${sizeWord} · ${summary} · ${missingCount} sin código`;
  }
  const homologadasWord = alignedCount === 1 ? '1 homologada' : `${alignedCount} homologadas`;
  return `${sizeWord} · ${summary} · ${homologadasWord}`;
}

export function priorityVariantForProduct(variants: MappingRecord[]): MappingRecord | undefined {
  if (variants.length === 0) return undefined;
  const missing = variants.find((v) => isMissingWebSku(v));
  if (missing) return missing;
  const review = variants.find((v) => isReviewRequired(v));
  if (review) return review;
  return variants[0];
}

export function groupMappingProducts(items: MappingRecord[]): GroupedMappingProduct[] {
  const map = new Map<string, MappingRecord[]>();
  for (const item of items) {
    const key = item.productName || 'Prenda sin nombre';
    if (!map.has(key)) {
      map.set(key, []);
    }
    map.get(key)!.push(item);
  }

  return Array.from(map.entries()).map(([productName, rawVariants]) => {
    // Variants: individual listings first, then packs, each by size.
    const variants = [...rawVariants].sort((a, b) => {
      const aIsPack = a.listingType === 'CREA_TU_PACK' ? 1 : 0;
      const bIsPack = b.listingType === 'CREA_TU_PACK' ? 1 : 0;
      if (aIsPack !== bIsPack) return aIsPack - bIsPack;
      return sizeSortIndex(a.size) - sizeSortIndex(b.size);
    });
    const firstImage = variants.find((v) => !!v.imageUrl)?.imageUrl || null;
    const missingCount = variants.filter((v) => isMissingWebSku(v)).length;
    const reviewCount = variants.filter((v) => isReviewRequired(v)).length;
    const autoCount = variants.filter((v) => variantTone(v) === 'auto').length;
    const confirmedCount = variants.filter((v) => variantTone(v) === 'ok').length;
    const summary = listingSummary(variants);

    return {
      productName,
      imageUrl: firstImage,
      shopifyProductId: variants[0]?.shopifyProductId || null,
      variants,
      confirmedCount,
      autoCount,
      reviewCount,
      missingCount,
      semLabel: productSemLabel(variants),
      metaSummary: productMetaSummary(variants),
      listingSummary: summary,
    };
  });
}

export function formatVerifiedAt(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const min = String(d.getUTCMinutes()).padStart(2, '0');
  return `Verificada el ${dd}/${mm}/${yyyy} · ${hh}:${min}`;
}
