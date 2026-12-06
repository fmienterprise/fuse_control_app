import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Optional,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { CurrentUser } from '../../auth/infrastructure/decorators/current-user.decorator';
import { StockCronScheduler } from './stock-cron.scheduler';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import { EffectiveStockPolicy } from '../domain/effective-stock-policy';
import {
  ERP_PORT,
  IErpPort,
  ErpVariantPriceItem,
  ErpStockHistoryItem,
  ErpStockMovementType,
} from '../../../shared/ports/erp.port';
import {
  SHOPIFY_PORT,
  IShopifyPort,
  ShopifyVariantPriceItem,
} from '../../../shared/ports/shopify.port';
import { normalizeSku } from '../../../shared/utils/sku';

export const HONEST_WRITES_DISABLED_MESSAGE =
  'Ajuste registrado en FUSE; la escritura en la tienda está deshabilitada';

export interface CreateInventoryAdjustmentInput {
  sku?: string;
  variantId?: string;
  sizeLabel?: string;
  newQuantity?: number;
  reason?: string;
}

export interface InventoryAdjustmentResponse {
  ok: boolean;
  persisted: boolean;
  appliedToShop: boolean;
  sku: string | null;
  variantId: string;
  bsaleVariantId: number | null;
  sizeLabel: string | null;
  previousQuantity: number;
  newQuantity: number;
  shopQuantity: number;
  reason: string;
  adjustmentReason: string;
  by: string;
  when: string;
  message: string;
}

export interface PublishInventoryVariantInput {
  sku?: string;
  variantId?: string;
  sizeLabel?: string;
  action?: 'publish' | 'unpublish' | string;
}

export interface InventoryPublishResponse {
  ok: boolean;
  persisted: boolean;
  appliedToShop: boolean;
  action: 'publish' | 'unpublish';
  sku: string | null;
  variantId: string;
  bsaleVariantId: number | null;
  sizeLabel: string | null;
  previousQuantity: number;
  targetQuantity: number;
  by: string;
  when: string;
  reason: string;
  message: string;
}

export interface InventoryBsalePriceStatus {
  price: number | null;
  netPrice: number | null;
  ok: boolean;
  available: boolean;
  reason?: string;
}

export interface InventoryShopifyPriceStatus {
  price: number | null;
  compareAtPrice: number | null;
  ok: boolean;
  available: boolean;
  reason?: string;
}

export interface InventoryPriceParity {
  aligned: boolean;
  difference: number | null;
}

export interface InventoryVariantPriceComparisonItem {
  sku: string;
  variantId: string;
  shopifyVariantId: string;
  shopifyProductId: string | null;
  bsaleVariantId: number;
  productName: string;
  sizeLabel: string;
  bsale: InventoryBsalePriceStatus;
  shopify: InventoryShopifyPriceStatus;
  parity: InventoryPriceParity | null;
}

export interface InventoryPriceSourceHealth {
  ok: boolean;
  available: boolean;
  reason?: string;
}

export interface InventoryPricesResponse {
  ok: boolean;
  available: boolean;
  reason?: string;
  sources: {
    bsale: InventoryPriceSourceHealth;
    shopify: InventoryPriceSourceHealth;
  };
  total: number;
  items: InventoryVariantPriceComparisonItem[];
}

export interface InventoryStockHistoryItem {
  date: string;
  type: ErpStockMovementType;
  quantityDelta: number;
  balance: number | null;
  source: 'BSale';
  detail: string | null;
}

export interface InventoryStockHistoryResponse {
  ok: boolean;
  available: boolean;
  reason?: string;
  sku: string | null;
  variantId: string | null;
  bsaleVariantId: number | null;
  total: number;
  items: InventoryStockHistoryItem[];
}

const PG_INT4_MAX = 2_147_483_647;

function parseBsaleInt4Id(rawId: string): number | null {
  if (!rawId || !/^\d+$/.test(rawId)) return null;
  const n = Number(rawId);
  if (!Number.isSafeInteger(n) || n <= 0 || n > PG_INT4_MAX) return null;
  return n;
}

function cleanShopifyVariantId(rawId: string | null | undefined): string {
  const trimmed = String(rawId ?? '').trim();
  const prefix = 'gid://shopify/ProductVariant/';
  return trimmed.startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed;
}

