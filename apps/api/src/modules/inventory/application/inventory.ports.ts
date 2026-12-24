/**
 * Puertos de datos del módulo de inventario (G-04): los casos de uso solo
 * conocen estas interfaces; la infraestructura las implementa con Prisma y
 * con el puerto de Shopify (G-03: la aplicación no importa ORM ni
 * infraestructura).
 */

/** Snapshot persistido junto a un mapeo de variante (`inventory_snapshots`). */
export interface VariantSnapshotRow {
  bsaleOfficeAvailable: number;
  reservedUnfulfilledQty: number;
  effectiveTargetQty: number;
  shopifyPublishedQty: number;
  lastSyncedAt: Date | null;
}

/** Fila de `variantMapping` con snapshot y grupo compartido incluidos. */
export interface VariantMappingDetailRow {
  shopifyVariantId: string;
  shopifyProductId: string | null;
  shopifyInventoryItemId: string | null;
  shopifySku: string | null;
  bsaleSku: string | null;
  bsaleVariantId: number;
  productName: string;
  size: string;
  imageUrl: string | null;
  sharedGroupId: string | null;
  sharedGroup: { id: string; memberCount: number } | null;
  snapshot: VariantSnapshotRow | null;
}

/** Fila de `variantMapping` sin includes (precios e historial). */
export interface VariantMappingPriceRow {
  shopifyVariantId: string;
  shopifyProductId: string | null;
  bsaleSku: string | null;
  shopifySku: string | null;
  bsaleVariantId: number;
  productName: string;
  size: string;
}

/** Criterio de búsqueda por identificador ya parseado por el caso de uso. */
export interface HistoryMappingQuery {
  sku: string;
  variantId: string;
  numericVariantId: number | null;
}

export interface InventoryMappingReadPort {
  /** `GET snapshots`: búsqueda libre por nombre/sku con snapshot + grupo. */
  searchSnapshots(search?: string): Promise<VariantMappingDetailRow[]>;
  /** `GET prices`: búsqueda libre por nombre/sku sin includes. */
  searchPrices(search?: string): Promise<VariantMappingPriceRow[]>;
  /** `GET history`: igualdad exacta de sku/variante sin includes. */
  findForHistory(query: HistoryMappingQuery): Promise<VariantMappingPriceRow[]>;
  /** Ajustes/publicación: contains de sku/variante con snapshot + grupo. */
  findForResolution(query: HistoryMappingQuery): Promise<VariantMappingDetailRow[]>;
}

export const INVENTORY_MAPPING_READ_PORT = Symbol('InventoryMappingReadPort');

/** Columnas fuse_adjusted_* de un ajuste manual registrado en FUSE. */
export interface AdjustmentRecordInput {
  shopifyVariantId: string;
  quantity: number;
  previousQuantity: number;
  reason: string;
  by: string;
  at: Date;
}

/** Columnas fuse_publish_* de una publicación/despublicación registrada. */
export interface PublishRecordInput {
  shopifyVariantId: string;
  action: 'publish' | 'unpublish';
  targetQuantity: number;
  by: string;
  at: Date;
}

export interface InventorySnapshotWritePort {
  /** ALTER TABLE ADD-ONLY best-effort de las columnas fuse_* (una vez). */
  ensureFuseColumns(): Promise<void>;
  recordAdjustment(input: AdjustmentRecordInput): Promise<void>;
  recordPublish(input: PublishRecordInput): Promise<void>;
}

export const INVENTORY_SNAPSHOT_WRITE_PORT = Symbol('InventorySnapshotWritePort');

export interface ShopWriteResult {
  appliedToShop: boolean;
  reason?: string;
}

/**
 * Escritura de disponibilidad en la tienda: el adaptador resuelve si las
 * escrituras están habilitadas (entorno) y traduce fallos al motivo honesto.
 */
export interface ShopInventoryWritePort {
  trySetQuantity(inventoryItemId: string | null, quantity: number): Promise<ShopWriteResult>;
}

export const SHOP_INVENTORY_WRITE_PORT = Symbol('ShopInventoryWritePort');

/** Entrada de auditoría de acciones de stock (STOCK_*). */
export interface StockAuditEntry {
  userId?: string | null;
  actorRole: string;
  actionCode: string;
  targetRef: string;
  payloadDiff: Record<string, unknown>;
}

export interface StockAuditPort {
  /** La auditoría nunca debe tumbar la operación principal. */
  write(entry: StockAuditEntry): Promise<void>;
}

export const STOCK_AUDIT_PORT = Symbol('StockAuditPort');
