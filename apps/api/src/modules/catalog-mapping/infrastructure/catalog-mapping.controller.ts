import { Controller, Get, Post, UseGuards, Query, Res, Optional } from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import {
  BsaleVariantInput,
  ExistingMappingInput,
  SkuEquivalenceResolver,
  normalizeSku,
} from '../domain/sku-equivalence-resolver';
import { BsaleCatalogDiscoveryService } from './bsale-catalog-discovery.service';
import { ShopifyCatalogDiscoveryService } from './shopify-catalog-discovery.service';
import { MatchStatus } from '@fuse/shared-types';
import { CREA_TU_PACK_PRODUCT_IDS } from '../../../shared/constants/packs';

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

function escapeCsvCell(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function isHomologated100(item: {
  matchStatus?: string | null;
  shopifySku?: string | null;
  bsaleSku?: string | null;
}): boolean {
  const normShopify = normalizeSku(item.shopifySku);
  const normBsale = normalizeSku(item.bsaleSku);
  if (!normShopify || !normBsale || normShopify !== normBsale) {
    return false;
  }
  return (
    item.matchStatus === MatchStatus.MATCH_CONFIRMADO ||
    item.matchStatus === MatchStatus.AUTO_SKU
  );
}

function formatReportStatus(item: {
  matchStatus?: string | null;
  shopifySku?: string | null;
  bsaleSku?: string | null;
}): string {
  if (!normalizeSku(item.shopifySku)) {
    return 'Sin código en la web';
  }
  if (isHomologated100(item)) {
    return item.matchStatus === MatchStatus.MATCH_CONFIRMADO
      ? 'Homologada'
      : 'Emparejada por SKU';
  }
  return 'Por confirmar';
}

@Controller('catalog-mappings')
@UseGuards(JwtAuthGuard)
export class CatalogMappingController {
  private readonly resolver = new SkuEquivalenceResolver();
  private readonly bsaleDiscovery: BsaleCatalogDiscoveryService;
  private readonly shopifyDiscovery: ShopifyCatalogDiscoveryService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    bsaleDiscovery?: BsaleCatalogDiscoveryService,
    @Optional()
    shopifyDiscovery?: ShopifyCatalogDiscoveryService,
  ) {
    this.bsaleDiscovery = bsaleDiscovery ?? new BsaleCatalogDiscoveryService(prisma);
    this.shopifyDiscovery = shopifyDiscovery ?? new ShopifyCatalogDiscoveryService();
  }

  @Get()
  async getMappings(@Query('status') status?: string, @Query('search') search?: string) {
    const where: any = {};
    if (status && status !== 'ALL') {
      if (status === 'MISSING_SKU') {
        where.shopifySku = null;
      } else {
        where.matchStatus = status;
      }
    }
    if (search) {
      where.OR = [
        { productName: { contains: search, mode: 'insensitive' } },
        { bsaleSku: { contains: search, mode: 'insensitive' } },
        { shopifySku: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [rawItems, total, confirmed, autoSku, reviewReq, missingSku] = await Promise.all([
      this.prisma.variantMapping.findMany({
        where,
        include: { sharedGroup: true },
        orderBy: { productName: 'asc' },
      }),
      this.prisma.variantMapping.count(),
      this.prisma.variantMapping.count({ where: { matchStatus: MatchStatus.MATCH_CONFIRMADO } }),
      this.prisma.variantMapping.count({ where: { matchStatus: MatchStatus.AUTO_SKU } }),
      this.prisma.variantMapping.count({ where: { matchStatus: MatchStatus.REVIEW_REQUIRED } }),
      this.prisma.variantMapping.count({ where: { shopifySku: null } }),
    ]);

    const items = (rawItems || []).map((item) => {
      const isPack = CREA_TU_PACK_PRODUCT_IDS.has(item.shopifyProductId || '');
      return {
        ...item,
        shopifyProductId: item.shopifyProductId ?? null,
        bsaleProductId: item.bsaleProductId,
        bsaleVariantId: item.bsaleVariantId,
        shopifyVariantId: item.shopifyVariantId,
        verifiedAt: item.verifiedAt ?? null,
        productName: item.productName,
        size: item.size,
        shopifySku: item.shopifySku ?? null,
        bsaleSku: item.bsaleSku,
        matchStatus: item.matchStatus,
        imageUrl: item.imageUrl ?? null,
        listingType: isPack ? 'CREA_TU_PACK' : 'INDIVIDUAL',
        listingLabel: isPack ? 'Crea Tu Pack' : 'Venta Individual',
      };
    });

    return {
      metrics: {
        total,
        confirmed,
        autoSku,
        reviewReq,
        missingSku,
      },
      items,
    };
  }

  @Get('report')
  async getReport(@Res({ passthrough: true }) res?: Response): Promise<string> {
    const rows = await this.prisma.variantMapping.findMany({
      orderBy: { productName: 'asc' },
    });

    let homologatedCount = 0;
    let discrepancyCount = 0;
    for (const row of rows) {
      if (isHomologated100(row)) {
        homologatedCount++;
      } else {
        discrepancyCount++;
      }
    }

    const lines: string[] = [
      'Resumen,Conteo',
      `Variantes homologadas al 100 %,${homologatedCount}`,
      `Variantes con código faltante o con discrepancia,${discrepancyCount}`,
      '',
      'Producto,Talla,Código BSale,Código web,Estado,Variante web (id)',
    ];

    for (const row of rows) {
      lines.push(
        [
          escapeCsvCell(row.productName),
          escapeCsvCell(row.size),
          escapeCsvCell(row.bsaleSku),
          escapeCsvCell(row.shopifySku ?? ''),
          escapeCsvCell(formatReportStatus(row)),
          escapeCsvCell(row.shopifyVariantId),
        ].join(','),
      );
    }

    const csvWithBom = `\uFEFF${lines.join('\n')}\n`;
    const today = new Date().toISOString().slice(0, 10);
    const filename = `homologacion-sku-${today}.csv`;

    if (res && typeof res.setHeader === 'function') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    }

    return csvWithBom;
  }

  @Post('sync-catalog')
  async syncCatalog() {
    const [existing, shopifyVariants, bsaleVariants] = await Promise.all([
      this.prisma.variantMapping.findMany(),
      this.shopifyDiscovery.fetchCatalogVariants(),
      this.loadBsaleVariants(),
    ]);

    const realShopifyIds = new Set(shopifyVariants.map((sv) => sv.shopifyVariantId));

    // Las filas cuyo shopifyVariantId no existe en el catálogo real de Shopify
    // NO se borran automáticamente: se reportan como orphans para decisión humana.
    const orphans: OrphanVariantMapping[] = existing
      .filter((e: any) => !realShopifyIds.has(e.shopifyVariantId))
      .map((e: any) => ({
        id: e.id,
        shopifyVariantId: e.shopifyVariantId,
        shopifyProductId: e.shopifyProductId ?? null,
        bsaleProductId: e.bsaleProductId,
        bsaleVariantId: e.bsaleVariantId,
        bsaleSku: e.bsaleSku,
        shopifySku: e.shopifySku ?? null,
        productName: e.productName,
        size: e.size,
        matchStatus: e.matchStatus as MatchStatus,
      }));

    const existingByShopifyId = new Map<string, any>();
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
        matchStatus: e.matchStatus as MatchStatus,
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

      await this.prisma.variantMapping.upsert({
        where: { shopifyVariantId: r.shopifyVariantId },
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
          shopifyVariantId: r.shopifyVariantId,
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

      await this.prisma.variantMapping.upsert({
        where: { shopifyVariantId: u.shopifyVariantId },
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
          shopifyVariantId: u.shopifyVariantId,
          shopifyInventoryItemId: u.shopifyInventoryItemId ?? null,
          shopifyProductId: u.shopifyProductId ?? null,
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

  private async loadBsaleVariants(): Promise<BsaleVariantInput[]> {
    if (typeof this.bsaleDiscovery.fetchActiveVariants === 'function') {
      return this.bsaleDiscovery.fetchActiveVariants(true);
    }
    const catalog = await this.bsaleDiscovery.fetchInstanceCatalog(true);
    if (Array.isArray(catalog.variants)) {
      return catalog.variants;
    }
    const variants: BsaleVariantInput[] = [];
    for (const [skuKey, info] of catalog.activeVariantsBySku.entries()) {
      const product = catalog.products.get(info.productId);
      const prodVariants = catalog.activeVariantsByProduct?.get(info.productId) ?? [];
      const matched = prodVariants.find((v) => v.variantId === info.variantId);
      variants.push({
        bsaleVariantId: info.variantId,
        bsaleProductId: info.productId,
        productName: product?.name ?? '',
        code: info.code ?? skuKey,
        description: info.description ?? matched?.description ?? '',
      });
    }
    return variants;
  }
}
