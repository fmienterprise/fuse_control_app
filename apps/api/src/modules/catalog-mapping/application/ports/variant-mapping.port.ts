import { MatchStatus } from '@fuse/shared-types';

/**
 * Puerto de lectura/escritura de `variant_mappings` (G-03): la capa de
 * aplicación no conoce Prisma ni su sintaxis de consulta; la infraestructura
 * implementa este puerto.
 */

/** Filtro del listado ya interpretado (sin sintaxis ORM). */
export interface MappingListFilter {
  /** true → solo variantes sin código en la web (status=MISSING_SKU). */
  missingShopifySku?: boolean;
  /** Estado exacto a filtrar (status distinto de ALL/MISSING_SKU). */
  matchStatus?: MatchStatus;
  /** Búsqueda libre insensible a mayúsculas (nombre, SKU BSale, SKU web). */
  search?: string;
}

/** Contadores globales del listado (payload de GET /catalog-mappings). */
export interface MappingMetrics {
  total: number;
  confirmed: number;
  autoSku: number;
  reviewReq: number;
  missingSku: number;
}

/** Fila de `variant_mappings` con los campos que consume la aplicación. */
export interface VariantMappingRecord {
  id?: string;
  shopifyVariantId: string;
  shopifyProductId?: string | null;
  shopifyInventoryItemId?: string | null;
  shopifySku?: string | null;
  bsaleProductId: number;
  bsaleVariantId: number;
  bsaleSku: string;
  productName: string;
  size: string;
  imageUrl?: string | null;
  matchStatus: MatchStatus;
  verifiedAt?: Date | string | null;
  sharedGroupId?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
  /** Solo se incluye en el listado (include sharedGroup). */
  sharedGroup?: unknown;
}

/** Valores de escritura de un mapeo. */
export interface VariantMappingUpsertValues {
  shopifyProductId?: string | null;
  shopifyInventoryItemId?: string | null;
  shopifySku?: string | null;
  bsaleProductId: number;
  bsaleVariantId: number;
  bsaleSku: string;
  productName: string;
  size: string;
  imageUrl?: string | null;
  matchStatus: MatchStatus;
  verifiedAt?: Date | string | null;
}

/**
 * Upsert por `shopifyVariantId` (único en la tabla): `update` fusiona sobre la
 * fila existente y `create` la da de alta (la infraestructura agrega la clave
 * al create).
 */
export interface VariantMappingUpsertInput {
  shopifyVariantId: string;
  update: VariantMappingUpsertValues;
  create: VariantMappingUpsertValues;
}

export interface VariantMappingRepositoryPort {
  /** Filas que cumplen el filtro, ordenadas por nombre de producto. */
  findManyByFilter(filter: MappingListFilter): Promise<VariantMappingRecord[]>;
  /** Contadores globales del listado en una sola pasada. */
  countMetrics(): Promise<MappingMetrics>;
  /** Filas ordenadas por nombre para el reporte CSV. */
  findAllOrderedByProductName(): Promise<VariantMappingRecord[]>;
  /** Todas las filas (sincronización con catálogo real). */
  findAll(): Promise<VariantMappingRecord[]>;
  upsertByShopifyVariantId(input: VariantMappingUpsertInput): Promise<unknown>;
}

export const VARIANT_MAPPING_REPOSITORY_PORT = Symbol('VariantMappingRepositoryPort');
