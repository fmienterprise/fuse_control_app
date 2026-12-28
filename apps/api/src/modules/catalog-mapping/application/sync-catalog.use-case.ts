import { Inject, Injectable } from '@nestjs/common';
import { MatchStatus } from '@fuse/shared-types';
import { ExistingMappingInput, SkuEquivalenceResolver } from '../domain/sku-equivalence-resolver';
import {
  BSALE_CATALOG_DISCOVERY_PORT,
  BsaleCatalogDiscoveryPort,
  SHOPIFY_CATALOG_DISCOVERY_PORT,
  ShopifyCatalogDiscoveryPort,
} from './ports/catalog-discovery.port';
import {
  VARIANT_MAPPING_REPOSITORY_PORT,
  VariantMappingRecord,
  VariantMappingRepositoryPort,
} from './ports/variant-mapping.port';

export interface OrphanVariantMapping {
  id?: string;
  shopifyVariantId: string;
  shopifyProductId: string | null;
  bsaleProductId: number;
  bsaleVariantId: number;
  bsaleSku: string;
  shopifySku: string | null;
  productName: string;
  size: string;
  matchStatus: MatchStatus;
}

export interface SyncCatalogResponse {
  syncedCount: number;
  confirmedCount: number;
  autoSkuCount: number;
  matchedCount: number;
  autoMatchedCount: number;
  reviewRequiredCount: number;
  needsReviewCount: number;
  orphans: OrphanVariantMapping[];
  message: string;
}

/**
 * Sincroniza `variant_mappings` con el catálogo REAL de Shopify y BSale
 * (POST /catalog-mappings/sync-catalog): el `SkuEquivalenceResolver` de
 * dominio decide MATCH_CONFIRMADO / AUTO_SKU / REVIEW_REQUIRED y las filas cuyo
 * `shopifyVariantId` ya no existe en Shopify se reportan como orphans para
 * decisión humana (nunca se borran automáticamente).
 */
@Injectable()
export class SyncCatalogUseCase {
  private readonly resolver = new SkuEquivalenceResolver();

  constructor(
    @Inject(VARIANT_MAPPING_REPOSITORY_PORT)
    private readonly repository: VariantMappingRepositoryPort,
    @Inject(SHOPIFY_CATALOG_DISCOVERY_PORT)
    private readonly shopifyDiscovery: ShopifyCatalogDiscoveryPort,
    @Inject(BSALE_CATALOG_DISCOVERY_PORT)
    private readonly bsaleDiscovery: BsaleCatalogDiscoveryPort,
  ) {}

