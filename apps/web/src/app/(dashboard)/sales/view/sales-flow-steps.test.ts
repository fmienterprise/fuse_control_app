import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';
import React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

/**
 * T37 / TK08-1118 — regresión del «falso documento expirado» sobre pedidos
 * YA despachados (#1821): un pedido cerrado (DISPATCHED / DELIVERED_STORE /
 * con despacho BSale DC01) jamás ofrece «Volver a generar guía» (ni renderiza
 * `btn-regenerate-guide`, ni sugiere regenerar al descargar el documento).
 *
 * El harness de render es el mismo patrón de `voided-sale.test.ts` (módulos
 * mockeados + transpilación TS en caliente): aquí NO se exporta nada de ese
 * archivo, por eso vive en este fichero.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC_DIR = path.resolve(__dirname, '../../../..');
const DETAIL_PATH = path.join(__dirname, 'page.tsx');

const EXPIRED_STATUS = {
  available: false,
  reason: 'documento_expirado',
  guideNumber: '110169471',
  carrier: 'shalom',
  message: 'El documento de la guía expiró.',
};

function makeShippingOrder(overrides: Record<string, any> = {}): Record<string, any> {
  return {
    id: 'journal-1821',
    shopifyOrderId: '19020707018210',
    orderNumber: '#1821',
    salesId: 'SHOPIFY-19020707018210',
    source: 'SHOPIFY',
    channel: 'WEB',
    state: 'COMPLETED',
    errorCode: null,
    documentTypeId: 50,
    shippingServiceVariantId: 453,
    bsaleDocumentId: 18076,
    bsaleSerialNumber: 'TK08-1118',
    customerDniRuc: '72188944',
    customerName: 'Cliente Prueba',
    grossTotalPen: '173.44',
    paidAt: '2026-12-01T15:00:00.000Z',
    shopifyCreatedAt: '2026-12-01T14:55:00.000Z',
    createdAt: '2026-12-01T15:01:00.000Z',
    shippingFlowState: null,
    shippingCarrier: 'shalom',
    shippingGuideNumber: null,
    shippingSecurityCode: null,
    shippingShalomClave: '4827',
    shippingDispatchSerial: null,
    fraudHold: false,
    fraudHoldReason: null,
    reviewContext: null,
    lines: [
      {
        id: 'line-1',
        shopifyVariantId: 'variant-1',
        quantity: 1,
        unitPricePen: '173.44',
        isShippingService: false,
      },
    ],
    ...overrides,
  };
}

function loadHarness() {
  const requireFromHere = Module.createRequire(import.meta.url);
  const cache = new Map<string, { exports: any }>();
  const stateOverrides: Record<string, any> = {};
  const updates: Array<{ name: string; value: any }> = [];
  const detailSource = fs.readFileSync(DETAIL_PATH, 'utf8');
  const pageComponentSource = detailSource.slice(
    detailSource.indexOf('export default function SalesViewPage()'),
  );
  const stateNames = Array.from(
    pageComponentSource.matchAll(/const\s+\[(\w+),\s*(\w+)\]\s*=\s*useState/g),
    (match) => match[1],
  );
  let stateIndex = 0;
  /** Todos los elementos JSX creados por la página durante el render
   *  (el runtime JSX es mockeado para poder invocar onClick en los tests). */
  const createdElements: any[] = [];
  const recordElement = (fn: any) => (type: any, props: any, key: any) => {
    const element = fn(type, props, key);
    createdElements.push(element);
    return element;
  };

  function mockedUseState(initial: any) {
    const index = stateIndex++;
    const name = stateNames[index] || `unknown_${index}`;
    const value = Object.hasOwn(stateOverrides, name) ? stateOverrides[name] : initial;
    const setter = (next: any) => {
      const resolved = typeof next === 'function' ? next(value) : next;
      stateOverrides[name] = resolved;
      updates.push({ name, value: resolved });
    };
    return [value, setter];
  }
  const reactMock: any = {
    ...React,
    __esModule: true,
    useState: mockedUseState,
    default: { ...React, useState: mockedUseState },
  };
  const iconProxy = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === '__esModule') return true;
        return ({ children, ...rest }: any) => React.createElement('svg', rest, children);
      },
    },
  );
  const mocks: Record<string, any> = {
    react: reactMock,
    'react/jsx-runtime': {
      ...jsxRuntime,
      jsx: recordElement(jsxRuntime.jsx),
      jsxs: recordElement(jsxRuntime.jsxs),
      jsxDEV: recordElement((jsxRuntime as any).jsxDEV ?? jsxRuntime.jsx),
    },
    'lucide-react': iconProxy,
    'next/navigation': {
      useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
      useSearchParams: () => new URLSearchParams('uuid=journal-1821'),
    },
    'next/dynamic': { __esModule: true, default: () => () => null },
    'next/link': {
      __esModule: true,
      default: ({ href, children, ...rest }: any) =>
        React.createElement('a', { href, ...rest }, children),
    },
    '@/components/layout/topbar': {
      Topbar: ({ children }: any) => React.createElement('header', null, children),
    },
    '@/components/ui/ConfirmationDialog': { ConfirmationDialog: () => null },
    '@/components/ui/Modal': {
      Modal: (props: any) =>
        React.createElement('div', { 'data-testid': 'mock-modal' }, props.children),
    },
    '@/components/ui/SearchableCombobox': { SearchableCombobox: () => null },
    '../../shipping/components/BoxFitNotice': { BoxFitNotice: () => null },
    './shalom-session-import': {
      SHALOM_IMPORT_GUIDANCE: { title: '', steps: [], fallbackHint: '', fallbackLabel: '' },
      refreshShalomSessionStatus: async () => null,
      startShalomImport: async () => null,
    },
    './delivery-evidence': {
      EVIDENCE_MAX_FILES: 5,
      canConfirmStoreDelivery: () => false,
      evidenceDownloadUrl: () => '',
      formatEvidenceSize: () => '',
      listOrderEvidence: async () => [],
      uploadOrderEvidence: async () => {},
      validateEvidenceFiles: () => [],
    },
  };

  function resolveFile(basePath: string): string {
    const candidates = [
      basePath,
      `${basePath}.ts`,
      `${basePath}.tsx`,
      `${basePath}.js`,
      `${basePath}.json`,
      path.join(basePath, 'index.ts'),
      path.join(basePath, 'index.tsx'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
    throw new Error(`Cannot resolve ${basePath}`);
  }
  function localRequire(fromDir: string) {
    return function req(specifier: string): any {
      if (specifier in mocks) return mocks[specifier];
      if (specifier.startsWith('@/'))
        return compileAndLoad(resolveFile(path.join(WEB_SRC_DIR, specifier.slice(2))));
      if (specifier.startsWith('./') || specifier.startsWith('../'))
        return compileAndLoad(resolveFile(path.resolve(fromDir, specifier)));
      return requireFromHere(specifier);
    };
  }
  function compileAndLoad(filePath: string): any {
    const normalized = path.normalize(filePath);
    const cached = cache.get(normalized);
    if (cached) return cached.exports;
    if (/\.(?:js|cjs|json)$/.test(normalized)) return requireFromHere(normalized);
    const source = fs.readFileSync(normalized, 'utf8');
    const transpiled = ts.transpileModule(source, {
      fileName: normalized,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
        allowSyntheticDefaultImports: true,
      },
    });
    const mod = { exports: {} as any };
    cache.set(normalized, mod);
    const fn = new Function(
      'exports',
      'require',
      'module',
      '__filename',
      '__dirname',
      transpiled.outputText,
    );
    fn(mod.exports, localRequire(path.dirname(normalized)), mod, normalized, path.dirname(normalized));
    return mod.exports;
  }

  (globalThis as any).window = {
    location: { search: '?uuid=journal-1821', origin: 'http://localhost' },
    open: () => null,
    setTimeout,
  };
  const detail = compileAndLoad(DETAIL_PATH);

  function buildTree(overrides: Record<string, any> = {}) {
    for (const key of Object.keys(stateOverrides)) delete stateOverrides[key];
    Object.assign(stateOverrides, overrides);
    stateIndex = 0;
    updates.length = 0;
    createdElements.length = 0;
    return React.createElement(detail.default);
  }

  return {
    detail,
    updates,
    renderDetail(overrides: Record<string, any> = {}) {
      const html = renderToStaticMarkup(buildTree(overrides));
      return html;
    },
    /** Elemento JSX creado durante el último render, con sus handlers. */
    renderedElement(testid: string) {
      return findByTestId(createdElements, testid);
    },
    lastUpdate(name: string) {
      return updates.filter((entry) => entry.name === name).at(-1)?.value;
    },
  };
}

