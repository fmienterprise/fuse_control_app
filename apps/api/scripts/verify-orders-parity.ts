/**
 * Fase 2 (T4) — PARIDAD: prueba de pérdida CERO entre `orders_journal`
 * (legado) y `orders` + `order_shipments` (modelo nuevo).
 *
 * Compara CAMPO POR CAMPO (y clave JSONB por clave JSONB) cada fila legada
 * contra lo almacenado usando el MISMO mapa §4.2 del backfill y del
 * dual-write. Cualquier discrepancia → salida NO-cero:
 *   · fila legada sin `orders`                     → missing-order
 *   · fila con logística sin `order_shipments`     → missing-shipment
 *   · fila nueva sin contraparte legada            → orphan-order / orphan-shipment
 *   · valor distinto en cualquier campo            → mismatch (valor legado + valor nuevo)
 * Exclusiones documentadas (NUNCA son discrepancia): pedidos sin datos de
 * logística (POS doc 10 / recojo) y documentos courier aún en legacy
 * (data:/URL) sin referencia `shipping-docs/`.
 *
 * Uso: pnpm exec ts-node scripts/verify-orders-parity.ts   (exit 1 si hay diff)
 */
import { PrismaClient } from '@prisma/client';
import {
  DualWriteDb,
  compareLegacyToStored,
  loadLegacyOrderRows,
} from '../src/modules/sales/application/dual-write-orders.service';

export interface ParityFieldRow {
  field: string;
  compared: number;
  mismatches: number;
  excluded: number;
  missing: number;
}

export interface ParityMismatch {
  orderNumber: string;
  salesId: string;
  field: string;
  legacy: unknown;
  stored: unknown;
  reason?: string;
}

export interface ParityExclusion {
  field: string;
  reason: string;
  rows: number;
}

export interface ParityIssue {
  issue: 'missing-order' | 'missing-shipment' | 'orphan-order' | 'orphan-shipment';
  orderNumber?: string;
  salesId?: string;
}

export interface ParityTotals {
  legacyRows: number;
  orderRows: number;
  shipmentRows: number;
  compared: number;
  mismatches: number;
  excluded: number;
  missing: number;
  issues: number;
}

export interface ParityOutcome {
  ok: boolean;
  fields: ParityFieldRow[];
  mismatches: ParityMismatch[];
  excluded: ParityExclusion[];
  rowIssues: ParityIssue[];
  totals: ParityTotals;
}

export interface ParityDeps {
  db: DualWriteDb;
}

function fieldRow(map: Map<string, ParityFieldRow>, field: string): ParityFieldRow {
  let row = map.get(field);
  if (!row) {
    row = { field, compared: 0, mismatches: 0, excluded: 0, missing: 0 };
    map.set(field, row);
  }
  return row;
}