  async execute(): Promise<SyncCatalogResponse> {
    const [existing, shopifyVariants, bsaleVariants] = await Promise.all([
      this.repository.findAll(),
      this.shopifyDiscovery.fetchCatalogVariants(),
      this.bsaleDiscovery.fetchActiveVariants(true),
    ]);

    const realShopifyIds = new Set(shopifyVariants.map((sv) => sv.shopifyVariantId));

    // Las filas cuyo shopifyVariantId no existe en el catálogo real de Shopify
    // NO se borran automáticamente: se reportan como orphans para decisión humana.
    const orphans: OrphanVariantMapping[] = existing
      .filter((e) => !realShopifyIds.has(e.shopifyVariantId))
      .map((e) => ({
        id: e.id,
        shopifyVariantId: e.shopifyVariantId,
        shopifyProductId: e.shopifyProductId ?? null,
        bsaleProductId: e.bsaleProductId,
        bsaleVariantId: e.bsaleVariantId,
        bsaleSku: e.bsaleSku,
        shopifySku: e.shopifySku ?? null,
        productName: e.productName,
        size: e.size,
        matchStatus: e.matchStatus,
      }));

    const existingByShopifyId = new Map<string, VariantMappingRecord>();
    const existingInputs: ExistingMappingInput[] = [];
    for (const e of existing) {
      existingByShopifyId.set(e.shopifyVariantId, e);
      existingInputs.push({
        id: e.id,
        shopifyVariantId: e.shopifyVariantId,
        shopifyProductId: e.shopifyProductId ?? null,
        shopifySku: e.shopifySku ?? null,
        bsaleVariantId: e.bsaleVariantId,
        bsaleProductId: e.bsaleProductId,
        bsaleSku: e.bsaleSku,
        productName: e.productName,
        size: e.size,
        imageUrl: e.imageUrl ?? null,
        matchStatus: e.matchStatus,
        verifiedAt: e.verifiedAt ?? null,
      });
    }

    const result = this.resolver.resolve({
      existingMappings: existingInputs,
      shopifyVariants,
      bsaleVariants,
    });

    let confirmedCount = 0;
    let autoSkuCount = 0;

    for (const r of result.resolved) {
      const exist = existingByShopifyId.get(r.shopifyVariantId);
      const isConfirmed = r.matchStatus === MatchStatus.MATCH_CONFIRMADO;
      const verifiedAt = isConfirmed ? (exist?.verifiedAt ?? r.verifiedAt ?? null) : null;

      if (isConfirmed) {
        confirmedCount++;
      } else {
        autoSkuCount++;
      }

      await this.repository.upsertByShopifyVariantId({
        shopifyVariantId: r.shopifyVariantId,
        update: {
          shopifyProductId: r.shopifyProductId ?? exist?.shopifyProductId ?? null,
          shopifyInventoryItemId:
            r.shopifyInventoryItemId ?? exist?.shopifyInventoryItemId ?? null,
          shopifySku: r.shopifySku ?? null,
          bsaleProductId: r.bsaleProductId,
          bsaleVariantId: r.bsaleVariantId,
          bsaleSku: r.bsaleSku,
          productName: r.productName || exist?.productName || 'Prenda sin nombre',
          size: r.size || exist?.size || '',
          ...(r.imageUrl !== undefined ? { imageUrl: r.imageUrl } : {}),
          matchStatus: r.matchStatus,
          verifiedAt,
        },
        create: {
          shopifyProductId: r.shopifyProductId ?? null,
          shopifyInventoryItemId: r.shopifyInventoryItemId ?? null,
          shopifySku: r.shopifySku ?? null,
          bsaleProductId: r.bsaleProductId,
          bsaleVariantId: r.bsaleVariantId,
          bsaleSku: r.bsaleSku,
          productName: r.productName || 'Prenda sin nombre',
          size: r.size || '',
          imageUrl: r.imageUrl ?? null,
          matchStatus: r.matchStatus,
          verifiedAt,
        },
      });
    }

    for (const u of result.needsReview) {
      const exist = existingByShopifyId.get(u.shopifyVariantId);
      const bsaleProductId = u.bsaleProductId ?? exist?.bsaleProductId ?? 0;
      const bsaleVariantId = u.bsaleVariantId ?? exist?.bsaleVariantId ?? 0;
      const bsaleSku = u.bsaleSku ?? exist?.bsaleSku ?? '';
      const productName =
        u.productName || exist?.productName || u.productTitle || 'Prenda sin nombre';
      const size = u.size || exist?.size || u.title || '';
      const imageUrl = u.imageUrl ?? exist?.imageUrl ?? null;

      await this.repository.upsertByShopifyVariantId({
        shopifyVariantId: u.shopifyVariantId,
        update: {
          shopifyProductId: u.shopifyProductId ?? exist?.shopifyProductId ?? null,
          shopifyInventoryItemId:
            u.shopifyInventoryItemId ?? exist?.shopifyInventoryItemId ?? null,
          shopifySku: u.shopifySku ?? null,
          bsaleProductId,
          bsaleVariantId,
          bsaleSku,
          productName,
          size,
          imageUrl,
          matchStatus: MatchStatus.REVIEW_REQUIRED,
        },
        create: {
          shopifyInventoryItemId: u.shopifyInventoryItemId ?? exist?.shopifyInventoryItemId ?? null,
          shopifyProductId: u.shopifyProductId ?? exist?.shopifyProductId ?? null,
          shopifySku: u.shopifySku ?? null,
          bsaleProductId,
          bsaleVariantId,
          bsaleSku,
          productName,
          size,
          imageUrl,
          matchStatus: MatchStatus.REVIEW_REQUIRED,
          verifiedAt: null,
        },
      });
    }

    const reviewRequiredCount = result.needsReview.length;

    return {
      syncedCount: result.resolved.length + reviewRequiredCount,
      confirmedCount,
      autoSkuCount,
      matchedCount: confirmedCount + autoSkuCount,
      autoMatchedCount: autoSkuCount,
      reviewRequiredCount,
      needsReviewCount: reviewRequiredCount,
      orphans,
      message: `Sincronización con catálogo real completada: ${confirmedCount} homologadas, ${autoSkuCount} emparejadas por SKU y ${reviewRequiredCount} por confirmar.`,
    };
  }
}