/** Busca un elemento por `data-testid` en el árbol React (para invocar onClick). */
function findByTestId(node: any, testid: string): any | null {
  if (node === null || node === undefined || typeof node === 'string') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByTestId(child, testid);
      if (found) return found;
    }
    return null;
  }
  if (typeof node !== 'object') return null;
  const props = node.props ?? {};
  if (props['data-testid'] === testid) return node;
  return findByTestId(props.children, testid);
}

const CLOSED_FLOW_CASES: Array<{
  label: string;
  order: Record<string, any>;
  /** La tarjeta de guía real solo pinta en envíos (no en recojo). */
  guideCard: boolean;
}> = [
  {
    label: 'DISPATCHED (despacho BSale DC01-5328, caso #1821)',
    guideCard: true,
    order: {
      shippingFlowState: 'DISPATCHED',
      shippingGuideNumber: '110169471',
      shippingDispatchSerial: 'DC01-5328',
    },
  },
  {
    label: 'DELIVERED_STORE (entrega en mostrador) con guía emitida',
    guideCard: true,
    order: {
      shippingFlowState: 'DELIVERED_STORE',
      documentTypeId: 49,
      shippingServiceVariantId: null,
      shippingGuideNumber: 'REC-1821',
    },
  },
  {
    label: 'con despacho BSale DC01 aunque el flujo siga QUOTE_CONFIRMED',
    guideCard: true,
    order: {
      shippingFlowState: 'QUOTE_CONFIRMED',
      shippingGuideNumber: '110169471',
      shippingDispatchSerial: 'DC01-5328',
    },
  },
];

