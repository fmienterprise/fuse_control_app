import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/**
 * INV-004 — «Cada escritura de un pedido queda consistente entre
 * orders_journal, orders y order_shipments: o se escriben juntas o no se
 * escribe nada.» Origen: regla de negocio / traspaso histórico F1.
 *
 * Lo que el árbol garantiza hoy (y este test pinna):
 *  1. TODA acción de flujo persiste a través del ÚNICO punto de escritura
 *     `writeTypedState` (directo o vía guide-persistence), nunca inline.
 *  2. `writeTypedState` comparte el MISMO mapa legacy→tipado que el backfill,
 *     la paridad y el contract-guard: no puede haber tres versiones de la verdad.
 *  3. El contract-guard existe como gate SQL de igualdad.
 * La atomicidad transaccional real (sin $transaction en writeTypedState) queda
 * como sospecha del informe: requiere BD (pg-int), no se prueba aquí.
 */
const API = fileURLToPath(new URL('../../apps/api', import.meta.url));
const FLOW_ACTIONS_DIR = path.join(API, 'src/modules/shipping/flow-actions');
const DUAL_WRITE = path.join(API, 'src/modules/sales/application/dual-write-orders.service.ts');

test('INV-004: cada flow-action persiste vía writeTypedState (directo o por guide-persistence)', () => {
  const files = readdirSync(FLOW_ACTIONS_DIR).filter((f) => f.endsWith('.flow-action.ts'));
  assert.ok(files.length >= 10, `se esperaban ≥10 flow-actions, hay ${files.length}`);
  const sinPuerto: string[] = [];
  for (const f of files) {
    const src = readFileSync(path.join(FLOW_ACTIONS_DIR, f), 'utf8');
    const pasaPorElPuerto = /writeTypedState/.test(src) || /from '\.\/guide-persistence'/.test(src);
    if (!pasaPorElPuerto) sinPuerto.push(f);
  }
  assert.deepEqual(
    sinPuerto,
    [],
    'INV-004 violada: flow-actions que escriben estado fuera de writeTypedState → ' +
      'orders/orders_shipments pueden divergir de orders_journal: ' + sinPuerto.join(', '),
  );
});

test('INV-004: backfill, paridad y escrituras usan el MISMO mapa legacy→tipado', () => {
  const dual = readFileSync(DUAL_WRITE, 'utf8');
  assert.match(dual, /export function mapLegacyRowToOrder/, 'falta el mapa compartido mapLegacyRowToOrder');
  assert.match(dual, /export function mapLegacyRowToShipment/, 'falta el mapa compartido mapLegacyRowToShipment');
  for (const script of ['backfill-orders-shipments.ts', 'verify-orders-parity.ts']) {
    const p = path.join(API, 'scripts', script);
    assert.ok(existsSync(p), `falta el script ${script}`);
    assert.match(
      readFileSync(p, 'utf8'),
      /from '\.\.\/src\/modules\/sales\/application\/dual-write-orders\.service'/,
      `${script} debe importar el mapa desde dual-write-orders.service (tres versiones de la verdad)`,
    );
  }
});

test('INV-004: existe el contract-guard SQL de igualdad journal↔tablas tipadas', () => {
  const contract = readFileSync(
    path.join(API, 'src/modules/sales/application/orders-journal-contract.ts'),
    'utf8',
  );
  assert.match(contract, /export function generateContractGuardSql\(/, 'falta generateContractGuardSql');
  const dual = readFileSync(DUAL_WRITE, 'utf8');
  assert.match(
    dual,
    /generateContractGuardSql,\s*\} from '\.\/orders-journal-contract';/,
    'dual-write-orders.service debe re-exportar el contract-guard (única puerta del módulo)',
  );
  const guardSpec = path.join(API, 'scripts/contract-guard.spec.ts');
  assert.ok(existsSync(guardSpec), 'falta scripts/contract-guard.spec.ts (gate del contrato)');
});
