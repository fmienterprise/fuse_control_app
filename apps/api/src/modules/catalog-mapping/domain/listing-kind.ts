import { CREA_TU_PACK_PRODUCT_IDS } from '../../../shared/constants/packs';

export type ListingType = 'CREA_TU_PACK' | 'INDIVIDUAL';

export interface ListingKind {
  listingType: ListingType;
  listingLabel: string;
}

/**
 * Tipo de publicación de una variante según el producto al que pertenece:
 * los productos del pack "Crea Tu Pack" se listan como pack; el resto como
 * venta individual.
 */
export function resolveListingKind(shopifyProductId: string | null | undefined): ListingKind {
  return CREA_TU_PACK_PRODUCT_IDS.has(shopifyProductId || '')
    ? { listingType: 'CREA_TU_PACK', listingLabel: 'Crea Tu Pack' }
    : { listingType: 'INDIVIDUAL', listingLabel: 'Venta Individual' };
}
