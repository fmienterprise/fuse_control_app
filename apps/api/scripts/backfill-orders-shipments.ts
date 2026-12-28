/**
 * Fase 2 (T4) — BACKFILL idempotente `orders_journal` → `orders` + `order_shipments`.
 *
 * · `--dry-run` (DEFAULT): SOLO SELECT — imprime el plan completo por fila
 *   (order/shipment + motivo de exclusión) y los totales, sin escribir nada.
 * · `--apply`: escribe en lotes transaccionales (default 50 filas) con upsert
 *   por `sales_id`/`order_id` → re-corrida = 0 cambios (jamás duplica).
 * · El legado NUNCA se modifica: solo se lee. Cada fila se reporta con su
 *   acción (created/updated/skipped/excluded+motivo/error) y los totales.
 * · Usa el MISMO mapa §4.2 que el dual-write y el script de paridad
 *   (`dual-write-orders.service.ts`): backfill y espejo no pueden divergir.
 *
 * Uso:
 *   pnpm exec ts-node scripts/backfill-orders-shipments.ts            # dry-run
 *   pnpm exec ts-node scripts/backfill-orders-shipments.ts --apply    # aplica
 */
import { PrismaClient } from '@prisma/client';
import {
  DualWriteDb,
  compareLegacyToStored,
  loadLegacyOrderRows,
  mapLegacyRowToOrder,
  mapLegacyRowToShipment,
  newUuid,
  shipmentExclusionReason,
} from '../src/modules/sales/application/dual-write-orders.service';

export type BackfillAction =
  | 'created'
  | 'updated'
  | 'skipped'
  | 'cleared'
  | 'excluded'
  | 'error'
  | 'would-create'
  | 'would-update'
  | 'would-clear';

export interface BackfillRowReport {
  legacyId: string;
  orderNumber: string;
  salesId: string;
  order: BackfillAction;
  shipment: BackfillAction;
  shipmentReason?: string;
  error?: string;
}

export interface BackfillSummary {
  mode: 'dry-run' | 'apply';
  legacyRows: number;
  ordersCreated: number;
  ordersUpdated: number;
  ordersSkipped: number;
  ordersErrors: number;
  shipmentsCreated: number;
  shipmentsUpdated: number;
  shipmentsSkipped: number;
  shipmentsCleared: number;
  shipmentsExcluded: number;
  shipmentsErrors: number;
  excludedReasons: Record<string, number>;
  /** Operaciones de escritura ejecutadas (0 en dry-run). */
  writes: number;
  errors: number;
}

export interface BackfillOutcome {
  rows: BackfillRowReport[];
  summary: BackfillSummary;
}

export interface BackfillDeps {
  db: DualWriteDb;
  apply?: boolean;
  batchSize?: number;
}

const isDiffStatus = (status: string): boolean => status === 'mismatch' || status === 'missing';

function newSummary(mode: 'dry-run' | 'apply', legacyRows: number): BackfillSummary {
  return {
    mode,
    legacyRows,
    ordersCreated: 0,
    ordersUpdated: 0,
    ordersSkipped: 0,
    ordersErrors: 0,
    shipmentsCreated: 0,
    shipmentsUpdated: 0,
    shipmentsSkipped: 0,
    shipmentsCleared: 0,
    shipmentsExcluded: 0,
    shipmentsErrors: 0,
    excludedReasons: {},
    writes: 0,
    errors: 0,
  };
}

function tally(summary: BackfillSummary, report: BackfillRowReport): void {
  // En dry-run las acciones «would-*" cuentan el plan en los mismos contadores.
  if (report.order === 'created' || report.order === 'would-create') summary.ordersCreated += 1;
  else if (report.order === 'updated' || report.order === 'would-update') summary.ordersUpdated += 1;
  else if (report.order === 'skipped') summary.ordersSkipped += 1;

  if (report.shipment === 'created' || report.shipment === 'would-create') {
    summary.shipmentsCreated += 1;
  } else if (report.shipment === 'updated' || report.shipment === 'would-update') {
    summary.shipmentsUpdated += 1;
  } else if (report.shipment === 'skipped') summary.shipmentsSkipped += 1;
  else if (report.shipment === 'cleared' || report.shipment === 'would-clear') {
    summary.shipmentsCleared += 1;
  } else if (report.shipment === 'excluded') {
    summary.shipmentsExcluded += 1;
    const reason = report.shipmentReason ?? 'sin datos de logística';
    summary.excludedReasons[reason] = (summary.excludedReasons[reason] ?? 0) + 1;
  }
}

async function fixupTimestamps(
  db: DualWriteDb,
  table: 'orders' | 'order_shipments',
  id: string,
  data: { createdAt: Date; updatedAt: Date },
): Promise<void> {
  if (table === 'orders') {
    await db.$executeRaw`UPDATE orders SET created_at = ${data.createdAt}, updated_at = ${data.updatedAt} WHERE id = ${id}::uuid`;
  } else {
    await db.$executeRaw`UPDATE order_shipments SET created_at = ${data.createdAt}, updated_at = ${data.updatedAt} WHERE id = ${id}::uuid`;
  }
}

