import { Inject, Injectable } from '@nestjs/common';
import { IErpPort, ERP_PORT } from '../../../shared/ports/erp.port';
import {
  IStockSyncConfigPort,
  STOCK_SYNC_CONFIG_PORT,
} from '../../../shared/ports/stock-sync-config.port';
import { IShopifyPort, SHOPIFY_PORT } from '../../../shared/ports/shopify.port';
import { EffectiveStockPolicy, COMMERCIAL_STOCK_CAP } from '../domain/effective-stock-policy';
import { DeltaCalculator, VariantStockComparison } from '../domain/delta-calculator';

export interface MappingItem {
  shopifyVariantId: string;
  /** ID del InventoryItem de Shopify; distinto del id de variante y objetivo real del stock. */
  shopifyInventoryItemId: string | null;
  bsaleVariantId: number;
  sharedGroup?: {
    groupId: string;
    totalPhysicalAvailable: number;
    totalSharedMembers: number;
    allocatedCap: number;
  } | null;
}

export interface SyncStockRepositories {
  getMappingsWithGroups(): Promise<MappingItem[]>;
  getUnfulfilledPaidReservations(): Promise<Map<number, number>>;
  getLaunchSalesSince?(since: Date, bsaleVariantIds: number[]): Promise<Map<number, number>>;
  saveSnapshots(
    snapshots: Array<{
      shopifyVariantId: string;
      bsaleAvailable: number;
      reservedPending: number;
      effectiveTarget: number;
      shopifyPublished: number;
    }>,
  ): Promise<void>;
}

export const SYNC_STOCK_REPOSITORIES = Symbol('SyncStockRepositories');

/**
 * Simulated stock caps for the 2 denim jeans still pending BSale inventory load
 * (physical count from Samir's area on 2026-12-23 15:22 Lima = 20:22 UTC).
 * Camo pants & jorts (Deepwood, Ghost, Rogue, Woodlands Outline, Jort Ghost)
 * were graduated to automatic BSale Office 3 sync on 2026-12-23.
 * Every non-failed sale since LAUNCH_SIMULATED_SINCE is permanently deducted from
 * the cap: remaining = max(0, budget - soldSince), published = min(remaining, 3).
 * Once remaining hits 0, Shopify stays at 0 and NEVER refills.
 */
export const LAUNCH_SIMULATED_SINCE = new Date('2026-12-23T20:22:00.000Z');
export const LAUNCH_SIMULATED_BUDGET: ReadonlyMap<number, number> = new Map<number, number>([
  // #928 PANT WASHED PITCH — Pantalón Jean Negro (S=19, M=18, L=14)
  [1811, 19], [1812, 18], [1813, 14],
  // #933 PANT DUSTWORN BLUE — Pantalón Jean Azul (S=21, M=17, L=14)
  [1826, 21], [1827, 17], [1828, 14],
]);

export interface SyncStockOptions {
  mode: 'shadow' | 'live';
  officeId?: number; // default: 3 (Lima Norte)
}

export interface SyncStockExecutionSummary {
  mode: 'shadow' | 'live';
  /** Oficina de BSale efectivamente consultada (la que resuelve BSALE_OFFICE_ID). */
  officeId: number;
  totalEvaluated: number;
  deltasCount: number;
  omittedCount: number;
  liveWritesExecuted: number;
  executionTimeMs: number;
}

@Injectable()
export class SyncOfficeStockUseCase {
  constructor(
    @Inject(ERP_PORT)
    private readonly erpPort: IErpPort,
    @Inject(SHOPIFY_PORT)
    private readonly shopifyPort: IShopifyPort,
    @Inject(SYNC_STOCK_REPOSITORIES)
    private readonly repos: SyncStockRepositories,
    private readonly effectiveStockPolicy: EffectiveStockPolicy,
    private readonly deltaCalculator: DeltaCalculator,
    /** Configuración del ciclo (BSALE_OFFICE_ID) resuelta fuera de la aplicación (G-07). */
    @Inject(STOCK_SYNC_CONFIG_PORT)
    private readonly config: IStockSyncConfigPort,
  ) {}

