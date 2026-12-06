// Shared data shaping and honest display formatting for /inventory.
// Rule: NEVER fabricate data. Missing values render honest placeholders.

export interface SnapshotItem {
  shopifyVariantId: string;
  shopifyProductId?: string;
  productName: string;
  size: string;
  imageUrl?: string | null;
  bsaleSku: string;
  shopifySku: string | null;
  bsaleVariantId: number;
  isSharedGroup: boolean;
  sharedGroupId: string | null;
  listingType?: 'INDIVIDUAL' | 'CREA_TU_PACK';
  listingLabel?: string;
  bsaleOfficeAvailable: number;
  reservedPending: number;
  effectiveTarget: number;
  shopifyPublished: number;
  lastSyncedAt: string | null;
}

export type ChipTone = 'ok' | 'low' | 'out';

export interface SizeGroup {
  size: string;
  physical: number;
  retained: number;
  published: number;
  target: number;
  chip: ChipTone;
  variants: SnapshotItem[];
}

export type StockStatus = 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK';

export interface GroupedInventoryProduct {
  productName: string;
  imageUrl?: string | null;
  variants: SnapshotItem[];
  sizeGroups: SizeGroup[];
  totalBsaleAvailable: number;
  totalReservedPending: number;
  totalShopifyPublished: number;
  totalEffectiveTarget: number;
  hasSharedGroup: boolean;
  stockStatus: StockStatus;
  semLabel: string;
}

import { sizeSortIndex } from '@/lib/utils/size-sort';

export { sizeSortIndex };

/**
 * Chip tone per size based on what the web can actually sell (effective target).
 * 0 → out, 1–2 → low, 3+ → ok.
 */
export function chipForTarget(target: number): ChipTone {
  if (target <= 0) return 'out';
  if (target < 3) return 'low';
  return 'ok';
}

/** Text label for the per-size semaphore. Never color alone. */
export function semLabelFor(sizeGroups: SizeGroup[]): string {
  if (sizeGroups.length === 0) return 'Sin tallas';
  const outCount = sizeGroups.filter((sg) => sg.chip === 'out').length;
  if (outCount === sizeGroups.length) return 'Agotado';
  if (outCount > 0) return `${outCount} talla${outCount > 1 ? 's' : ''} agotada${outCount > 1 ? 's' : ''}`;
  if (sizeGroups.some((sg) => sg.chip === 'low')) return 'Poco stock';
  return 'En stock';
}

/** Physical stock: negatives are shortages, never raw "-N" or "-0". */
export function formatPhysical(n: number): string {
  if (n < 0) {
    const missing = Math.abs(n);
    return `\u2212${missing} (faltante ${missing})`;
  }
  return `${n} uds`;
}

/** Retention: zero is stated in words, per approved business rule. */
export function formatRetention(n: number): string {
  return n === 0 ? 'Sin retenciones' : `${n} en empaque`;
}

/** Retention count cell for the "Estado por talla" mini table. */
export function formatRetentionCount(n: number): string {
  return n === 0 ? 'Sin retenciones' : String(n);
}

export function formatUnits(n: number): string {
  return `${n} uds`;
}

/** "Pack y venta individual" / "Crea Tu Pack" / "Venta individual". */
export function listingSummary(variants: SnapshotItem[]): string {
  const hasPack = variants.some((v) => v.listingType === 'CREA_TU_PACK');
  const hasIndividual = variants.some((v) => v.listingType !== 'CREA_TU_PACK');
  if (hasPack && hasIndividual) return 'Pack y venta individual';
  if (hasPack) return 'Crea Tu Pack';
  return 'Venta individual';
}

export function groupProducts(items: SnapshotItem[]): GroupedInventoryProduct[] {
  const map = new Map<string, SnapshotItem[]>();
  for (const item of items) {
    const key = item.productName || 'Prenda sin nombre';
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(item);
  }

  return Array.from(map.entries()).map(([productName, variants]) => {
    const totalBsale = variants.reduce((acc, v) => acc + v.bsaleOfficeAvailable, 0);
    const totalReserved = variants.reduce((acc, v) => acc + v.reservedPending, 0);
    const totalPublished = variants.reduce((acc, v) => acc + v.shopifyPublished, 0);
    const totalTarget = variants.reduce((acc, v) => acc + v.effectiveTarget, 0);

    // Aggregate per distinct size: one chip per size letter.
    const bySize = new Map<string, SnapshotItem[]>();
    for (const v of variants) {
      const key = v.size || 'Única';
      if (!bySize.has(key)) bySize.set(key, []);
      bySize.get(key)!.push(v);
    }

    const sizeGroups: SizeGroup[] = Array.from(bySize.entries())
      .map(([size, vs]) => {
        const target = vs.reduce((acc, v) => acc + v.effectiveTarget, 0);
        return {
          size,
          physical: vs.reduce((acc, v) => acc + v.bsaleOfficeAvailable, 0),
          retained: vs.reduce((acc, v) => acc + v.reservedPending, 0),
          published: vs.reduce((acc, v) => acc + v.shopifyPublished, 0),
          target,
          chip: chipForTarget(target),
          variants: [...vs].sort((a, b) => sizeSortIndex(a.size) - sizeSortIndex(b.size)),
        };
      })
      .sort((a, b) => sizeSortIndex(a.size) - sizeSortIndex(b.size));

    // Variants: individual listings first, then packs, each by size.
    const sortedVariants = [...variants].sort((a, b) => {
      const aIsPack = a.listingType === 'CREA_TU_PACK' ? 1 : 0;
      const bIsPack = b.listingType === 'CREA_TU_PACK' ? 1 : 0;
      if (aIsPack !== bIsPack) return aIsPack - bIsPack;
      return sizeSortIndex(a.size) - sizeSortIndex(b.size);
    });

    const semLabel = semLabelFor(sizeGroups);
    let stockStatus: StockStatus = 'IN_STOCK';
    if (sizeGroups.length === 0 || sizeGroups.every((sg) => sg.chip === 'out')) {
      stockStatus = 'OUT_OF_STOCK';
    } else if (sizeGroups.some((sg) => sg.chip !== 'ok')) {
      stockStatus = 'LOW_STOCK';
    }

    return {
      productName,
      imageUrl: variants.find((v) => !!v.imageUrl)?.imageUrl || null,
      variants: sortedVariants,
      sizeGroups,
      totalBsaleAvailable: totalBsale,
      totalReservedPending: totalReserved,
      totalShopifyPublished: totalPublished,
      totalEffectiveTarget: totalTarget,
      hasSharedGroup: variants.some((v) => v.isSharedGroup),
      stockStatus,
      semLabel,
    };
  });
}
