import { Inject, Injectable } from '@nestjs/common';
import { classifyListing } from '../domain/listing-classification';
import {
  INVENTORY_MAPPING_READ_PORT,
  InventoryMappingReadPort,
} from './inventory.ports';

/** Item del JSON público de `GET inventory/snapshots` (contrato sin cambios). */
export interface InventorySnapshotItem {
  shopifyVariantId: string;
  shopifyProductId: string | null;
  productName: string;
  size: string;
  imageUrl: string | null;
  bsaleSku: string | null;
  shopifySku: string | null;
  bsaleVariantId: number;
  isSharedGroup: boolean;
  sharedGroupId: string | null;
  listingType: 'CREA_TU_PACK' | 'INDIVIDUAL';
  listingLabel: string;
  bsaleOfficeAvailable: number;
  reservedPending: number;
  effectiveTarget: number;
  shopifyPublished: number;
  lastSyncedAt: Date | null;
}

export interface InventorySnapshotsResponse {
  total: number;
  items: InventorySnapshotItem[];
}

/**
 * G-04 — Caso de uso de `GET inventory/snapshots`: consulta los mapeos con
 * snapshot y grupo compartido a través del puerto y arma el payload público
 * (conteos con default 0 y clasificación Crea Tu Pack del dominio).
 */
@Injectable()
export class GetInventorySnapshotsUseCase {
  constructor(
    @Inject(INVENTORY_MAPPING_READ_PORT)
    private readonly mappings: InventoryMappingReadPort,
  ) {}

  async execute(search?: string): Promise<InventorySnapshotsResponse> {
    const rows = await this.mappings.searchSnapshots(search);

    return {
      total: rows.length,
      items: rows.map((m) => {
        const { listingType, listingLabel } = classifyListing(m.shopifyProductId);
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
          listingType,
          listingLabel,
          bsaleOfficeAvailable: m.snapshot?.bsaleOfficeAvailable ?? 0,
          reservedPending: m.snapshot?.reservedUnfulfilledQty ?? 0,
          effectiveTarget: m.snapshot?.effectiveTargetQty ?? 0,
          shopifyPublished: m.snapshot?.shopifyPublishedQty ?? 0,
          lastSyncedAt: m.snapshot?.lastSyncedAt ?? null,
        };
      }),
    };
  }
}
