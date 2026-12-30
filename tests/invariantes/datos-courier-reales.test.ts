import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * INV-007 — «Nunca se muestra una guía, PIN o clave que no venga real de la
 * courier: cero datos simulados.» Origen: regla de negocio (T28/T17).
 *
 * El detalle solo pinta valores que existen en columnas reales
 * (shipping_guide_number / shipping_security_code / shipping_shalom_clave);
 * el estado vacío es honesto y no hay generadores de valores ficticios.
 */
const PAGE = fileURLToPath(
  new URL('../../apps/web/src/app/(dashboard)/sales/view/page.tsx', import.meta.url),
);
const source = readFileSync(PAGE, 'utf8');
const lines = source.split('\n');

test('INV-007: el PIN mostrado sale SOLO de shipping_security_code (columna real)', () => {
  const idx = lines.findIndex((l) => /const realPin =/.test(l));
  assert.notEqual(idx, -1, 'no se encontró `const realPin`');
  assert.match(
    lines[idx],
    /^  const realPin = String\(order\.shippingSecurityCode \|\| ''\)\.trim\(\);$/,
    'INV-007 violada: realPin debe derivar únicamente de order.shippingSecurityCode',
  );
});

test('INV-007: la clave Shalom mostrada sale solo de columnas persistidas (sin inventar)', () => {
  const idx = lines.findIndex((l) => /const realShalomClave =/.test(l));
  assert.notEqual(idx, -1, 'no se encontró `const realShalomClave`');
  const bloque = lines.slice(idx, idx + 8).join('\n');
  assert.match(
    bloque,
    /order\.shippingShalomClave|order\.shalomClave|shipment\?\.shalomClave|shalomClaveOverrides/,
    'realShalomClave debe leer de columnas persistidas',
  );
  assert.doesNotMatch(
    bloque,
    /Math\.random|generate|fake|inventad|placeholder/i,
    'INV-007 violada: la clave Shalom no puede generarse en el navegador',
  );
});

test('INV-007: la guía mostrada existe solo si el pedido tiene guía real', () => {
  const idx = lines.findIndex((l) => /const hasRealGuide =/.test(l));
  assert.notEqual(idx, -1, 'no se encontró `const hasRealGuide`');
  assert.match(lines[idx], /Boolean\(order\.shippingGuideNumber\)/, 'hasRealGuide = Boolean(guía real)');
  const fidx = lines.findIndex((l) => /const formattedGuideNumber =/.test(l));
  assert.notEqual(fidx, -1, 'no se encontró `const formattedGuideNumber`');
  const bloque = lines.slice(fidx, fidx + 4).join('\n');
  assert.match(bloque, /order\.shippingGuideNumber/, 'formattedGuideNumber deriva de la guía real');
});
