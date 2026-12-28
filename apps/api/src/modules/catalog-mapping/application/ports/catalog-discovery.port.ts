import {
  BsaleVariantInput,
  ShopifyVariantInput,
} from '../../domain/sku-equivalence-resolver';

/**
 * Puertos de descubrimiento de catálogo (G-03): los servicios viven en
 * infraestructura y el caso de uso solo conoce estas interfaces.
 */

/** Catálogo real de variantes de Shopify (solo lectura). */
export interface ShopifyCatalogDiscoveryPort {
  fetchCatalogVariants(): Promise<ShopifyVariantInput[]>;
}

export const SHOPIFY_CATALOG_DISCOVERY_PORT = Symbol('ShopifyCatalogDiscoveryPort');

/**
 * Variantes activas de la instancia BSale. `force=true` omite el TTL del
 * catálogo en proceso (la sincronización necesita el estado real).
 */
export interface BsaleCatalogDiscoveryPort {
  fetchActiveVariants(force?: boolean): Promise<BsaleVariantInput[]>;
}

export const BSALE_CATALOG_DISCOVERY_PORT = Symbol('BsaleCatalogDiscoveryPort');
