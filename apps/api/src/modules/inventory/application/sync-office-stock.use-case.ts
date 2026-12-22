import { Inject, Injectable } from '@nestjs/common';
import { IErpPort, ERP_PORT } from '../../../shared/ports/erp.port';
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
 * Temporary drop simulated stock budget (2026-12-19 launch) while Samir finishes
 * loading real pants & jorts inventory in BSale.
 * Every non-failed sale since LAUNCH_SIMULATED_SINCE is permanently deducted from
 * the budget: remaining = max(0, budget - soldSinceLaunch), published = min(remaining, 3).
 * Once remaining hits 0, Shopify stays at 0 and NEVER refills.
 */
export const LAUNCH_SIMULATED_SINCE = new Date('2026-12-19T04:50:00.000Z');
export const LAUNCH_SIMULATED_BUDGET: ReadonlyMap<number, number> = new Map<number, number>([
  // #928 PANT WASHED PITCH (S, M, L)
  [1811, 8], [1812, 8], [1813, 8],
  // #929 PANT DEEPWOOD CAMO (S, M, L)
  [1814, 8], [1815, 8], [1816, 8],
  // #930 PANT GHOST CAMO (S, M, L)
  [1817, 8], [1818, 8], [1819, 8],
  // #931 JORT GHOST CAMO (S, M, L — agotado, forzado a 0 por solicitud de Samir 2026-12-21)
  [1820, 0], [1821, 0], [1822, 0],
  // #932 JORT WOODLANDS OUTLINE (S, M, L)
  [1823, 8], [1824, 8], [1825, 8],
  // #933 PANT DUSTWORN BLUE (S, M, L)
  [1826, 8], [1827, 8], [1828, 8],
  // #935 PANT ROGUE CAMO (S sold out = 0; M = 6; L = 5)
  [1832, 0], [1833, 6], [1834, 5],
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
  ) {}

  async execute(options: SyncStockOptions): Promise<SyncStockExecutionSummary> {
    const startTime = Date.now();
    const officeId = options.officeId ?? (Number(process.env.BSALE_OFFICE_ID) || 1);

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
