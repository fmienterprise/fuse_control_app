import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

/**
 * Batería adversarial sobre bdb6abf — (c) los headers Cache-Control del fix:
 * HTML con `no-store`, `/_next/static` y `/api/*` excluidos. Ejecuta el
 * `headers()` REAL de next.config.js y clasifica cada clase de ruta con el
 * matcher del `source` (path-to-regexp: case-insensitive por defecto).
 *
 * Limitación declarada: esto prueba la configuración, no el runtime de Next
 * (next build/start no corre en este pase — ver adversarial-report.md).
 */
const NEXTCONF = fileURLToPath(new URL('../../apps/web/next.config.js', import.meta.url));

test('clase HTML: páginas, 404 y públicos reciben Cache-Control: no-store', async () => {
  const mod = await import(NEXTCONF);
  const rules = await mod.default.headers();
  assert.ok(Array.isArray(rules) && rules.length > 0, 'next.config.js no define headers()');
  const rule = rules.find((r: any) =>
    r.headers?.some((h: any) => h.key === 'Cache-Control' && h.value === 'no-store'),
  );
  assert.ok(rule, 'falta la regla Cache-Control: no-store (shells prerendered con chunks hasheados)');
  const body = String(rule.source).replace(/^\//, '');
  const re = new RegExp(`^/${body}$`, 'i');
  for (const p of ['/overview', '/sales', '/sales/view', '/sign-in', '/no-existe', '/', '/favicon.ico', '/manifest.json']) {
    assert.equal(re.test(p), true, `${p} (HTML/público) debe recibir no-store`);
  }
});

test('clase /_next/static y /api: la regla NO toca sus cachés ni sus headers propios', async () => {
  const mod = await import(NEXTCONF);
  const rules = await mod.default.headers();
  const rule = rules.find((r: any) =>
    r.headers?.some((h: any) => h.key === 'Cache-Control' && h.value === 'no-store'),
  );
  assert.ok(rule, 'falta la regla Cache-Control');
  const body = String(rule.source).replace(/^\//, '');
  const re = new RegExp(`^/${body}$`, 'i');
  for (const p of [
    '/_next/static/chunks/main-abc123.js',
    '/_next/image',
    '/_next/static/media/font.woff2',
    '/api/sales/orders',
    '/api/health',
    '/api/shipping/quote',
  ]) {
    assert.equal(re.test(p), false, `${p} no debe recibir el no-store (conserva immutable / headers del API)`);
  }
  // Bordes documentados (sin aserción de semántica: dependen del matcher real
  // de Next en runtime): /_next y /api sin segmento, variantes de mayúsculas.
  void re.test('/_next');
  void re.test('/api');
  void re.test('/API/sales/orders');
});
