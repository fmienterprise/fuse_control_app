import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * INV-005 — «Una venta cobrada en Shopify entra al sistema exactamente una
 * vez, aunque el webhook llegue dos veces.» Origen: regla de negocio/webhooks.
 *
 * Lo que el árbol garantiza: la ingesta corta con findByShopifyOrderId ANTES
 * de cualquier insert, y ambas tablas tienen shopifyOrderId @unique (el motor
 * de BD es la última línea de defensa ante una carrera de doble webhook).
 * La carrera concurrente webhook+webhook queda como sospecha del informe
 * (requiere BD).
 */
const INGEST = fileURLToPath(
  new URL(
    '../../apps/api/src/modules/sales/application/use-cases/ingest-paid-order.use-case.ts',
    import.meta.url,
  ),
);
const SCHEMA = fileURLToPath(new URL('../../prisma/schema.prisma', import.meta.url));

test('INV-005: la ingesta consulta el pedido existente ANTES de insertar (idempotencia)', () => {
  const src = readFileSync(INGEST, 'utf8');
  const iCheck = src.indexOf('await this.repo.findByShopifyOrderId(');
  const iInsert = src.indexOf('await this.repo.createOrderWithLines(');
  assert.notEqual(iCheck, -1, 'falta la consulta de idempotencia findByShopifyOrderId');
  assert.notEqual(iInsert, -1, 'falta createOrderWithLines (¿se cambió el insert?)');
  assert.ok(
    iCheck < iInsert,
    'INV-005 violada: el insert ocurre sin consultar antes por shopifyOrderId → un reenvío ' +
      'del webhook duplicaría la venta',
  );
  // La rama existente persiste solo la nota (nunca una segunda fila):
  const ramaExistente = src.slice(iCheck, iCheck + 800);
  assert.match(ramaExistente, /if \(existing\)/, 'la rama de pedido existente debe cortar el alta');
});

test('INV-005: shopifyOrderId es UNIQUE en ambas tablas (defensa final contra la carrera)', () => {
  const schema = readFileSync(SCHEMA, 'utf8');
  const uniques = schema.match(/shopifyOrderId\s+String\?\s+@unique/g) ?? [];
  assert.ok(
    uniques.length >= 2,
    'INV-005 violada: shopifyOrderId debe ser @unique en orders_journal y en Order — ' +
      `encontradas ${uniques.length} declaraciones`,
  );
});
