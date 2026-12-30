/**
 * R2.28–R2.31 — Endurecimiento de la extensión FUSE x Olva (auditoría round 2).
 *
 * Cuatro reglas fijadas a nivel de fuente, misma técnica que
 * origin-check.test.mjs: se lee el fuente directamente, sin ejecutar la
 * extensión ni contactar servidores.
 *
 *  R2.28 — background.js NO empaqueta el client_secret de Olva: se lee de
 *          chrome.storage.local (clave `fuseOlvaClientSecret`, vacía por
 *          defecto) y si falta, el carrito falla ANTES de llamar a /v1/token
 *          con un error que indica la ruta de configuración.
 *  R2.29 — los 5 fetch() de background.js llevan AbortSignal.timeout(15000),
 *          para que un Olva o FUSE colgado no deje el HUD en «Guardando
 *          guía…» para siempre.
 *  R2.30 — content.js NO escribe refresh_token en sessionStorage del portal
 *          (el access token de corta vida es el único credencial que cruza
 *          hacia el SPA, en el handoff documentado previo a navegar a step 3;
 *          la extensión jamás guarda el token en chrome.storage).
 *  R2.31 — tracking-content.js valida la forma `#1234` del fuseOrder ANTES de
 *          usarlo, para que un enlace manipulado no pegue el snapshot de
 *          tracking contra un pedido arbitrario con la cookie FUSE del
 *          operador.
 *
 * Corre con `node --test extensions/fuse-x-olva/tests/*.test.mjs`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const BACKGROUND_JS = read('../background.js');
const CONTENT_JS = read('../content.js');
const TRACKING_CONTENT_JS = read('../tracking-content.js');

/** Texto completo de cada llamada `fetch(…)` de la fuente, con paréntesis balanceados. */
function extractFetchCalls(source) {
  const needle = 'fetch(';
  const calls = [];
  let from = 0;
  for (;;) {
    const start = source.indexOf(needle, from);
    if (start === -1) break;
    let depth = 0;
    let end = -1;
    for (let i = start + needle.length - 1; i < source.length; i += 1) {
      const ch = source[i];
      if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    assert.notEqual(end, -1, 'fetch( con paréntesis desbalanceados en la fuente');
    calls.push(source.slice(start, end + 1));
    from = end + 1;
  }
  return calls;
}

/* ------------------------------------------------------------------ *
 * R2.28 — client_secret fuera del bundle
 * ------------------------------------------------------------------ */

test('R2.28 — el client_secret de Olva ya no va hardcodeado en background.js', () => {
  assert.ok(
    !BACKGROUND_JS.includes("client_secret: '123456'"),
    "background.js ya no debe contener client_secret: '123456'",
  );
  assert.ok(
    !BACKGROUND_JS.includes("'123456'"),
    'background.js no debe contener ningún literal 123456',
  );
});

test('R2.28 — el secret se lee de chrome.storage.local (fuseOlvaClientSecret) y falta un error claro', () => {
  assert.ok(
    BACKGROUND_JS.includes('STORAGE_KEYS.OLVA_CLIENT_SECRET'),
    'background.js debe definir la clave de storage del client_secret',
  );
  assert.match(
    BACKGROUND_JS,
    /chrome\.storage\.local\.get\(\[\s*STORAGE_KEYS\.OLVA_CLIENT_SECRET\s*\]\)/,
    'el secret debe leerse con chrome.storage.local.get([STORAGE_KEYS.OLVA_CLIENT_SECRET])',
  );
  assert.ok(
    BACKGROUND_JS.includes('fuseOlvaClientSecret: "<client_secret>"'),
    'el error por secret faltante debe nombrar la clave y la ruta exacta de setup',
  );
  const errorIdx = BACKGROUND_JS.indexOf('fuseOlvaClientSecret: "<client_secret>"');
  const tokenIdx = BACKGROUND_JS.indexOf('${OLVA_REGISTRY_BASE}/v1/token');
  assert.notEqual(tokenIdx, -1, 'la llamada a /v1/token debe seguir existiendo');
  assert.ok(
    errorIdx !== -1 && errorIdx < tokenIdx,
    'sin secret configurado se falla ANTES de llamar a /v1/token',
  );
});

/* ------------------------------------------------------------------ *
 * R2.29 — timeout en los 5 fetch() de background.js
 * ------------------------------------------------------------------ */

test('R2.29 — los 5 fetch() de background.js llevan AbortSignal.timeout(15000)', () => {
  const calls = extractFetchCalls(BACKGROUND_JS);
  assert.equal(calls.length, 5, 'background.js debe tener exactamente 5 sitios fetch()');
  for (const [i, call] of calls.entries()) {
    assert.ok(
      call.includes('AbortSignal.timeout(15000)'),
      `fetch() #${i + 1} debe llevar AbortSignal.timeout(15000) — llamada: ${call.slice(0, 90)}…`,
    );
  }
});

/* ------------------------------------------------------------------ *
 * R2.30 — tokens: solo el handoff documentado, nunca en chrome.storage
 * ------------------------------------------------------------------ */

test('R2.30 — content.js ya no escribe refresh_token en sessionStorage del portal', () => {
  assert.ok(
    !CONTENT_JS.includes("sessionStorage.setItem('refresh_token'"),
    "content.js ya no debe escribir sessionStorage.setItem('refresh_token', …)",
  );
  assert.ok(
    !BACKGROUND_JS.includes('refreshToken:'),
    'background.js ya no devuelve refreshToken al content script (se queda en el worker)',
  );
  assert.ok(
    !BACKGROUND_JS.includes('tkJson.refresh_token'),
    'el refresh_token de Olva no debe salir del service worker',
  );
});

test('R2.30 — el access token solo se entrega en el handoff documentado y jamás en chrome.storage', () => {
  assert.equal(
    CONTENT_JS.split("sessionStorage.setItem('token'").length - 1,
    1,
    'debe existir exactamente un handoff documentado del access token hacia el SPA',
  );
  const handoff = CONTENT_JS.indexOf("sessionStorage.setItem('token'");
  assert.notEqual(handoff, -1, 'el handoff del access token debe seguir existiendo');
  const before = CONTENT_JS.slice(Math.max(0, handoff - 1200), handoff);
  assert.ok(
    before.includes('R2.30'),
    'el handoff debe llevar la nota de decisión R2.30 que documenta por qué el token sí cruza',
  );

  // El token jamás se persiste en el almacenamiento de la extensión.
  const prepareStart = BACKGROUND_JS.indexOf('async function handlePrepareOlvaCart');
  const prepareEnd = BACKGROUND_JS.indexOf('async function handleOlvaTrackingSnapshot');
  assert.notEqual(prepareStart, -1, 'handlePrepareOlvaCart debe seguir existiendo');
  assert.notEqual(prepareEnd, -1, 'handlePrepareOlvaTrackingSnapshot debe seguir existiendo');
  const prepare = BACKGROUND_JS.slice(prepareStart, prepareEnd);
  assert.ok(
    !prepare.includes('await chrome.storage'),
    'handlePrepareOlvaCart no debe ejecutar ninguna llamada a chrome.storage (el token no se persiste)',
  );
  assert.ok(
    !prepare.includes('safeStorageSet'),
    'handlePrepareOlvaCart no debe persistir el token vía safeStorageSet',
  );
});

/* ------------------------------------------------------------------ *
 * R2.31 — fuseOrder validado antes de usarse
 * ------------------------------------------------------------------ */

test('R2.31 — tracking-content.js descarta fuseOrder sin la forma #1234 antes de usarlo', () => {
  const guard = 'if (!/^#\\d+$/.test(fuseOrder)) return;';
  const guardIdx = TRACKING_CONTENT_JS.indexOf(guard);
  assert.notEqual(
    guardIdx,
    -1,
    'tracking-content.js debe ignorar todo fuseOrder que no tenga la forma #1234',
  );
  const useIdx = TRACKING_CONTENT_JS.indexOf('orderNumber: fuseOrder');
  assert.notEqual(useIdx, -1, 'fuseOrder sigue siendo el orderNumber del snapshot');
  assert.ok(
    guardIdx < useIdx,
    'el guard de forma #1234 debe venir ANTES de usar fuseOrder como orderNumber',
  );
  const fetchIdx = TRACKING_CONTENT_JS.indexOf('fetch(ajaxUrl');
  assert.notEqual(fetchIdx, -1, 'la consulta same-origin de tracking debe seguir existiendo');
  assert.ok(
    guardIdx < fetchIdx,
    'el guard debe venir ANTES de consultar el tracking (nada se consulta con un fuseOrder inválido)',
  );
});