export async function runOrdersParity(deps: ParityDeps): Promise<ParityOutcome> {
  const { db } = deps;
  const legacyRows = await loadLegacyOrderRows(db);
  const orders = await db.order.findMany();
  const shipments = await db.orderShipment.findMany();

  const orderBySalesId = new Map(orders.map((o: any) => [o.salesId, o]));
  const shipmentsByOrderId = new Map(shipments.map((s: any) => [s.orderId, s]));
  const orderIds = new Set(orders.map((o: any) => o.id));
  const legacySalesIds = new Set(legacyRows.map((r: any) => r.salesId));
  const matchedOrderIds = new Set<string>();

  const fieldMap = new Map<string, ParityFieldRow>();
  const mismatches: ParityMismatch[] = [];
  const exclusionCounts = new Map<string, ParityExclusion>();
  const rowIssues: ParityIssue[] = [];
  let compared = 0;
  let excludedTotal = 0;
  let missingTotal = 0;

  for (const row of legacyRows) {
    const storedOrder = orderBySalesId.get(row.salesId) ?? null;
    const storedShipment = storedOrder
      ? (shipmentsByOrderId.get(storedOrder.id) ?? null)
      : null;
    let missingShipment = false;
    if (!storedOrder) {
      rowIssues.push({ issue: 'missing-order', orderNumber: row.orderNumber, salesId: row.salesId });
    } else {
      matchedOrderIds.add(storedOrder.id);
    }

    for (const c of compareLegacyToStored(row, storedOrder, storedShipment)) {
      const fr = fieldRow(fieldMap, c.field);
      if (c.status === 'match') {
        fr.compared += 1;
        compared += 1;
      } else if (c.status === 'mismatch') {
        fr.mismatches += 1;
        mismatches.push({
          orderNumber: row.orderNumber,
          salesId: row.salesId,
          field: c.field,
          legacy: c.legacy,
          stored: c.stored,
          ...(c.reason ? { reason: c.reason } : {}),
        });
      } else if (c.status === 'excluded') {
        fr.excluded += 1;
        excludedTotal += 1;
        const reason = c.reason ?? 'no aplica';
        const key = c.field + ' ' + reason;
        const entry = exclusionCounts.get(key);
        if (entry) entry.rows += 1;
        else exclusionCounts.set(key, { field: c.field, reason, rows: 1 });
      } else {
        // 'missing': la fila satellite no existe (la orden ya se reportó).
        fr.missing += 1;
        missingTotal += 1;
        if (storedOrder) missingShipment = true;
      }
    }
    if (missingShipment) {
      rowIssues.push({ issue: 'missing-shipment', orderNumber: row.orderNumber, salesId: row.salesId });
    }
  }

  for (const order of orders) {
    if (!legacySalesIds.has(order.salesId)) {
      rowIssues.push({ issue: 'orphan-order', orderNumber: order.orderNumber, salesId: order.salesId });
    }
  }
  for (const shipment of shipments) {
    if (!orderIds.has(shipment.orderId) || !matchedOrderIds.has(shipment.orderId)) {
      rowIssues.push({ issue: 'orphan-shipment' });
    }
  }

  const totals: ParityTotals = {
    legacyRows: legacyRows.length,
    orderRows: orders.length,
    shipmentRows: shipments.length,
    compared,
    mismatches: mismatches.length,
    excluded: excludedTotal,
    missing: missingTotal,
    issues: rowIssues.length,
  };

  return {
    ok: mismatches.length === 0 && rowIssues.length === 0,
    fields: Array.from(fieldMap.values()).sort((a, b) => a.field.localeCompare(b.field)),
    mismatches,
    excluded: Array.from(exclusionCounts.values()).sort((a, b) => a.field.localeCompare(b.field)),
    rowIssues,
    totals,
  };
}

function printOutcome(outcome: ParityOutcome): void {
  const header = ['campo'.padEnd(46), 'comparados', 'mismatch', 'excluidos', 'faltantes'].join('  ');
  console.log(header);
  console.log('-'.repeat(header.length));
  for (const f of outcome.fields) {
    console.log(
      [
        f.field.padEnd(46),
        String(f.compared).padStart(10),
        String(f.mismatches).padStart(8),
        String(f.excluded).padStart(9),
        String(f.missing).padStart(9),
      ].join('  '),
    );
  }
  for (const m of outcome.mismatches) {
    console.log(
      JSON.stringify({
        type: 'mismatch',
        orderNumber: m.orderNumber,
        salesId: m.salesId,
        field: m.field,
        legacy: m.legacy,
        stored: m.stored,
        ...(m.reason ? { reason: m.reason } : {}),
      }),
    );
  }
  for (const issue of outcome.rowIssues) {
    console.log(JSON.stringify({ type: 'row-issue', ...issue }));
  }
  for (const e of outcome.excluded) {
    console.log(JSON.stringify({ type: 'excluded', field: e.field, reason: e.reason, rows: e.rows }));
  }
  console.log(JSON.stringify({ totals: outcome.totals }));
  console.log(outcome.ok ? 'PARITY_OK — 0 discrepancias' : 'PARITY_FAILED — hay discrepancias');
}

async function main(): Promise<void> {
  const db = new PrismaClient() as unknown as DualWriteDb;
  try {
    const outcome = await runOrdersParity({ db });
    printOutcome(outcome);
    if (!outcome.ok) process.exitCode = 1;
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
