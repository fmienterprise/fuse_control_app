import { CampaignStatus } from '@fuse/shared-types';
import { CampaignItemDraft } from '../domain/promotions-engine';

/**
 * Decimal de Prisma: en runtime es un `Prisma.Decimal` (Decimal.js) que el
 * JSON serializa como texto; el puerto solo exige que sea representable.
 */
export type DecimalValue = string | number | { toString(): string };

/**
 * Fila de `variant_mappings` con los campos que consume la homologación de
 * SKUs y el ensamblado de mutaciones (shape del `include` original).
 */
export interface VariantMappingRecord {
  id: string;
  bsaleSku: string;
  shopifySku?: string | null;
  shopifyVariantId: string;
}

/** Item de `campaigns.items` con su `variant_mapping` incluido. */
export interface CampaignItemRecord {
  id: string;
  campaignId: string;
  variantMappingId: string;
  originalPricePen: DecimalValue;
  salePricePen: DecimalValue;
  originalCompareAtPen: DecimalValue | null;
  appliedAt: Date | null;
  restoredAt: Date | null;
  variantMapping: VariantMappingRecord;
}

/**
 * Campaña con items: shape exacto del `include: { items: { include: {
 * variantMapping } } }` que la infraestructura ejecuta. `status` es el
 * literal que devuelve Prisma (`SCHEDULED|…|ROLLED_BACK`) y se refleja sin
 * cambios en la respuesta JSON.
 */
export interface CampaignRecord {
  id: string;
  name: string;
  startAt: Date;
  endAt: Date;
  status: string;
  createdBy: string;
  createdAt: Date;
  items: CampaignItemRecord[];
}

/** Snapshot de una campaña recién creada: solo lo que el payload usa. */
export interface CreatedCampaignRecord {
  id: string;
  name: string;
  createdBy: string;
}

/** Datos de creación de campaña + snapshot de items (`POST campaigns/upload`). */
export interface CreateCampaignInput {
  name: string;
  startAt: Date;
  endAt: Date;
  status: CampaignStatus;
  createdBy: string;
  items: CampaignItemDraft[];
}

/**
 * Resultado de una transición de estado de campaña: lo arma el
 * `PromotionScheduler` (módulo en pausa: solo registro en PostgreSQL).
 */
export interface CampaignTransitionResult {
  campaignId: string;
  status: CampaignStatus;
  variantsCount: number;
  appliedInStore: false;
  storeSyncStatus: 'PAUSED_NOT_APPLIED';
  reason: string;
}

/**
 * Puerto de acceso a los datos de campañas (G-03): lo implementa
 * `infrastructure/prisma-campaigns.repository.ts` con las consultas que
 * antes vivían directamente en el controlador (G-04).
 */
export interface CampaignsRepositoryPort {
  findManyWithItems(): Promise<CampaignRecord[]>;
  findByIdWithItems(id: string): Promise<CampaignRecord | null>;
  findVariantMappingsBySkus(skus: string[]): Promise<VariantMappingRecord[]>;
  createCampaignWithItems(
    input: CreateCampaignInput,
  ): Promise<CreatedCampaignRecord>;
}

export const CAMPAIGNS_REPOSITORY_PORT = Symbol('CampaignsRepositoryPort');

/**
 * Puerto de transiciones de campaña: lo implementa el `PromotionScheduler`,
 * que es quien ya posee esa orquestación (cron, payload de Shopify y
 * actualización de estado); los casos de uso solo la invocan.
 */
export interface CampaignTransitionPort {
  activateCampaign(campaign: CampaignRecord): Promise<CampaignTransitionResult>;
  rollbackCampaign(
    campaign: CampaignRecord,
    triggerReason?: string,
  ): Promise<CampaignTransitionResult>;
}

export const CAMPAIGN_TRANSITION_PORT = Symbol('CampaignTransitionPort');
