/**
 * R2.27 — Origen de los mensajes FUSE_OLVA_BRIDGE en content.js.
 *
 * El listener `window.addEventListener('message', …)` solo verificaba
 * `event.source !== window` y NUNCA `event.origin`: cualquier script en la
 * página del portal Olva podía forjar un mensaje FUSE_OLVA_BRIDGE con
 * GUIDE_DATA/PIN_DATA y hacer que la extensión adjunte una guía/PDF
 * arbitraria a un pedido. Este test fija que el content.js exige
 * `event.origin === 'https://registrodeenvios.olvacourier.com'` y que el
 * check ocurre ANTES de despachar cualquier tipo de mensaje.
 *
 * Misma técnica que hooks-order.test.ts / fuse-api-origin.test.ts: se lee el
 * fuente directamente, sin renderizar ni inyectar el script.
 *
 * Corre con `node --test extensions/fuse-x-olva/tests/origin-check.test.mjs`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CONTENT_JS = fileURLToPath(new URL('../content.js', import.meta.url));
const PORTAL_ORIGIN = 'https://registrodeenvios.olvacourier.com';

const source = readFileSync(CONTENT_JS, 'utf8');

const LISTENER_START = source.indexOf("window.addEventListener('message'");
assert.notEqual(
  LISTENER_START,
  -1,
  'content.js debe registrar el listener window.addEventListener("message", …)',
);
// El listener cierra antes de la sección «Route watcher & initialization».
const LISTENER_END = source.indexOf('Route watcher', LISTENER_START);
assert.notEqual(LISTENER_END, -1, 'no se encontró el cierre del listener de message');
const listener = source.slice(LISTENER_START, LISTENER_END);

const ORIGIN_GUARD = `event.origin !== '${PORTAL_ORIGIN}'`;
const originIdx = listener.indexOf(ORIGIN_GUARD);
const sourceIdx = listener.indexOf('event.source !== window');
const dispatchIdx = listener.indexOf('msg.type ===');

test('el listener message exige event.origin === portal Olva (R2.27)', () => {
  assert.notEqual(
    originIdx,
    -1,
    `content.js debe comparar event.origin contra '${PORTAL_ORIGIN}' dentro del listener de message`,
  );
});

test('el check de origen se ejecuta ANTES de despachar cualquier msg.type', () => {
  assert.notEqual(originIdx, -1, 'sin check de origin no hay nada que ordenar');
  assert.notEqual(dispatchIdx, -1, 'el listener debe despachar msg.type');
  assert.ok(
    originIdx < dispatchIdx,
    `el check de origin (índice ${originIdx}) debe venir antes del primer despacho msg.type (índice ${dispatchIdx})`,
  );
  // El guard sale temprano: `… return;` en la misma sentencia.
  const guardStatement = listener.slice(originIdx, originIdx + ORIGIN_GUARD.length + 16);
  assert.match(guardStatement, /return;/, 'el check de origin debe ser un guard con return temprano');
});

test('conserva el check de event.source !== window junto al de origin', () => {
  assert.notEqual(
    sourceIdx,
    -1,
    'el check event.source !== window existente no debe eliminarse',
  );
  assert.ok(
    sourceIdx < originIdx || originIdx === -1,
    'el check de source sigue antes (o en su defecto el de origin debe existir)',
  );
});
