import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ERP_PORT,
  ErpVariantPriceItem,
  IErpPort,
} from '../../../shared/ports/erp.port';
import {
  IShopifyPort,
  SHOPIFY_PORT,
  ShopifyVariantPriceItem,
} from '../../../shared/ports/shopify.port';
import { normalizeSku } from '../../../shared/utils/sku';
import {
  calculatePriceParity,
  InventoryBsalePriceStatus,
  InventoryPriceParity,
  InventoryShopifyPriceStatus,
} from '../domain/price-parity';
import { cleanShopifyVariantId } from '../domain/variant-identifier';
import {
  INVENTORY_MAPPING_READ_PORT,
  InventoryMappingReadPort,
  VariantMappingPriceRow,
} from './inventory.ports';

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

/**
 * T57 — caché en memoria de `GET /api/inventory/prices`.
 *
 * Cada request ejecutaba paginación viva de BSale + lote GraphQL de Shopify
 * (el panel remonta por cada clic de fila y ManagePanel vive dos veces en el
 * DOM). TTL de 60 s por argument-set, single-flight (las idénticas
 * concurrentes comparten UNA promesa) y memoria acotada a
 * `PRICES_MAX_ENTRIES` entradas con evicción por orden de inserción.
 * Las respuestas degradadas (fuente caída → `ok:false`) también se cachean:
 * si no, un proveedor caído seguiría golpeándose en cada request. Un error
 * LANZADO (p. ej. Prisma) jamás se cachea: no envenena la caché.
 */
const PRICES_TTL_MS = 60_000;
const PRICES_MAX_ENTRIES = 8;

interface PricesCacheSlot {
  expiresAt: number;
  entry: Promise<InventoryPricesResponse>;
}

/**
 * G-04 — Caso de uso de `GET inventory/prices`: lee los mapeos por el puerto,
 * consulta precios de BSale y Shopify en paralelo (cada fuente degrada con su
 * propio motivo honesto) y compara item a item con la paridad del dominio.
 */
@Injectable()
export class GetInventoryPricesUseCase {
  constructor(
    @Inject(INVENTORY_MAPPING_READ_PORT)
    private readonly mappings: InventoryMappingReadPort,
    @Optional()
    @Inject(ERP_PORT)
    private readonly erpPort?: IErpPort,
    @Optional()
    @Inject(SHOPIFY_PORT)
    private readonly shopifyPort?: IShopifyPort,
  ) {}

  /** Caché por argument-set: solo la consulta de precios usa este caso. */
  private readonly pricesCache = new Map<string, PricesCacheSlot>();

  async execute(search?: string): Promise<InventoryPricesResponse> {
    const key = search?.trim() ?? '';
    const now = Date.now();
    const cached = this.pricesCache.get(key);
    if (cached && now < cached.expiresAt) return cached.entry;

    const entry = this.computePrices(key).catch((err) => {
      this.pricesCache.delete(key);
      throw err;
    });
    this.pricesCache.set(key, { expiresAt: now + PRICES_TTL_MS, entry });
    this.evictPricesCache(key);
    return entry;
  }

  /** Descarta la entrada más antigua cuando la memoria acotada está llena. */
  private evictPricesCache(justSetKey: string): void {
    while (this.pricesCache.size > PRICES_MAX_ENTRIES) {
      let evicted = false;
      for (const existingKey of this.pricesCache.keys()) {
        if (existingKey === justSetKey) continue;
        this.pricesCache.delete(existingKey);
        evicted = true;
        break;
      }
      if (!evicted) return;
    }
  }

  private async computePrices(trimmedSearch: string): Promise<InventoryPricesResponse> {
    const mappings = await this.mappings.searchPrices(trimmedSearch);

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

    const items: InventoryVariantPriceComparisonItem[] = mappings.map(
      (m: VariantMappingPriceRow) => {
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
      },
    );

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
}
