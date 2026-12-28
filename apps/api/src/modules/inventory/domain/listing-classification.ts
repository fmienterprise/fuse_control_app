import { CREA_TU_PACK_PRODUCT_IDS } from '../../../shared/constants/packs';

export type InventoryListingType = 'CREA_TU_PACK' | 'INDIVIDUAL';

export interface InventoryListingClassification {
  listingType: InventoryListingType;
  listingLabel: string;
}

/**
 * Clasifica un producto del catálogo: los ids de la lista Crea Tu Pack se
 * publican como agrupación; el resto es venta individual. Regla de negocio
 * que antes vivía en `inventory.controller.ts` (G-04).
 */
export function classifyListing(
  shopifyProductId: string | null | undefined,
): InventoryListingClassification {
  const isPack = CREA_TU_PACK_PRODUCT_IDS.has(shopifyProductId || '');
  return isPack
    ? { listingType: 'CREA_TU_PACK', listingLabel: 'Crea Tu Pack' }
    : { listingType: 'INDIVIDUAL', listingLabel: 'Venta Individual' };
}
