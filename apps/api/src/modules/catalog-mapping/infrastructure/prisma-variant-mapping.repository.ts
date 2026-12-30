import { Injectable } from '@nestjs/common';
import { MatchStatus } from '@fuse/shared-types';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import {
  MappingListFilter,
  MappingMetrics,
  VariantMappingRecord,
  VariantMappingRepositoryPort,
  VariantMappingUpsertInput,
} from '../application/ports/variant-mapping.port';

/**
 * Adaptador Prisma del puerto de mapeos de variantes: concentra las consultas
 * de `variant_mappings` que antes vivían en el controlador (G-04).
 */
@Injectable()
export class PrismaVariantMappingRepository implements VariantMappingRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findManyByFilter(filter: MappingListFilter): Promise<VariantMappingRecord[]> {
    const where: any = {};
    if (filter.missingShopifySku) {
      where.shopifySku = null;
    } else if (filter.matchStatus) {
      where.matchStatus = filter.matchStatus;
    }
    if (filter.search) {
      where.OR = [
        { productName: { contains: filter.search, mode: 'insensitive' } },
        { bsaleSku: { contains: filter.search, mode: 'insensitive' } },
        { shopifySku: { contains: filter.search, mode: 'insensitive' } },
      ];
    }

    const rows = await this.prisma.variantMapping.findMany({
      where,
      include: { sharedGroup: true },
      orderBy: { productName: 'asc' },
    });
    return rows.map((row) => ({ ...row, matchStatus: row.matchStatus as MatchStatus }));
  }

  async countMetrics(): Promise<MappingMetrics> {
    const [total, confirmed, autoSku, reviewReq, missingSku] = await Promise.all([
      this.prisma.variantMapping.count(),
      this.prisma.variantMapping.count({ where: { matchStatus: MatchStatus.MATCH_CONFIRMADO } }),
      this.prisma.variantMapping.count({ where: { matchStatus: MatchStatus.AUTO_SKU } }),
      this.prisma.variantMapping.count({ where: { matchStatus: MatchStatus.REVIEW_REQUIRED } }),
      this.prisma.variantMapping.count({ where: { shopifySku: null } }),
    ]);
    return { total, confirmed, autoSku, reviewReq, missingSku };
  }

  async findAllOrderedByProductName(): Promise<VariantMappingRecord[]> {
    const rows = await this.prisma.variantMapping.findMany({
      orderBy: { productName: 'asc' },
    });
    return rows.map((row) => ({ ...row, matchStatus: row.matchStatus as MatchStatus }));
  }

  async findAll(): Promise<VariantMappingRecord[]> {
    // B5 (T58) — antes: `findMany()` SIN where ni take (tabla completa en
    // memoria). Ventana acotada con orden determinista, mismo patrón
    // documentado que T41/R2.23 (`ORDERS_FETCH_WINDOW`). Único consumidor:
    // `SyncCatalogUseCase`. TRADEOFF: con más de 1000 mapeos la
    // sincronización reconcilia sólo la ventana alfabética (hoy el catálogo
    // real queda muy por debajo; los mapeos fuera de ventana no se tocan
    // ni se reportan como orphans).
    const rows = await this.prisma.variantMapping.findMany({
      take: 1000,
      orderBy: { productName: 'asc' },
    });
    return rows.map((row) => ({ ...row, matchStatus: row.matchStatus as MatchStatus }));
  }

  async upsertByShopifyVariantId(input: VariantMappingUpsertInput): Promise<unknown> {
    return this.prisma.variantMapping.upsert({
      where: { shopifyVariantId: input.shopifyVariantId },
      update: input.update,
      create: { shopifyVariantId: input.shopifyVariantId, ...input.create },
    });
  }
}
