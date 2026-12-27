/**
 * A5 (L18/L19) — seguridad de la extensión fuse-x-olva.
 *
 *  · background.js: `normalizeFuseApi` solo acepta orígenes de la ALLOWLIST
 *    (fusecontrolapp.fuseops.app + localhost/127.0.0.1:3020); cualquier
 *    otro http(s) cae en silencio a DEFAULT_FUSE_API (mismo fallback que
 *    los valores no-http de siempre). Sin la allowlist, `?fuseApi=` podía
 *    redirigir el prefill y el POST del PDF a un servidor externo.
 *  · page-bridge.js: los mensajes FUSE_OLVA_BRIDGE solo se emiten desde la
 *    página del portal Olva y hacia su propio origen (nunca '*').
 *
 * Corre con `node --test extensions/fuse-x-olva/fuse-api-origin.test.ts`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

// Node parsea este .ts como ES module: el directorio sale de import.meta.url.
const EXT_DIR = join(fileURLToPath(new URL('.', import.meta.url)));

const DEFAULT_FUSE_API = 'https://fusecontrolapp.fuseops.app';
const PORTAL_ORIGIN = 'https://registrodeenvios.olvacourier.com';
const OLVA_API_HOST = 'service-registro-envios-prod.olvacourier.com';

function loadBackground(): { normalizeFuseApi: (raw: unknown) => string } {
  const src = readFileSync(join(EXT_DIR, 'background.js'), 'utf8');
  const sandbox: any = {
    chrome: {
      runtime: { onMessage: { addListener: () => undefined } },
      storage: { local: { get: async () => ({}), set: async () => undefined } },
      cookies: { get: async () => null },
    },
    console,
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'background.js' });
  return {
    normalizeFuseApi: vm.runInContext('normalizeFuseApi', sandbox) as (
      raw: unknown,
    ) => string,
  };
}

test('normalizeFuseApi acepta SOLO la allowlist de orígenes FUSE', () => {
  const { normalizeFuseApi } = loadBackground();

  assert.equal(normalizeFuseApi('https://fusecontrolapp.fuseops.app'), DEFAULT_FUSE_API);
  assert.equal(normalizeFuseApi('https://fusecontrolapp.fuseops.app/'), DEFAULT_FUSE_API);
  assert.equal(normalizeFuseApi('http://localhost:3020'), 'http://localhost:3020');
  assert.equal(normalizeFuseApi('http://localhost:3020/'), 'http://localhost:3020');
  assert.equal(normalizeFuseApi('http://127.0.0.1:3020'), 'http://127.0.0.1:3020');
});

test('normalizeFuseApi rechaza cualquier otro origen http(s) y cae en silencio a DEFAULT_FUSE_API', () => {
  const { normalizeFuseApi } = loadBackground();

  const rejected = [
    'https://evil.example',
    'https://evil.example/https://fusecontrolapp.fuseops.app',
    'https://fusecontrolapp.fuseops.app.evil.tld',
    'http://evil.example:3020',
    'http://localhost:3000',
    'http://127.0.0.1:3021',
    'https://fusecontrolapp.fuseops.app@evil.example',
    'http://localhost:3020.evil.tld',
  ];
  for (const raw of rejected) {
    assert.equal(normalizeFuseApi(raw), DEFAULT_FUSE_API, `debe rechazar: ${raw}`);
  }
});

test('normalizeFuseApi conserva el fallback silencioso para valores no-http/no-string', () => {
  const { normalizeFuseApi } = loadBackground();

  assert.equal(normalizeFuseApi('not-a-url'), DEFAULT_FUSE_API);
  assert.equal(normalizeFuseApi('javascript:alert(1)'), DEFAULT_FUSE_API);
  assert.equal(normalizeFuseApi(''), DEFAULT_FUSE_API);
  assert.equal(normalizeFuseApi('   '), DEFAULT_FUSE_API);
  assert.equal(normalizeFuseApi(null), DEFAULT_FUSE_API);
  assert.equal(normalizeFuseApi(undefined), DEFAULT_FUSE_API);
  assert.equal(normalizeFuseApi(123), DEFAULT_FUSE_API);
});

interface BridgeRun {
  postMessages: Array<{ msg: any; targetOrigin: unknown }>;
  respondGuide: () => void;
}

function loadPageBridge(pageOrigin: string): BridgeRun {
  const src = readFileSync(join(EXT_DIR, 'page-bridge.js'), 'utf8');
  const postMessages: Array<{ msg: any; targetOrigin: unknown }> = [];

  class FakeXHR {
    listeners: Record<string, Array<() => void>> = {};
    responseType = '';
    responseText = '';
    status = 0;
    open(_method: string, _url: string): void {
      /* lo pisa el wrapper de page-bridge */
    }
    send(): void {
      /* lo pisa el wrapper de page-bridge */
    }
    addEventListener(event: string, cb: () => void): void {
      (this.listeners[event] ||= []).push(cb);
    }
  }

  const win: any = {
    location: { origin: pageOrigin },
    postMessage: (msg: any, targetOrigin: unknown) => {
      postMessages.push({ msg, targetOrigin });
    },
    fetch: () => Promise.reject(new Error('no usado en este test')),
    __FUSE_OLVA_BRIDGE_INSTALLED__: false,
  };

  const sandbox: any = {
    window: win,
    XMLHttpRequest: FakeXHR,
    URL,
    TextDecoder,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'page-bridge.js' });

  return {
    postMessages,
    respondGuide: () => {
      // Simula la respuesta OLVA que el XHR interceptado observa
      // (CART_URL_RE exige segmento tras /payment/: …/payment/confirm)
      const xhr = new FakeXHR();
      xhr.open('GET', `https://${OLVA_API_HOST}/v1/cart/CART-1/payment/confirm`);
      xhr.send();
      xhr.status = 200;
      xhr.responseText = JSON.stringify({ items: [{ remito: 'GU-98765' }] });
      for (const cb of xhr.listeners['loadend'] || []) cb();
    },
  };
}

test('el puente FUSE emite GUIDE_DATA hacia el origen del portal Olva, jamás con targetOrigin "*"', () => {
  const run = loadPageBridge(PORTAL_ORIGIN);
  run.respondGuide();

  assert.equal(run.postMessages.length, 1);
  const { msg, targetOrigin } = run.postMessages[0];
  assert.equal(msg.source, 'FUSE_OLVA_BRIDGE');
  assert.equal(msg.type, 'GUIDE_DATA');
  assert.equal(msg.payload.guideNumber, 'GU-98765');
  assert.equal(targetOrigin, PORTAL_ORIGIN);
  assert.notEqual(targetOrigin, '*');
});

test('si la página no es el portal Olva, el puente NO emite ningún mensaje FUSE (origin check)', () => {
  const run = loadPageBridge('https://evil.example');
  run.respondGuide();

  assert.equal(run.postMessages.length, 0);
});
