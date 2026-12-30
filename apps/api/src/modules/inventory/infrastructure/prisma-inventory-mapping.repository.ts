import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { cleanShopifyVariantId } from '../domain/variant-identifier';
import {
  HistoryMappingQuery,
  InventoryMappingReadPort,
  VariantMappingDetailRow,
  VariantMappingPriceRow,
} from '../application/inventory.ports';

/**
 * T58 (A) — ventana de lectura de `searchSnapshots`/`searchPrices` (mismo
 * patrón documentado que T41/R2.23 en el listado de pedidos): la página de
 * inventario pide SIEMPRE el listado completo y pagina/filtra en cliente,
 * así que la API nunca devuelve más de 1000 filas. TRADEOFF: con más de
 * 1000 mapeos, los productos fuera de la ventana alfabética no aparecen
 * (hoy el catálogo real queda muy por debajo).
 */
const MAPPING_READ_WINDOW = 1000;

/**
 * Adaptador Prisma del puerto de lectura de `variantMapping` (G-04): los 4
 * queries reconstruyen EXACTAMENTE el where/include/orderBy que ejecutaba el
 * controlador, para que el JSON de snapshots, prices, history y de las
 * acciones de stock no cambie. `searchSnapshots`/`searchPrices` suman la
 * ventana acotada `MAPPING_READ_WINDOW` (T58).
 */
@Injectable()
export class PrismaInventoryMappingRepository implements InventoryMappingReadPort {
  constructor(private readonly prisma: PrismaService) {}

  async searchSnapshots(search?: string): Promise<VariantMappingDetailRow[]> {
    const rows = await this.prisma.variantMapping.findMany({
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
      take: MAPPING_READ_WINDOW,
    });
    return rows as unknown as VariantMappingDetailRow[];
  }

  async searchPrices(search?: string): Promise<VariantMappingPriceRow[]> {
    const rows = await this.prisma.variantMapping.findMany({
      where: search
        ? {
            OR: [
              { productName: { contains: search, mode: 'insensitive' } },
              { bsaleSku: { contains: search, mode: 'insensitive' } },
              { shopifySku: { contains: search, mode: 'insensitive' } },
            ],
          }
        : undefined,
      orderBy: { productName: 'asc' },
      take: MAPPING_READ_WINDOW,
    });
    return rows as unknown as VariantMappingPriceRow[];
  }

  async findForHistory({
    sku,
    variantId,
    numericVariantId,
  }: HistoryMappingQuery): Promise<VariantMappingPriceRow[]> {
    const rows = await this.prisma.variantMapping.findMany({
      where: {
        OR: [
          ...(sku
            ? [
                { bsaleSku: { equals: sku, mode: 'insensitive' as const } },
                { shopifySku: { equals: sku, mode: 'insensitive' as const } },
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
      orderBy: { productName: 'asc' },
    });
    return rows as unknown as VariantMappingPriceRow[];
  }

  async findForResolution({
    sku,
    variantId,
    numericVariantId,
  }: HistoryMappingQuery): Promise<VariantMappingDetailRow[]> {
    const rows = await this.prisma.variantMapping.findMany({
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
    return rows as unknown as VariantMappingDetailRow[];
  }
}
