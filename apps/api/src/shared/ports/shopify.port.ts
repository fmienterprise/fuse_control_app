export interface InventoryQuantityDelta {
  inventoryItemId: string; // gid://shopify/InventoryItem/{id}
  quantity: number;        // [0, 3]
}

export interface InventorySetResult {
  success: boolean;
  updatedCount: number;
  adjustmentGroupId?: string;
}

export interface ShopifyVariantPriceItem {
  /** ID de variante de Shopify normalizado (sin prefijo gid://). */
  variantId: string;
  sku: string | null;
  /** Precio actual de venta publicado en la tienda web (PEN), o null si no está disponible. */
  price: number | null;
  /** Precio anterior / tachado (`compareAtPrice` en Shopify), o null si no tiene oferta activa. */
  compareAtPrice: number | null;
}

export interface IShopifyPort {
  setInventoryQuantities(deltas: InventoryQuantityDelta[]): Promise<InventorySetResult>;
  /**
   * Lectura por lotes de `price` y `compareAtPrice` de variantes en Shopify Admin GraphQL
   * por los IDs de variante guardados en `variantMapping`. Solo lectura.
   */
  fetchVariantPrices(variantIds: string[]): Promise<ShopifyVariantPriceItem[]>;
  /**
   * Lectura por lotes de la cantidad publicada (`available`) en la ubicación configurada,
   * por cada artículo de inventario guardado en `variantMapping`. Solo lectura: es la línea
   * base contra la que se calcula el delta, para no asumir cero cuando no hay snapshot.
   * Devuelve una entrada por cada ID pedido; un artículo sin nivel en la ubicación vale 0.
   */
  fetchInventoryQuantities(inventoryItemIds: string[]): Promise<Map<string, number>>;
}

export const SHOPIFY_PORT = Symbol('IShopifyPort');
