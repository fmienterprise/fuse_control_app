import { Inject, Injectable } from '@nestjs/common';
import { MatchStatus } from '@fuse/shared-types';
import { ListingKind, resolveListingKind } from '../domain/listing-kind';
import {
  MappingListFilter,
  MappingMetrics,
  VARIANT_MAPPING_REPOSITORY_PORT,
  VariantMappingRecord,
  VariantMappingRepositoryPort,
} from './ports/variant-mapping.port';

export interface ListMappingsQuery {
  status?: string;
  search?: string;
}

/** Fila del listado con los campos normalizados y el tipo de publicación. */
export interface MappingListItem extends VariantMappingRecord, ListingKind {
  shopifyProductId: string | null;
  shopifySku: string | null;
  imageUrl: string | null;
  verifiedAt: Date | string | null;
}

export interface ListMappingsResponse {
  metrics: MappingMetrics;
  items: MappingListItem[];
}

/**
 * Listado de homologaciones de SKUs (GET /catalog-mappings): interpreta los
 * parámetros de consulta (`status` / `search`), consulta el repositorio y arma
 * el payload con las métricas globales y el tipo de publicación de cada
 * variante (pack vs. venta individual).
 */
@Injectable()
export class ListMappingsUseCase {
  constructor(
    @Inject(VARIANT_MAPPING_REPOSITORY_PORT)
    private readonly repository: VariantMappingRepositoryPort,
  ) {}

  async execute(query: ListMappingsQuery): Promise<ListMappingsResponse> {
    const { status, search } = query;

    const filter: MappingListFilter = {};
    if (status && status !== 'ALL') {
      if (status === 'MISSING_SKU') {
        filter.missingShopifySku = true;
      } else {
        filter.matchStatus = status as MatchStatus;
      }
    }
    if (search) {
      filter.search = search;
    }

    const [rows, metrics] = await Promise.all([
      this.repository.findManyByFilter(filter),
      this.repository.countMetrics(),
    ]);

    const items = (rows || []).map((row) => {
      const listing = resolveListingKind(row.shopifyProductId);
      return {
        ...row,
        shopifyProductId: row.shopifyProductId ?? null,
        bsaleProductId: row.bsaleProductId,
        bsaleVariantId: row.bsaleVariantId,
        shopifyVariantId: row.shopifyVariantId,
        verifiedAt: row.verifiedAt ?? null,
        productName: row.productName,
        size: row.size,
        shopifySku: row.shopifySku ?? null,
        bsaleSku: row.bsaleSku,
        matchStatus: row.matchStatus,
        imageUrl: row.imageUrl ?? null,
        listingType: listing.listingType,
        listingLabel: listing.listingLabel,
      };
    });

    return { metrics, items };
  }
}