export function calculatePriceParity(
  bsale: InventoryBsalePriceStatus,
  shopify: InventoryShopifyPriceStatus,
): InventoryPriceParity | null {
  const bsaleComparable = bsale.price ?? bsale.netPrice;
  if (!bsale.ok || !shopify.ok || bsaleComparable === null || shopify.price === null) {
    return null;
  }
  if (!Number.isFinite(bsaleComparable) || !Number.isFinite(shopify.price)) {
    return null;
  }
  const bsaleCents = Math.round(bsaleComparable * 100);
  const shopifyCents = Math.round(shopify.price * 100);
  const diffCents = shopifyCents - bsaleCents;
  const aligned = diffCents === 0;
  const difference = aligned ? 0 : Number((diffCents / 100).toFixed(2));
  return {
    aligned,
    difference,
  };
}

import { CREA_TU_PACK_PRODUCT_IDS } from '../../../shared/constants/packs';

@Controller('inventory')
@UseGuards(JwtAuthGuard)
export class InventoryController {
  private readonly effectiveStockPolicy = new EffectiveStockPolicy();
  private adjustmentColumnsEnsured = false;

  constructor(
    private readonly scheduler: StockCronScheduler,
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(ERP_PORT)
    private readonly erpPort?: IErpPort,
    @Optional()
    @Inject(SHOPIFY_PORT)
    private readonly shopifyPort?: IShopifyPort,
    @Optional()
    private readonly auditLogWriter?: AuditLogWriter,
  ) {}

  @Get('snapshots')
  async getSnapshots(@Query('search') search?: string) {
    const mappings = await this.prisma.variantMapping.findMany({
      where: search
        ? {
            OR: [
              { productName: { contains: search, mode: 'insensitive' } },
              { bsaleSku: { contains: search, mode: 'insensitive' } },
              { shopifySku: { contains: search, mode: 'insensitive' } },
            ],
          }
        : undefined,
      include: {
        snapshot: true,
        sharedGroup: true,
      },
      orderBy: { productName: 'asc' },
    });

    return {
      total: mappings.length,
      items: mappings.map((m) => {
        const isPack = CREA_TU_PACK_PRODUCT_IDS.has(m.shopifyProductId || '');
        return {
          shopifyVariantId: m.shopifyVariantId,
          shopifyProductId: m.shopifyProductId,
          productName: m.productName,
          size: m.size,
          imageUrl: m.imageUrl,
          bsaleSku: m.bsaleSku,
          shopifySku: m.shopifySku,
          bsaleVariantId: m.bsaleVariantId,
          isSharedGroup: !!m.sharedGroup,
          sharedGroupId: m.sharedGroupId,
          listingType: isPack ? 'CREA_TU_PACK' : 'INDIVIDUAL',
          listingLabel: isPack ? 'Crea Tu Pack' : 'Venta Individual',
          bsaleOfficeAvailable: m.snapshot?.bsaleOfficeAvailable ?? 0,
          reservedPending: m.snapshot?.reservedUnfulfilledQty ?? 0,
          effectiveTarget: m.snapshot?.effectiveTargetQty ?? 0,
          shopifyPublished: m.snapshot?.shopifyPublishedQty ?? 0,
          lastSyncedAt: m.snapshot?.lastSyncedAt ?? null,
        };
      }),
    };
  }

