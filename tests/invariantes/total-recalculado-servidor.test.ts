import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * INV-009 — «El total de una venta siempre lo recalcula el backend; el
 * navegador nunca envía montos calculados.» Origen: F5 hallazgo #1 (regla de
 * negocio ya absorbida al dominio del servidor).
 */
const API = fileURLToPath(new URL('../../apps/api', import.meta.url));
const WEB = fileURLToPath(new URL('../../apps/web', import.meta.url));

test('INV-009: resolveReviewOrderTotal recalcula desde las líneas y descarta el total del cliente', () => {
  const src = readFileSync(
    `${API}/src/modules/sales/application/use-cases/sales-queries/resolve-review-order-total.ts`,
    'utf8',
  );
  const fn = src.slice(src.indexOf('export function resolveReviewOrderTotal'));
  const cuerpo = fn.slice(0, fn.indexOf('\n}'));
  assert.match(cuerpo, /recalculateOrderTotalPen\(/, 'el total debe salir de recalculateOrderTotalPen');
  assert.doesNotMatch(
    cuerpo,
    /body\??\.recalculatedTotalPen/,
    'INV-009 violada: el total del cliente (body.recalculatedTotalPen) se está usando — ' +
      'el servidor debe recalcular desde order.grossTotalPen + líneas sobrevivientes',
  );
});

test('INV-009: resolve-review consume el total recalculado por el servidor', () => {
  const src = readFileSync(
    `${API}/src/modules/sales/application/use-cases/sales-queries/resolve-review.use-case.ts`,
    'utf8',
  );
  assert.match(
    src,
    /resolveReviewOrderTotal\(order, body\)/,
    'resolve-review debe pasar por resolveReviewOrderTotal (F5 hallazgo #1)',
  );
});

test('INV-009: el navegador solo envía parámetros de cotización a /api/shipping/quote — nunca montos', () => {
  const src = readFileSync(`${WEB}/src/app/(dashboard)/sales/view/page.tsx`, 'utf8');
  // Hay DOS quote fetch (Olva vivo + Shalom): ambos deben enviar solo
  // parámetros (courier/ubigeo/dimensiones/bulto/zona), jamás montos.
  let cursor = 0;
  let vistas = 0;
  while (true) {
    const q = src.indexOf("fetch('/api/shipping/quote'", cursor);
    if (q === -1) break;
    vistas += 1;
    const fin = src.indexOf('.then(', q);
    assert.notEqual(fin, -1, 'quote fetch sin .then — cambió la forma del código');
    const peticion = src.slice(q, fin);
    assert.doesNotMatch(
      peticion,
      /JSON\.stringify\(\{[\s\S]*?\b(amount|total|monto|tariff|price)[A-Za-z]*\s*:/i,
      `INV-009 violada: el navegador envía montos calculados al quote #${vistas}`,
    );
    cursor = fin;
  }
  assert.ok(vistas >= 2, `se esperaban los 2 quote fetch (Olva y Shalom), se hallaron ${vistas}`);
  // El body Shalom es exactamente carrier/bulto/zona:
  assert.match(
    src,
    /body: JSON\.stringify\(\{ carrier: 'shalom', bulto: effectiveBulto, zona: effectiveZona \}\)/,
    'el body del quote Shalom debe llevar exactamente carrier/bulto/zona',
  );
});