test('behavior: un pedido abierto con documento expirado SÍ ofrece regenerar la guía (control)', () => {
  const h = loadHarness();
  const html = h.renderDetail({
    order: makeShippingOrder({
      shippingFlowState: 'QUOTE_CONFIRMED',
      shippingGuideNumber: '110169471',
    }),
    courierDocStatus: EXPIRED_STATUS,
  });
  assert.match(html, /data-testid="expired-guide-notice"/);
  assert.match(html, /data-testid="btn-regenerate-guide"/);
  assert.match(html, /Volver a generar guía/);
});

for (const closed of CLOSED_FLOW_CASES) {
  test(`behavior: ${closed.label} jamás renderiza btn-regenerate-guide ni el aviso de documento expirado`, () => {
    const h = loadHarness();
    const html = h.renderDetail({
      order: makeShippingOrder(closed.order),
      courierDocStatus: EXPIRED_STATUS,
    });
    // La guía real sigue visible (nunca se oculta un dato real)…
    if (closed.guideCard) assert.match(html, /data-testid="guide-real"/);
    // …pero el pedido cerrado no ofrece regenerar.
    assert.doesNotMatch(html, /data-testid="btn-regenerate-guide"/);
    assert.doesNotMatch(html, /data-testid="expired-guide-notice"/);
    assert.doesNotMatch(html, /Volver a generar guía/);
  });
}

test('behavior: descargar el documento en un pedido cerrado jamás sugiere «Volver a generar guía»', () => {
  const h = loadHarness();
  h.renderDetail({
    order: makeShippingOrder({
      shippingFlowState: 'DISPATCHED',
      shippingGuideNumber: '110169471',
      shippingDispatchSerial: 'DC01-5328',
    }),
    courierDocStatus: EXPIRED_STATUS,
  });
  const button = h.renderedElement('btn-courier-document');
  assert.ok(button, 'btn-courier-document debe existir cuando hay guía real');
  button.props.onClick();
  const error = h.lastUpdate('courierDocError');
  assert.equal(typeof error, 'string');
  assert.doesNotMatch(error, /Volver a generar guía/);
});

test('behavior: CONTROL — en un pedido abierto, descargar el documento sí sugiere regenerar la guía', () => {
  const h = loadHarness();
  h.renderDetail({
    order: makeShippingOrder({
      shippingFlowState: 'QUOTE_CONFIRMED',
      shippingGuideNumber: '110169471',
    }),
    courierDocStatus: EXPIRED_STATUS,
  });
  const button = h.renderedElement('btn-courier-document');
  assert.ok(button, 'btn-courier-document debe existir cuando hay guía real');
  button.props.onClick();
  const error = h.lastUpdate('courierDocError');
  assert.match(error, /Usa «Volver a generar guía» para emitir una guía nueva/);
});
