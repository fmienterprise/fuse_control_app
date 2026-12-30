import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * R2.22 / T58 — el efecto de montaje de /inventory dispara DOS fetches
 * (snapshots + prices) sin AbortSignal: al desmontar/navegar, las requests
 * colgadas se acumulan y su `.then` puede escribir estado tardío. Esta suite
 * lee el fuente de `page.tsx` directamente — misma técnica que
 * sales/view/hooks-order.test.ts y sales/page.test.ts (R2.18).
 */
const source = readFileSync(fileURLToPath(new URL('./page.tsx', import.meta.url)), 'utf8');

/** Bloque del efecto de montaje que dispara /api/inventory/prices. */
function extractMountEffectBlock(): string {
  const pricesIdx = source.indexOf("fetch('/api/inventory/prices'");
  assert.notEqual(
    pricesIdx,
    -1,
    'No se encontró el fetch de /api/inventory/prices en inventory/page.tsx',
  );
  const start = source.lastIndexOf('useEffect(() => {', pricesIdx);
  assert.notEqual(start, -1, 'No se encontró el useEffect que envuelve el fetch de prices');
  const end = source.indexOf('}, []);', pricesIdx);
  assert.notEqual(end, -1, 'No se encontró el cierre `}, []);` del efecto de montaje');
  return source.slice(start, end);
}

test('R2.22 (T58): el efecto de montaje crea AbortController, envía el signal a prices y aborta al limpiar', () => {
  const block = extractMountEffectBlock();

  assert.match(
    block,
    /new AbortController\(\)/,
    'El efecto de montaje debe crear un AbortController',
  );
  assert.match(
    block,
    /fetch\('\/api\/inventory\/prices'[\s\S]*?signal:\s*controller\.signal/,
    'El fetch de /api/inventory/prices debe recibir el signal del AbortController',
  );
  assert.match(
    block,
    /return \(\) => \{[\s\S]*?controller\.abort\(\)/,
    'La cleanup del efecto debe abortar la request de prices',
  );
});

test('preserve: fetchSnapshots sigue pidiendo al servidor con el parámetro search del endpoint', () => {
  assert.match(
    source,
    /`\/api\/inventory\/snapshots\?search=\$\{encodeURIComponent\(query\)\}`/,
    'fetchSnapshots debe conservar la URL con ?search= del endpoint del servidor',
  );
});
