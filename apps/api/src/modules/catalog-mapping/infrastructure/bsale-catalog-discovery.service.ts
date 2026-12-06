import { Injectable, Logger, Optional } from '@nestjs/common';
import { MatchStatus } from '@fuse/shared-types';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { DefaultBsaleHttpClient } from '../../../shared/adapters/bsale/bsale-http.client';
import { BsaleHttpClient } from '../../../shared/adapters/bsale/bsale-erp.adapter';
import { BsaleVariantInput, normalizeSku as normalizeCatalogSku } from '../domain/sku-equivalence-resolver';

/**
 * Descubrimiento dinámico de catálogo desde la instancia BSale configurada
 * (DIRECTIVA DEL USUARIO: "leer los productos y variantes de donde esté
 * configurado; usar productos ya listados es de un sistema ineficiente").
 *
 * - /products.json y /variants.json paginados (mismo patrón de base/auth que
 *   el adaptador de inventario y que los scripts de referencia).
 * - Persiste en variant_mappings (la tabla de equivalencias existente): los
 *   ids obsoletos se ACTUALIZAN por SKU (bsaleSku ↔ code) y los SKUs que la
 *   instancia NO tiene pasan a REVIEW_REQUIRED — nunca se inventa un id.
 * - Equivalencias por SKU: se reutiliza la semántica de SkuEquivalenceResolver
 *   (MATCH_CONFIRMADO / AUTO_SKU son usables; REVIEW_REQUIRED no).
 *
 * La resolución de variantes de emisión (capa de mapeo) se alimenta de lo que
 * este servicio mantiene sincronizado con la instancia viva.
 */
export interface InstanceCatalog {
  /** id de producto → {name, stockControl, state} */
  products: Map<number, { name: string; stockControl: number; state: number }>;
  /** SKU (code) normalizado → {variantId, productId} de variantes ACTIVAS */
  activeVariantsBySku: Map<string, { variantId: number; productId: number; code?: string; description?: string }>;
  /** Todas las variantes activas agrupadas por producto (descubrimiento de flete). */
  activeVariantsByProduct: Map<number, Array<{ variantId: number; description: string }>>;
  /** Lista plana de variantes activas con su producto para homologación de catálogo. */
  variants?: BsaleVariantInput[];
  /** true solo si ambas colecciones se leyeron completas. */
  complete: boolean;
}

export interface RefreshSummary {
  scanned: number;
  updated: number;
  unknownSku: number;
  unknownSkus: string[];
  complete: boolean;
}

const PAGE_LIMIT = 50;
const MAX_PAGES = 400;
const REFRESH_MIN_INTERVAL_MS = 60 * 1000;
const CATALOG_TTL_MS = 10 * 60 * 1000;

function normalizeSku(value: unknown): string {
  return normalizeCatalogSku(String(value ?? ''));
}