  @Get('prices')
  async getPrices(@Query('search') search?: string): Promise<InventoryPricesResponse> {
    const trimmedSearch = search?.trim();
    const mappings = await this.prisma.variantMapping.findMany({
      where: trimmedSearch
        ? {
            OR: [
              { productName: { contains: trimmedSearch, mode: 'insensitive' } },
              { bsaleSku: { contains: trimmedSearch, mode: 'insensitive' } },
              { shopifySku: { contains: trimmedSearch, mode: 'insensitive' } },
            ],
          }
        : undefined,
      orderBy: { productName: 'asc' },
    });

    const shopifyVariantIds = mappings
      .map((m) => cleanShopifyVariantId(m.shopifyVariantId))
      .filter(Boolean);

    let bsaleSourceOk = false;
    let bsaleReason: string | undefined;
    const bsaleByVariantId = new Map<number, ErpVariantPriceItem>();
    const bsaleBySku = new Map<string, ErpVariantPriceItem>();

    let shopifySourceOk = false;
    let shopifyReason: string | undefined;
    const shopifyByVariantId = new Map<string, ShopifyVariantPriceItem>();
    const shopifyBySku = new Map<string, ShopifyVariantPriceItem>();

    const [bsaleSettled, shopifySettled] = await Promise.allSettled([
      this.erpPort
        ? this.erpPort.fetchVariantPrices()
        : Promise.reject(new Error('BSALE_PORT_UNAVAILABLE: puerto ERP no configurado')),
      this.shopifyPort
        ? this.shopifyPort.fetchVariantPrices(shopifyVariantIds)
        : Promise.reject(new Error('SHOPIFY_PORT_UNAVAILABLE: puerto Shopify no configurado')),
    ]);

    if (bsaleSettled.status === 'fulfilled') {
      bsaleSourceOk = true;
      for (const item of bsaleSettled.value) {
        bsaleByVariantId.set(Number(item.variantId), item);
        const skuKey = normalizeSku(item.sku);
        if (skuKey && !bsaleBySku.has(skuKey)) {
          bsaleBySku.set(skuKey, item);
        }
      }
    } else {
      bsaleSourceOk = false;
      bsaleReason =
        bsaleSettled.reason instanceof Error
          ? bsaleSettled.reason.message
          : String(bsaleSettled.reason);
    }

    if (shopifySettled.status === 'fulfilled') {
      shopifySourceOk = true;
      for (const item of shopifySettled.value) {
        const cleanId = cleanShopifyVariantId(item.variantId);
        if (cleanId) {
          shopifyByVariantId.set(cleanId, item);
        }
        shopifyByVariantId.set(item.variantId, item);
        const skuKey = normalizeSku(item.sku);
        if (skuKey && !shopifyBySku.has(skuKey)) {
          shopifyBySku.set(skuKey, item);
        }
      }
    } else {
      shopifySourceOk = false;
      shopifyReason =
        shopifySettled.reason instanceof Error
          ? shopifySettled.reason.message
          : String(shopifySettled.reason);
    }

    const items: InventoryVariantPriceComparisonItem[] = mappings.map((m) => {
      const sku = m.bsaleSku || m.shopifySku || '';
      const cleanVarId = cleanShopifyVariantId(m.shopifyVariantId);

      let bsaleStatus: InventoryBsalePriceStatus;
      if (!bsaleSourceOk) {
        bsaleStatus = {
          price: null,
          netPrice: null,
          ok: false,
          available: false,
          reason: bsaleReason ?? 'BSALE_UNAVAILABLE',
        };
      } else {
        const bsaleHit =
          bsaleBySku.get(normalizeSku(m.bsaleSku)) ??
          (m.shopifySku ? bsaleBySku.get(normalizeSku(m.shopifySku)) : undefined) ??
          bsaleByVariantId.get(Number(m.bsaleVariantId));

        if (bsaleHit && (bsaleHit.price !== null || bsaleHit.netPrice !== null)) {
          bsaleStatus = {
            price: bsaleHit.price,
            netPrice: bsaleHit.netPrice,
            ok: true,
            available: true,
          };
        } else {
          bsaleStatus = {
            price: null,
            netPrice: null,
            ok: false,
            available: false,
            reason: bsaleHit ? 'BSALE_PRICE_MISSING' : 'BSALE_VARIANT_NOT_FOUND',
          };
        }
      }

      let shopifyStatus: InventoryShopifyPriceStatus;
      if (!shopifySourceOk) {
        shopifyStatus = {
          price: null,
          compareAtPrice: null,
          ok: false,
          available: false,
          reason: shopifyReason ?? 'SHOPIFY_UNAVAILABLE',
        };
      } else {
        const shopifyHit =
          shopifyByVariantId.get(cleanVarId) ??
          shopifyByVariantId.get(m.shopifyVariantId) ??
          (sku ? shopifyBySku.get(normalizeSku(sku)) : undefined);

        if (shopifyHit && shopifyHit.price !== null) {
          shopifyStatus = {
            price: shopifyHit.price,
            compareAtPrice: shopifyHit.compareAtPrice,
            ok: true,
            available: true,
          };
        } else {
          shopifyStatus = {
            price: null,
            compareAtPrice: shopifyHit?.compareAtPrice ?? null,
            ok: false,
            available: false,
            reason: shopifyHit ? 'SHOPIFY_PRICE_MISSING' : 'SHOPIFY_VARIANT_NOT_FOUND',
          };
        }
      }

      const parity = calculatePriceParity(bsaleStatus, shopifyStatus);

      return {
        sku,
        variantId: m.shopifyVariantId,
        shopifyVariantId: m.shopifyVariantId,
        shopifyProductId: m.shopifyProductId ?? null,
        bsaleVariantId: m.bsaleVariantId,
        productName: m.productName,
        sizeLabel: m.size,
        bsale: bsaleStatus,
        shopify: shopifyStatus,
        parity,
      };
    });

    const allSourcesOk = bsaleSourceOk && shopifySourceOk;
    const reasons = [
      !bsaleSourceOk ? `bsale: ${bsaleReason ?? 'BSALE_UNAVAILABLE'}` : null,
      !shopifySourceOk ? `shopify: ${shopifyReason ?? 'SHOPIFY_UNAVAILABLE'}` : null,
    ].filter((r): r is string => Boolean(r));

    return {
      ok: allSourcesOk,
      available: allSourcesOk,
      ...(reasons.length > 0 ? { reason: reasons.join('; ') } : {}),
      sources: {
        bsale: {
          ok: bsaleSourceOk,
          available: bsaleSourceOk,
          ...(bsaleReason ? { reason: bsaleReason } : {}),
        },
        shopify: {
          ok: shopifySourceOk,
          available: shopifySourceOk,
          ...(shopifyReason ? { reason: shopifyReason } : {}),
        },
      },
      total: items.length,
      items,
    };
  }

