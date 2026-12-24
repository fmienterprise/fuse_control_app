/**
 * Puerto de descubrimiento de catálogo BSale para la emisión (G-03): el caso
 * de uso solo conoce esta interfaz; el servicio real vive en
 * `catalog-mapping/infrastructure` y se inyecta por token desde
 * infraestructura (application → application, sin acople a infraestructura).
 *
 * `BsaleCatalogDiscoveryService.refreshVariantMappings()` devuelve un
 * `RefreshSummary` de ese módulo (con `unknownSkus` y `complete` además);
 * aquí se declara el subconjunto que la emisión realmente consume — el
 * servicio real es estructuralmente asignable a este puerto, sin adaptador.
 */

/** Resumen del refresco de mapeos (campos que consume la emisión). */
export interface CatalogRefreshSummary {
  /** Filas de variant_mappings revisadas. */
  scanned: number;
  /** ids actualizados desde la instancia viva. */
  updated: number;
  /** SKUs de mapeo ausentes en la instancia. */
  unknownSku: number;
}

export interface CatalogDiscoveryPort {
  /**
   * Sincroniza variant_mappings con la instancia BSale (una vez por corrida,
   * con throttle). Nunca inventa ids ni detiene la emisión si falla.
   */
  refreshVariantMappings(): Promise<CatalogRefreshSummary>;
  /**
   * Variante de servicio de envío descubierta por NOMBRE de producto
   * ("ENVIO LIMA" / "ENVIO PROVINCIA"). `undefined` si la instancia no la
   * tiene unívoca: el llamador cae al id configurado en el pedido.
   */
  resolveShippingServiceVariant(kind: 'LIMA' | 'PROVINCIA'): Promise<number | undefined>;
}

export const SALES_CATALOG_DISCOVERY_PORT = Symbol('SalesCatalogDiscoveryPort');