  async execute(options: SyncStockOptions): Promise<SyncStockExecutionSummary> {
    const startTime = Date.now();
    const officeId = options.officeId ?? this.config.getOfficeId();

    // 1. Leer existencias disponibles de BSale en la oficina configurada
    const erpStocks = await this.erpPort.fetchOfficeStocks(officeId);
    const erpStockMap = new Map<number, number>();
    for (const item of erpStocks) {
      erpStockMap.set(Number(item.variantId), Number(item.quantityAvailable));
    }

    // 2. Obtener mapeos, reservas de órdenes pagadas y cantidades publicadas en Shopify.
    //    La línea base se lee de Shopify, no de la tabla de snapshots: una tabla vacía
    //    haría creer que todo está publicado en cero y las variantes agotadas nunca se
    //    corregirían. Si la lectura falla, el ciclo aborta (no se asume cero).
    const mappings = await this.repos.getMappingsWithGroups();

    // Sin id de inventario no se puede medir ni escribir: abortar es más honesto
    // que comparar contra cero y reportar un ciclo "sano".
    const withoutInventoryItemId = mappings.filter((m) => !m.shopifyInventoryItemId);
    if (withoutInventoryItemId.length > 0) {
      const sample = withoutInventoryItemId
        .slice(0, 5)
        .map((m) => m.shopifyVariantId)
        .join(', ');
      throw new Error(
        `MAPPING_WITHOUT_INVENTORY_ITEM_ID: ${withoutInventoryItemId.length} de ${mappings.length} mapeos sin shopifyInventoryItemId (ej. ${sample}). Ejecuta el backfill antes de sincronizar.`,
      );
    }

    const inventoryItemIdByVariant = new Map<string, string>(
      mappings.map((m) => [m.shopifyVariantId, m.shopifyInventoryItemId as string]),
    );

    const [unfulfilledReservations, publishedQuantities, launchSalesSince] = await Promise.all([
      this.repos.getUnfulfilledPaidReservations(),
      this.shopifyPort.fetchInventoryQuantities([...inventoryItemIdByVariant.values()]),
      this.repos.getLaunchSalesSince
        ? this.repos.getLaunchSalesSince(
            LAUNCH_SIMULATED_SINCE,
            Array.from(LAUNCH_SIMULATED_BUDGET.keys()),
          )
        : Promise.resolve(new Map<number, number>()),
    ]);

    // 3. Evaluar cada variante a través de EffectiveStockPolicy
    const comparisons: VariantStockComparison[] = [];
    const calculatedRecords: Array<{
      shopifyVariantId: string;
      bsaleAvailable: number;
      reservedPending: number;
      effectiveTarget: number;
      shopifyPublished: number;
    }> = [];

    for (const mapping of mappings) {
      const bsaleVariantId = Number(mapping.bsaleVariantId);
      const isMappedToBsale = Number.isFinite(bsaleVariantId) && bsaleVariantId > 0;
      const bsaleAvailable = isMappedToBsale ? (erpStockMap.get(bsaleVariantId) ?? 0) : 0;
      const reservedPending = isMappedToBsale
        ? (unfulfilledReservations.get(bsaleVariantId) ?? 0)
        : 0;

      const lastPublishedStock =
        publishedQuantities.get(mapping.shopifyInventoryItemId as string) ?? 0;

      if (!isMappedToBsale) {
        // Variante sin homologar en BSale (bsaleVariantId <= 0): se guarda el snapshot
        // para visibilidad en el panel, pero JAMÁS se genera delta hacia Shopify porque
        // FUSE desconoce su stock físico real y sobreescribiría la tienda con 0.
        calculatedRecords.push({
          shopifyVariantId: mapping.shopifyVariantId,
          bsaleAvailable: 0,
          reservedPending: 0,
          effectiveTarget: lastPublishedStock,
          shopifyPublished: lastPublishedStock,
        });
        continue;
      }

      const policyResult = this.effectiveStockPolicy.calculate({
        shopifyVariantId: mapping.shopifyVariantId,
        bsaleVariantId: mapping.bsaleVariantId,
        bsaleOfficeAvailable: bsaleAvailable,
        unfulfilledPaidOrdersQty: reservedPending,
        sharedGroup: mapping.sharedGroup ?? undefined,
      });

      const simulatedBudget = LAUNCH_SIMULATED_BUDGET.get(bsaleVariantId);
      const targetShopifyStock =
        simulatedBudget !== undefined
          ? Math.min(
              Math.max(0, simulatedBudget - (launchSalesSince.get(bsaleVariantId) ?? 0)),
              COMMERCIAL_STOCK_CAP,
            )
          : policyResult.targetShopifyStock;

      comparisons.push({
        shopifyVariantId: mapping.shopifyVariantId,
        bsaleVariantId: mapping.bsaleVariantId,
        targetShopifyStock,
        lastPublishedStock,
      });

      calculatedRecords.push({
        shopifyVariantId: mapping.shopifyVariantId,
        bsaleAvailable,
        reservedPending,
        effectiveTarget: targetShopifyStock,
        shopifyPublished: lastPublishedStock,
      });
    }

    // 4. Calcular deltas
    const deltaResult = this.deltaCalculator.filterBatchDeltas(comparisons);
    let liveWritesExecuted = 0;

    // 5. Ejecutar escrituras si el modo es LIVE
    if (options.mode === 'live' && deltaResult.deltas.length > 0) {
      const deltasPayload = deltaResult.deltas.map((d) => {
        const inventoryItemId = inventoryItemIdByVariant.get(d.shopifyVariantId);
        if (!inventoryItemId) {
          throw new Error(`MAPPING_WITHOUT_INVENTORY_ITEM_ID: variante ${d.shopifyVariantId}`);
        }
        return { inventoryItemId, quantity: d.newQuantity };
      });
      const setResult = await this.shopifyPort.setInventoryQuantities(deltasPayload);
      liveWritesExecuted = setResult.updatedCount;
    }

    // 6. Persistir el snapshot en TODOS los modos: es el rastro de auditoría del ciclo.
    //    Solo se registra como publicado el objetivo si la escritura se aplicó de verdad.
    const allWritesApplied =
      options.mode === 'live' &&
      deltaResult.deltas.length > 0 &&
      liveWritesExecuted === deltaResult.deltas.length;

    await this.repos.saveSnapshots(
      calculatedRecords.map((record) => ({
        ...record,
        shopifyPublished: allWritesApplied ? record.effectiveTarget : record.shopifyPublished,
      })),
    );

    const executionTimeMs = Date.now() - startTime;

    return {
      mode: options.mode,
      officeId,
      totalEvaluated: deltaResult.totalEvaluated,
      deltasCount: deltaResult.deltas.length,
      omittedCount: deltaResult.omittedCount,
      liveWritesExecuted,
      executionTimeMs,
    };
  }
}