  @Get('history')
  async getHistory(
    @Query('sku') sku?: string,
    @Query('variantId') variantId?: string,
  ): Promise<InventoryStockHistoryResponse> {
    const trimmedSku = sku?.trim() || '';
    const trimmedVariantId = variantId?.trim() || '';

    if (!trimmedSku && !trimmedVariantId) {
      return {
        ok: false,
        available: false,
        reason:
          'MISSING_IDENTIFIER: debe indicar sku o variantId para consultar el historial de stock en BSale',
        sku: null,
        variantId: null,
        bsaleVariantId: null,
        total: 0,
        items: [],
      };
    }

    const numericVariantId = parseBsaleInt4Id(trimmedVariantId);

    const mappings = await this.prisma.variantMapping.findMany({
      where: {
        OR: [
          ...(trimmedSku
            ? [
                { bsaleSku: { equals: trimmedSku, mode: 'insensitive' as const } },
                { shopifySku: { equals: trimmedSku, mode: 'insensitive' as const } },
              ]
            : []),
          ...(trimmedVariantId
            ? [
                { shopifyVariantId: trimmedVariantId },
                { shopifyVariantId: cleanShopifyVariantId(trimmedVariantId) },
              ]
            : []),
          ...(numericVariantId !== null ? [{ bsaleVariantId: numericVariantId }] : []),
        ],
      },
      orderBy: { productName: 'asc' },
    });

    const targetSkuNorm = normalizeSku(trimmedSku);
    const cleanTargetVarId = cleanShopifyVariantId(trimmedVariantId);
    const matchedMapping = mappings.find((m) => {
      if (targetSkuNorm) {
        if (
          normalizeSku(m.bsaleSku) === targetSkuNorm ||
          normalizeSku(m.shopifySku) === targetSkuNorm
        ) {
          return true;
        }
      }
      if (trimmedVariantId) {
        if (
          cleanShopifyVariantId(m.shopifyVariantId) === cleanTargetVarId ||
          m.shopifyVariantId === trimmedVariantId ||
          (numericVariantId !== null && Number(m.bsaleVariantId) === numericVariantId)
        ) {
          return true;
        }
      }
      return false;
    });

    const resolvedSku =
      matchedMapping?.bsaleSku || matchedMapping?.shopifySku || (trimmedSku ? trimmedSku : null);
    const resolvedVariantId =
      matchedMapping?.shopifyVariantId || (trimmedVariantId ? trimmedVariantId : null);
    const resolvedBsaleVariantId =
      matchedMapping?.bsaleVariantId !== undefined && matchedMapping?.bsaleVariantId !== null
        ? Number(matchedMapping.bsaleVariantId)
        : numericVariantId !== null && Number.isFinite(numericVariantId) && numericVariantId > 0
          ? numericVariantId
          : null;

    if (!this.erpPort || typeof this.erpPort.fetchStockHistory !== 'function') {
      return {
        ok: false,
        available: false,
        reason: 'BSALE_PORT_UNAVAILABLE: puerto ERP no configurado para historial de stock',
        sku: resolvedSku,
        variantId: resolvedVariantId,
        bsaleVariantId: resolvedBsaleVariantId,
        total: 0,
        items: [],
      };
    }

    if (resolvedBsaleVariantId === null && !resolvedSku) {
      return {
        ok: false,
        available: false,
        reason: 'BSALE_VARIANT_NOT_FOUND: no existe variante homologada en BSale para la consulta',
        sku: resolvedSku,
        variantId: resolvedVariantId,
        bsaleVariantId: null,
        total: 0,
        items: [],
      };
    }

    let rawHistory: ErpStockHistoryItem[];
    try {
      rawHistory = await this.erpPort.fetchStockHistory({
        ...(resolvedBsaleVariantId !== null ? { bsaleVariantId: resolvedBsaleVariantId } : {}),
        ...(resolvedSku ? { sku: resolvedSku } : {}),
      });
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        available: false,
        reason,
        sku: resolvedSku,
        variantId: resolvedVariantId,
        bsaleVariantId: resolvedBsaleVariantId,
        total: 0,
        items: [],
      };
    }