/** Planifica (SELECT) y, si `apply`, escribe una fila. Nunca toca el legado. */
async function processRow(
  db: DualWriteDb,
  row: any,
  apply: boolean,
  summary: BackfillSummary,
): Promise<BackfillRowReport> {
  const report: BackfillRowReport = {
    legacyId: row.id,
    orderNumber: row.orderNumber,
    salesId: row.salesId,
    order: 'skipped',
    shipment: 'skipped',
  };
  let stage: 'plan' | 'order' | 'shipment' = 'plan';
  try {
    const existingOrder = await db.order.findUnique({ where: { salesId: row.salesId } });
    const existingShipment = existingOrder
      ? await db.orderShipment.findUnique({ where: { orderId: existingOrder.id } })
      : null;
    const comparisons = compareLegacyToStored(row, existingOrder, existingShipment);
    const orderDiffers = comparisons.some(
      (c) => c.field.startsWith('orders.') && isDiffStatus(c.status),
    );
    const shipmentDiffers = comparisons.some(
      (c) => c.field.startsWith('order_shipments.') && isDiffStatus(c.status),
    );
    const expectedShipment = mapLegacyRowToShipment(row);

    if (!existingOrder) report.order = apply ? 'created' : 'would-create';
    else if (orderDiffers) report.order = apply ? 'updated' : 'would-update';
    else report.order = 'skipped';

    if (!expectedShipment) {
      const reason = shipmentExclusionReason(row) ?? undefined;
      if (reason) report.shipmentReason = reason;
      if (existingShipment) report.shipment = apply ? 'cleared' : 'would-clear';
      else report.shipment = 'excluded';
    } else if (!existingShipment) report.shipment = apply ? 'created' : 'would-create';
    else if (shipmentDiffers) report.shipment = apply ? 'updated' : 'would-update';
    else report.shipment = 'skipped';

    if (!apply) return report;

    const orderId = existingOrder?.id ?? newUuid();
    if (report.order === 'created' || report.order === 'updated') {
      stage = 'order';
      const data = mapLegacyRowToOrder(row);
      await db.order.upsert({
        where: { salesId: row.salesId },
        create: { id: orderId, ...data },
        update: { ...data },
      });
      await fixupTimestamps(db, 'orders', orderId, data);
      summary.writes += 2;
    }
    if (report.shipment === 'created' || report.shipment === 'updated') {
      stage = 'shipment';
      const data = mapLegacyRowToShipment(row)!;
      await db.orderShipment.upsert({
        where: { orderId },
        create: { id: newUuid(), orderId, ...data },
        update: { ...data },
      });
      await fixupTimestamps(db, 'order_shipments', orderId, data);
      summary.writes += 2;
    } else if (report.shipment === 'cleared') {
      stage = 'shipment';
      await db.orderShipment.delete({ where: { orderId } });
      summary.writes += 1;
    }
    return report;
  } catch (err: any) {
    const message = String(err?.message ?? err);
    report.error = message;
    summary.errors += 1;
    if (stage === 'order') {
      report.order = 'error';
      summary.ordersErrors += 1;
    } else if (stage === 'shipment') {
      report.shipment = 'error';
      summary.shipmentsErrors += 1;
    } else {
      report.order = 'error';
      report.shipment = 'error';
      summary.ordersErrors += 1;
    }
    return report;
  }
}

/**
 * Backfill completo. Dry-run = SELECT-only (findUnique/findMany + SELECT del
 * legado). Apply = lotes de `batchSize` dentro de `$transaction` cuando el
 * cliente lo ofrece; errores por fila NO detienen el lote.
 */
export async function runOrdersBackfill(deps: BackfillDeps): Promise<BackfillOutcome> {
  const apply = deps.apply === true;
  const batchSize = deps.batchSize ?? 50;
  const legacyRows = await loadLegacyOrderRows(deps.db);
  const summary = newSummary(apply ? 'apply' : 'dry-run', legacyRows.length);
  const rows: BackfillRowReport[] = [];

  for (let i = 0; i < legacyRows.length; i += batchSize) {
    const chunk = legacyRows.slice(i, i + batchSize);
    if (apply && typeof deps.db.$transaction === 'function') {
      await deps.db.$transaction(async (tx: DualWriteDb) => {
        for (const row of chunk) {
          const report = await processRow(tx, row, true, summary);
          tally(summary, report);
          rows.push(report);
        }
      });
    } else {
      for (const row of chunk) {
        const report = await processRow(deps.db, row, apply, summary);
        tally(summary, report);
        rows.push(report);
      }
    }
  }
  return { rows, summary };
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const db = new PrismaClient() as unknown as DualWriteDb;
  try {
    const outcome = await runOrdersBackfill({ db, apply });
    for (const row of outcome.rows) {
      console.log(JSON.stringify(row));
    }
    console.log(JSON.stringify({ totals: outcome.summary }));
    if (outcome.summary.errors > 0) process.exitCode = 1;
  } finally {
    await (db as any).$disconnect?.();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