function normalizeName(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function idFromRelation(rel: any): number | undefined {
  if (!rel) return undefined;
  if (typeof rel === 'number') return rel;
  if (typeof rel === 'object') {
    if (rel.id !== undefined && rel.id !== null) return Number(rel.id);
    const match = String(rel.href || '').match(/\/(\d+)\.json/);
    if (match) return Number(match[1]);
  }
  return undefined;
}

@Injectable()
export class BsaleCatalogDiscoveryService {
  private readonly logger = new Logger(BsaleCatalogDiscoveryService.name);
  private readonly http: BsaleHttpClient;
  private catalog?: { value: InstanceCatalog; at: number };
  private lastRefreshAt = 0;
  private lastRefresh?: RefreshSummary;

  constructor(
    @Optional()
    private readonly prisma?: PrismaService,
    @Optional()
    http?: BsaleHttpClient,
  ) {
    this.http = http ?? new DefaultBsaleHttpClient();
  }

  /** Catálogo vivo de la instancia (TTL 10 min). Lanza si BSale no responde. */
  async fetchInstanceCatalog(force = false): Promise<InstanceCatalog> {
    if (!force && this.catalog && Date.now() - this.catalog.at < CATALOG_TTL_MS) {
      return this.catalog.value;
    }

    const products = await this.paginate('/products.json');
    const variants = await this.paginate('/variants.json');

    const productMap = new Map<number, { name: string; stockControl: number; state: number }>();
    for (const p of products.items) {
      productMap.set(Number(p.id), {
        name: String(p.name ?? ''),
        stockControl: Number(p.stockControl ?? 0),
        state: Number(p.state ?? 0),
      });
    }

    const activeVariantsBySku = new Map<
      string,
      { variantId: number; productId: number; code?: string; description?: string }
    >();
    const activeVariantsByProduct = new Map<number, Array<{ variantId: number; description: string }>>();
    const activeVariantInputs: BsaleVariantInput[] = [];

    for (const v of variants.items) {
      const variantId = Number(v.id);
      const productId = idFromRelation(v.product);
      if (Number(v.state ?? 0) !== 0) continue; // solo activas (v.state==0 en los scripts)
      const description = String(v.description ?? '');
      const rawCode = String(v.code ?? '').trim();

      if (productId !== undefined) {
        if (!activeVariantsByProduct.has(productId)) activeVariantsByProduct.set(productId, []);
        activeVariantsByProduct.get(productId)!.push({
          variantId,
          description,
        });
      }

      const productInfo = productId !== undefined ? productMap.get(productId) : undefined;
      activeVariantInputs.push({
        bsaleVariantId: variantId,
        bsaleProductId: productId ?? -1,
        productName: productInfo?.name ?? '',
        code: rawCode,
        description,
      });

      const sku = normalizeSku(rawCode);
      if (sku && !activeVariantsBySku.has(sku)) {
        activeVariantsBySku.set(sku, {
          variantId,
          productId: productId ?? -1,
          code: rawCode,
          description,
        });
      }
    }

    const value: InstanceCatalog = {
      products: productMap,
      activeVariantsBySku,
      activeVariantsByProduct,
      variants: activeVariantInputs,
      complete: products.complete && variants.complete,
    };
    this.catalog = { value, at: Date.now() };
    this.logger.log(
      `[BSALE CATALOG] Instancia leída: ${productMap.size} productos, ` +
        `${activeVariantsBySku.size} variantes activas (completo=${value.complete}).`,
    );
    return value;
  }

  /**
   * Devuelve la lista real de variantes activas de BSale lista para SkuEquivalenceResolver.
   * Si un test mockea fetchInstanceCatalog sin poblar `variants`, reconstruye las entradas
   * desde `activeVariantsBySku`, `products` y `activeVariantsByProduct`.
   */
  async fetchActiveVariants(force = false): Promise<BsaleVariantInput[]> {
    const catalog = await this.fetchInstanceCatalog(force);
    if (Array.isArray(catalog.variants)) {
      return catalog.variants;
    }

    const reconstructed: BsaleVariantInput[] = [];
    for (const [skuKey, info] of catalog.activeVariantsBySku.entries()) {
      const product = catalog.products.get(info.productId);
      const prodVariants = catalog.activeVariantsByProduct?.get(info.productId) ?? [];
      const matchingVariant = prodVariants.find((v) => v.variantId === info.variantId);
      reconstructed.push({
        bsaleVariantId: info.variantId,
        bsaleProductId: info.productId,
        productName: product?.name ?? '',
        code: info.code ?? skuKey,
        description: info.description ?? matchingVariant?.description ?? '',
      });
    }
    return reconstructed;
  }

  /**
   * Sincroniza variant_mappings con la instancia viva (una vez por corrida de
   * emisión, con throttle de 60s):
   *  - SKU presente → actualiza bsaleVariantId/bsaleProductId si el id cambió.
   *  - SKU ausente (catálogo completo) → matchStatus=REVIEW_REQUIRED: la capa
   *    de mapeo no resolverá esa línea y la emisión termina en revisión honesta.
   * Nunca inventa ids ni detiene la emisión si el catálogo no pudo leerse.
   */
  async refreshVariantMappings(): Promise<RefreshSummary> {
    if (this.lastRefresh && Date.now() - this.lastRefreshAt < REFRESH_MIN_INTERVAL_MS) {
      return this.lastRefresh;
    }
    const catalog = await this.fetchInstanceCatalog();
    const rows = (await this.prisma?.variantMapping.findMany({
      select: {
        id: true,
        bsaleSku: true,
        bsaleVariantId: true,
        bsaleProductId: true,
        matchStatus: true,
      },
    })) ?? [];

    let updated = 0;
    let unknownSku = 0;
    const unknownSkus: string[] = [];
    for (const row of rows) {
      const hit = catalog.activeVariantsBySku.get(normalizeSku(row.bsaleSku));
      if (hit) {
        if (
          hit.variantId !== row.bsaleVariantId ||
          (hit.productId >= 0 && hit.productId !== row.bsaleProductId)
        ) {
          await this.prisma?.variantMapping.update({
            where: { id: row.id },
            data: {
              bsaleVariantId: hit.variantId,
              ...(hit.productId >= 0 ? { bsaleProductId: hit.productId } : {}),
              verifiedAt: new Date(),
            },
          });
          updated++;
        }
        continue;
      }
      if (!catalog.complete) continue; // catálogo incompleto: no se juzga
      unknownSku++;
      unknownSkus.push(row.bsaleSku);
      if (row.matchStatus !== MatchStatus.REVIEW_REQUIRED) {
        await this.prisma?.variantMapping.update({
          where: { id: row.id },
          data: { matchStatus: MatchStatus.REVIEW_REQUIRED },
        });
      }
    }

    const summary: RefreshSummary = {
      scanned: rows.length,
      updated,
      unknownSku,
      unknownSkus: unknownSkus.slice(0, 20),
      complete: catalog.complete,
    };
    this.lastRefresh = summary;
    this.lastRefreshAt = Date.now();
    this.logger.log(
      `[BSALE CATALOG] Mapeos refrescados: ${rows.length} revisados, ${updated} ids actualizados, ` +
        `${unknownSku} SKUs ausentes en la instancia.`,
    );
    return summary;
  }

  /**
   * Variante de servicio de envío descubierta por NOMBRE de producto
   * (identidad validada por shopify_sale.py: "ENVIO LIMA" → Lima,
   * "ENVIO PROVINCIA" → Provincia, stockControl==0). Devuelve undefined si
   * la instancia no lo tiene de forma unívoca: el llamador cae al id
   * configurado en el pedido (fallback) o falla con honestidad.
   */
  async resolveShippingServiceVariant(kind: 'LIMA' | 'PROVINCIA'): Promise<number | undefined> {
    const catalog = await this.fetchInstanceCatalog();
    const needle = kind === 'LIMA' ? 'ENVIO LIMA' : 'ENVIO PROVINCIA';

    const candidates: number[] = [];
    for (const [productId, product] of catalog.products) {
      if (product.state !== 0 || product.stockControl !== 0) continue;
      const name = normalizeName(product.name);
      if (name !== needle && !name.includes(needle)) continue;
      for (const variant of catalog.activeVariantsByProduct.get(productId) ?? []) {
        candidates.push(variant.variantId);
      }
    }
    const unique = Array.from(new Set(candidates));
    if (unique.length === 1) {
      this.logger.log(`[BSALE CATALOG] Flete ${kind} descubierto: variante ${unique[0]}.`);
      return unique[0];
    }
    if (unique.length > 1) {
      this.logger.warn(
        `[BSALE CATALOG] Flete ${kind} ambiguo (${unique.length} variantes); se usa el id del pedido.`,
      );
    }
    return undefined;
  }

  private async paginate(
    path: string,
  ): Promise<{ items: any[]; complete: boolean }> {
    const items: any[] = [];
    let offset = 0;
    let count: number | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await this.http.get<{ count?: number; items?: any[] }>(
        `${path}?limit=${PAGE_LIMIT}&offset=${offset}`,
      );
      const rows = Array.isArray(res?.items) ? res.items : [];
      if (typeof res?.count === 'number') count = res.count;
      if (!rows.length) break;
      items.push(...rows);
      offset += rows.length;
      if (rows.length < PAGE_LIMIT) break;
      if (count !== undefined && offset >= count) break;
    }
    const complete = count === undefined ? items.length > 0 : offset >= count;
    return { items, complete };
  }
}