    const items: InventoryStockHistoryItem[] = (Array.isArray(rawHistory) ? rawHistory : [])
      .map((item) => ({
        date: item.date,
        type: item.type,
        quantityDelta: Number(item.quantityDelta),
        balance:
          typeof item.balance === 'number' && Number.isFinite(item.balance) ? item.balance : null,
        source: 'BSale' as const,
        detail:
          typeof item.detail === 'string' && item.detail.trim() !== '' ? item.detail.trim() : null,
      }))
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    if (items.length === 0) {
      return {
        ok: false,
        available: false,
        reason:
          'BSALE_SIN_MOVIMIENTOS: BSale no registra movimientos de stock (recepciones ni consumos) para esta variante',
        sku: resolvedSku,
        variantId: resolvedVariantId,
        bsaleVariantId: resolvedBsaleVariantId,
        total: 0,
        items: [],
      };
    }

    return {
      ok: true,
      available: true,
      sku: resolvedSku,
      variantId: resolvedVariantId,
      bsaleVariantId: resolvedBsaleVariantId,
      total: items.length,
      items,
    };
  }

  @Post('adjustments')
  @HttpCode(HttpStatus.OK)
  async createAdjustment(
    @Body() body: CreateInventoryAdjustmentInput,
    @CurrentUser() user?: AuthUser,
  ): Promise<InventoryAdjustmentResponse> {
    const trimmedReason = String(body?.reason ?? '').trim();
    if (!trimmedReason) {
      throw new BadRequestException(
        'MISSING_REASON: el motivo del ajuste (reason) es obligatorio para registrar un ajuste de existencias.',
      );
    }

    const rawQty = body?.newQuantity;
    if (
      rawQty === undefined ||
      rawQty === null ||
      (typeof rawQty === 'string' && String(rawQty).trim() === '')
    ) {
      throw new BadRequestException(
        'INVALID_QUANTITY: newQuantity es obligatorio y debe ser un entero mayor o igual a 0.',
      );
    }
    const parsedQty = Number(rawQty);
    if (!Number.isFinite(parsedQty) || parsedQty < 0 || !Number.isInteger(parsedQty)) {
      throw new BadRequestException(
        'INVALID_QUANTITY: newQuantity debe ser un número entero mayor o igual a 0.',
      );
    }

    const trimmedSku = String(body?.sku ?? '').trim();
    const trimmedVariantId = String(body?.variantId ?? '').trim();
    const trimmedSizeLabel = String(body?.sizeLabel ?? '').trim();

    if (!trimmedSku && !trimmedVariantId) {
      throw new BadRequestException(
        'MISSING_IDENTIFIER: debe indicar sku o variantId para registrar el ajuste.',
      );
    }

    const matched = await this.resolveTargetVariant({
      sku: trimmedSku,
      variantId: trimmedVariantId,
      sizeLabel: trimmedSizeLabel,
    });

    const resolvedVariantId = matched.shopifyVariantId;
    const resolvedSku = matched.bsaleSku || matched.shopifySku || (trimmedSku || null);
    const resolvedBsaleVariantId =
      matched.bsaleVariantId !== undefined && matched.bsaleVariantId !== null
        ? Number(matched.bsaleVariantId)
        : null;
    const resolvedSizeLabel = matched.size || (trimmedSizeLabel || null);

    const oldQuantity =
      typeof matched.snapshot?.bsaleOfficeAvailable === 'number'
        ? matched.snapshot.bsaleOfficeAvailable
        : 0;
    const actorName = String(user?.fullName || user?.email || user?.role || 'Sistema');
    const actorRole = String(user?.role || 'Sistema');
    const whenDate = new Date();
    const whenIso = whenDate.toISOString();

    await this.ensureAdjustmentColumns();

    if (typeof (this.prisma as any).$executeRaw === 'function') {
      await (this.prisma as any).$executeRaw`
        UPDATE inventory_snapshots
           SET fuse_adjusted_qty = ${parsedQty},
               fuse_previous_qty = ${oldQuantity},
               fuse_adjustment_reason = ${trimmedReason},
               fuse_adjusted_by = ${actorName},
               fuse_adjusted_at = ${whenDate}
         WHERE "shopifyVariantId" = ${resolvedVariantId}
      `;
    }

    const shopAttempt = await this.applyShopQuantity(
      matched.shopifyInventoryItemId ?? null,
      parsedQty,
    );
    const appliedToShop = shopAttempt.appliedToShop;

    const message = appliedToShop
      ? `Ajuste registrado en FUSE (${parsedQty} uds) y disponibilidad actualizada en la tienda.`
      : HONEST_WRITES_DISABLED_MESSAGE;
    const reason = appliedToShop ? trimmedReason : shopAttempt.reason || HONEST_WRITES_DISABLED_MESSAGE;

    await this.writeAudit({
      userId: user?.id ?? null,
      actorRole,
      actionCode: 'STOCK_ADJUSTED',
      targetRef: resolvedVariantId,
      payloadDiff: {
        sku: resolvedSku,
        variantId: resolvedVariantId,
        shopifyVariantId: resolvedVariantId,
        bsaleVariantId: resolvedBsaleVariantId,
        sizeLabel: resolvedSizeLabel,
        oldQuantity,
        newQuantity: parsedQty,
        previousQuantity: oldQuantity,
        reason: trimmedReason,
        by: actorName,
        when: whenIso,
        appliedToShop,
        ...(shopAttempt.reason ? { shopWriteReason: shopAttempt.reason } : {}),
      },
    });

    return {
      ok: true,
      persisted: true,
      appliedToShop,
      sku: resolvedSku,
      variantId: resolvedVariantId,
      bsaleVariantId: resolvedBsaleVariantId,
      sizeLabel: resolvedSizeLabel,
      previousQuantity: oldQuantity,
      newQuantity: parsedQty,
      shopQuantity: parsedQty,
      reason,
      adjustmentReason: trimmedReason,
      by: actorName,
      when: whenIso,
      message,
    };
  }

  @Post('publish')
  @HttpCode(HttpStatus.OK)
  async publishVariant(
    @Body() body: PublishInventoryVariantInput,
    @CurrentUser() user?: AuthUser,
  ): Promise<InventoryPublishResponse> {
    const rawAction = String(body?.action ?? '').trim().toLowerCase();
    if (rawAction !== 'publish' && rawAction !== 'unpublish') {
      throw new BadRequestException(
        "INVALID_ACTION: action es obligatorio y debe ser 'publish' o 'unpublish'.",
      );
    }
    const action = rawAction as 'publish' | 'unpublish';

    const trimmedSku = String(body?.sku ?? '').trim();
    const trimmedVariantId = String(body?.variantId ?? '').trim();
    const trimmedSizeLabel = String(body?.sizeLabel ?? '').trim();

    if (!trimmedSku && !trimmedVariantId) {
      throw new BadRequestException(
        'MISSING_IDENTIFIER: debe indicar sku o variantId para publicar o despublicar.',
      );
    }

    const matched = await this.resolveTargetVariant({
      sku: trimmedSku,
      variantId: trimmedVariantId,
      sizeLabel: trimmedSizeLabel,
    });

    const resolvedVariantId = matched.shopifyVariantId;
    const resolvedSku = matched.bsaleSku || matched.shopifySku || (trimmedSku || null);
    const resolvedBsaleVariantId =
      matched.bsaleVariantId !== undefined && matched.bsaleVariantId !== null
        ? Number(matched.bsaleVariantId)
        : null;
    const resolvedSizeLabel = matched.size || (trimmedSizeLabel || null);

    const previousPublished =
      typeof matched.snapshot?.shopifyPublishedQty === 'number'
        ? matched.snapshot.shopifyPublishedQty
        : 0;

    let targetQuantity = 0;
    if (action === 'publish') {
      const basePhysical =
        typeof matched.snapshot?.bsaleOfficeAvailable === 'number'
          ? matched.snapshot.bsaleOfficeAvailable
          : typeof matched.snapshot?.effectiveTargetQty === 'number'
            ? matched.snapshot.effectiveTargetQty
            : 0;
      const reservedPending =
        typeof matched.snapshot?.reservedUnfulfilledQty === 'number'
          ? matched.snapshot.reservedUnfulfilledQty
          : 0;

      if (
        resolvedBsaleVariantId !== null &&
        resolvedBsaleVariantId !== 453 &&
        resolvedBsaleVariantId !== 454
      ) {
        const policyResult = this.effectiveStockPolicy.calculate({
          shopifyVariantId: resolvedVariantId,
          bsaleVariantId: resolvedBsaleVariantId,
          bsaleOfficeAvailable: basePhysical,
          unfulfilledPaidOrdersQty: reservedPending,
          sharedGroup: matched.sharedGroup
            ? {
                groupId: matched.sharedGroup.id,
                totalPhysicalAvailable: basePhysical,
                totalSharedMembers: matched.sharedGroup.memberCount ?? 1,
                allocatedCap: 1,
              }
            : undefined,
        });
        targetQuantity = policyResult.targetShopifyStock;
      } else {
        targetQuantity = Math.min(Math.max(0, basePhysical - reservedPending), 3);
      }
    }

    const actorName = String(user?.fullName || user?.email || user?.role || 'Sistema');
    const actorRole = String(user?.role || 'Sistema');
    const whenDate = new Date();
    const whenIso = whenDate.toISOString();

    await this.ensureAdjustmentColumns();

    if (typeof (this.prisma as any).$executeRaw === 'function') {
      await (this.prisma as any).$executeRaw`
        UPDATE inventory_snapshots
           SET fuse_publish_action = ${action},
               fuse_publish_target_qty = ${targetQuantity},
               fuse_published_by = ${actorName},
               fuse_published_at = ${whenDate}
         WHERE "shopifyVariantId" = ${resolvedVariantId}
      `;
    }

    const shopAttempt = await this.applyShopQuantity(
      matched.shopifyInventoryItemId ?? null,
      targetQuantity,
    );
    const appliedToShop = shopAttempt.appliedToShop;

    const actionCode = action === 'publish' ? 'STOCK_PUBLISHED' : 'STOCK_UNPUBLISHED';
    const message = appliedToShop
      ? action === 'publish'
        ? `Disponibilidad publicada en la tienda web (${targetQuantity} uds) y registrada en FUSE.`
        : 'Variante despublicada en la tienda web (0 uds) y registrada en FUSE.'
      : HONEST_WRITES_DISABLED_MESSAGE;
    const reason = appliedToShop ? actionCode : shopAttempt.reason || HONEST_WRITES_DISABLED_MESSAGE;

    await this.writeAudit({
      userId: user?.id ?? null,
      actorRole,
      actionCode,
      targetRef: resolvedVariantId,
      payloadDiff: {
        sku: resolvedSku,
        variantId: resolvedVariantId,
        shopifyVariantId: resolvedVariantId,
        bsaleVariantId: resolvedBsaleVariantId,
        sizeLabel: resolvedSizeLabel,
        action,
        oldQuantity: previousPublished,
        newQuantity: targetQuantity,
        targetQuantity,
        by: actorName,
        when: whenIso,
        appliedToShop,
        ...(shopAttempt.reason ? { shopWriteReason: shopAttempt.reason } : {}),
      },
    });

    return {
      ok: true,
      persisted: true,
      appliedToShop,
      action,
      sku: resolvedSku,
      variantId: resolvedVariantId,
      bsaleVariantId: resolvedBsaleVariantId,
      sizeLabel: resolvedSizeLabel,
      previousQuantity: previousPublished,
      targetQuantity,
      by: actorName,
      when: whenIso,
      reason,
      message,
    };
  }

  private async resolveTargetVariant(params: {
    sku: string;
    variantId: string;
    sizeLabel: string;
  }): Promise<any> {
    const { sku, variantId, sizeLabel } = params;
    const numericVariantId = parseBsaleInt4Id(variantId);

    const mappings: any[] = await this.prisma.variantMapping.findMany({
      where: {
        OR: [
          ...(sku
            ? [
                { bsaleSku: { contains: sku, mode: 'insensitive' as const } },
                { shopifySku: { contains: sku, mode: 'insensitive' as const } },
              ]
            : []),
          ...(variantId
            ? [
                { shopifyVariantId: variantId },
                { shopifyVariantId: cleanShopifyVariantId(variantId) },
              ]
            : []),
          ...(numericVariantId !== null ? [{ bsaleVariantId: numericVariantId }] : []),
        ],
      },
      include: {
        snapshot: true,
        sharedGroup: true,
      },
      orderBy: { productName: 'asc' },
    });

    const targetSkuNorm = normalizeSku(sku);
    const cleanTargetVarId = cleanShopifyVariantId(variantId);
    const targetSizeNorm = normalizeSku(sizeLabel);

    const matchesIdentifier = (m: any): boolean => {
      if (variantId) {
        if (
          cleanShopifyVariantId(m.shopifyVariantId) === cleanTargetVarId ||
          m.shopifyVariantId === variantId ||
          (numericVariantId !== null && Number(m.bsaleVariantId) === numericVariantId)
        ) {
          return true;
        }
      }
      if (targetSkuNorm) {
        if (
          normalizeSku(m.bsaleSku) === targetSkuNorm ||
          normalizeSku(m.shopifySku) === targetSkuNorm
        ) {
          return true;
        }
      }
      return false;
    };

    const matchesSize = (m: any): boolean =>
      !targetSizeNorm || normalizeSku(m.size) === targetSizeNorm;

    const exactWithSize = mappings.find((m) => matchesIdentifier(m) && matchesSize(m));
    if (exactWithSize) return exactWithSize;

    const exactIdentifier = mappings.find((m) => matchesIdentifier(m));
    if (exactIdentifier) return exactIdentifier;

    if (targetSkuNorm && targetSizeNorm) {
      const prefixWithSize = mappings.find(
        (m) =>
          matchesSize(m) &&
          (normalizeSku(m.bsaleSku).startsWith(targetSkuNorm) ||
            normalizeSku(m.shopifySku).startsWith(targetSkuNorm)),
      );
      if (prefixWithSize) return prefixWithSize;
    }

    if (targetSizeNorm && mappings.length > 0) {
      const bySize = mappings.find((m) => matchesSize(m));
      if (bySize) return bySize;
    }

    if (mappings.length > 0) {
      return mappings[0];
    }

    throw new NotFoundException(
      'VARIANT_NOT_FOUND: no se encontró la variante homologada en FUSE para aplicar la acción.',
    );
  }

  private async applyShopQuantity(
    shopifyInventoryItemId: string | null,
    quantity: number,
  ): Promise<{ appliedToShop: boolean; reason?: string }> {
    const writesEnabled = process.env.SHOPIFY_INVENTORY_WRITES_ENABLED === 'true';
    if (!writesEnabled) {
      return {
        appliedToShop: false,
        reason: HONEST_WRITES_DISABLED_MESSAGE,
      };
    }

    if (!this.shopifyPort || typeof this.shopifyPort.setInventoryQuantities !== 'function') {
      return {
        appliedToShop: false,
        reason: HONEST_WRITES_DISABLED_MESSAGE,
      };
    }

    const cleanItemId = String(shopifyInventoryItemId ?? '').trim();
    if (!cleanItemId) {
      return {
        appliedToShop: false,
        reason:
          'MAPPING_WITHOUT_INVENTORY_ITEM_ID: el mapeo no tiene shopifyInventoryItemId para escribir en Shopify',
      };
    }

    try {
      const result = await this.shopifyPort.setInventoryQuantities([
        {
          inventoryItemId: cleanItemId,
          quantity,
        },
      ]);
      const applied =
        result !== undefined && result !== null
          ? result.success !== false && (result.updatedCount ?? 1) > 0
          : true;
      return {
        appliedToShop: applied,
        ...(!applied ? { reason: HONEST_WRITES_DISABLED_MESSAGE } : {}),
      };
    } catch {
      return {
        appliedToShop: false,
        reason: HONEST_WRITES_DISABLED_MESSAGE,
      };
    }
  }

  private async ensureAdjustmentColumns(): Promise<void> {
    if (this.adjustmentColumnsEnsured) return;
    this.adjustmentColumnsEnsured = true;
    const rawUnsafe = (this.prisma as any)?.$executeRawUnsafe;
    if (typeof rawUnsafe !== 'function') return;
    try {
      await rawUnsafe.call(
        this.prisma,
        `ALTER TABLE inventory_snapshots ` +
          `ADD COLUMN IF NOT EXISTS fuse_adjusted_qty INTEGER, ` +
          `ADD COLUMN IF NOT EXISTS fuse_previous_qty INTEGER, ` +
          `ADD COLUMN IF NOT EXISTS fuse_adjustment_reason TEXT, ` +
          `ADD COLUMN IF NOT EXISTS fuse_adjusted_by TEXT, ` +
          `ADD COLUMN IF NOT EXISTS fuse_adjusted_at TIMESTAMP(3), ` +
          `ADD COLUMN IF NOT EXISTS fuse_publish_action TEXT, ` +
          `ADD COLUMN IF NOT EXISTS fuse_publish_target_qty INTEGER, ` +
          `ADD COLUMN IF NOT EXISTS fuse_published_by TEXT, ` +
          `ADD COLUMN IF NOT EXISTS fuse_published_at TIMESTAMP(3)`,
      );
    } catch {
      // Best-effort ADD-ONLY column guard
    }
  }

  private async writeAudit(entry: {
    userId?: string | null;
    actorRole: string;
    actionCode: string;
    targetRef: string;
    payloadDiff: Record<string, unknown>;
  }): Promise<void> {
    if (this.auditLogWriter && typeof this.auditLogWriter.write === 'function') {
      await this.auditLogWriter.write(entry);
      return;
    }
    const auditCreate = (this.prisma as any)?.auditLog?.create;
    if (typeof auditCreate === 'function') {
      try {
        await auditCreate.call((this.prisma as any).auditLog, {
          data: {
            userId: entry.userId ?? null,
            actorRole: entry.actorRole,
            actionCode: entry.actionCode,
            targetRef: entry.targetRef,
            payloadDiff: entry.payloadDiff,
            ipAddress: '127.0.0.1',
          },
        });
      } catch {
        // Audit never breaks primary operation
      }
    }
  }

  @Post('sync-now')
  async triggerManualSync() {
    return this.scheduler.triggerManualSync();
  }
}
