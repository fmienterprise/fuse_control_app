import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC_DIR = path.resolve(__dirname, '../../../..');
const DETAIL_PATH = path.join(__dirname, 'page.tsx');
const TABLE_PATH = path.join(__dirname, '../sales-table.tsx');
const STATUS_PATH = path.join(WEB_SRC_DIR, 'lib/shipping/sales-operational-status.ts');

function makeOrder(overrides: Record<string, any> = {}): Record<string, any> {
  return {
    id: 'journal-1730',
    shopifyOrderId: '19020707004516',
    orderNumber: '#1730',
    salesId: 'SHOPIFY-19020707004516',
    source: 'SHOPIFY',
    channel: 'WEB',
    state: 'FAILED',
    errorCode: 'BSALE_VOIDED',
    documentTypeId: 49,
    shippingServiceVariantId: null,
    bsaleDocumentId: 18076,
    bsaleSerialNumber: 'TK07-1025',
    customerDniRuc: '72188944',
    customerName: 'Cliente Prueba',
    grossTotalPen: '100.00',
    paidAt: '2026-12-01T15:00:00.000Z',
    shopifyCreatedAt: '2026-12-01T14:55:00.000Z',
    createdAt: '2026-12-01T15:01:00.000Z',
    shippingFlowState: null,
    shippingCarrier: null,
    shippingGuideNumber: null,
    shippingSecurityCode: null,
    fraudHold: false,
    fraudHoldReason: null,
    reviewContext: null,
    lines: [{
      id: 'line-1', shopifyVariantId: 'variant-1', quantity: 1,
      unitPricePen: '100.00', isShippingService: false,
    }],
    ...overrides,
  };
}

function loadHarness() {
  const requireFromHere = Module.createRequire(import.meta.url);
  const cache = new Map<string, { exports: any }>();
  const stateOverrides: Record<string, any> = {};
  const updates: Array<{ name: string; value: any }> = [];
  const detailSource = fs.readFileSync(DETAIL_PATH, 'utf8');
  const pageComponentSource = detailSource.slice(detailSource.indexOf('export default function SalesViewPage()'));
  const stateNames = Array.from(pageComponentSource.matchAll(
    /const\s+\[(\w+),\s*(\w+)\]\s*=\s*useState/g,
  ), (match) => match[1]);
  let stateIndex = 0;
  let modalFooter: React.ReactElement | null = null;
  let onSwapBusyFalse: (() => void) | null = null;

  function mockedUseState(initial: any) {
    const index = stateIndex++;
    const name = stateNames[index] || `unknown_${index}`;
    const value = Object.hasOwn(stateOverrides, name) ? stateOverrides[name] : initial;
    const setter = (next: any) => {
      const resolved = typeof next === 'function' ? next(value) : next;
      stateOverrides[name] = resolved;
      updates.push({ name, value: resolved });
      if (name === 'swapBusy' && resolved === false && onSwapBusyFalse) onSwapBusyFalse();
    };
    return [value, setter];
  }
  const reactMock: any = {
    ...React,
    __esModule: true,
    useState: mockedUseState,
    default: { ...React, useState: mockedUseState },
  };
  const iconProxy = new Proxy({}, {
    get(_target, prop) {
      if (prop === '__esModule') return true;
      return ({ children, ...rest }: any) => React.createElement('svg', rest, children);
    },
  });
  const mocks: Record<string, any> = {
    react: reactMock,
    'lucide-react': iconProxy,
    'next/navigation': {
      useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
      useSearchParams: () => new URLSearchParams('uuid=journal-1730'),
    },
    'next/dynamic': { __esModule: true, default: () => () => null },
    'next/link': {
      __esModule: true,
      default: ({ href, children, ...rest }: any) => React.createElement('a', { href, ...rest }, children),
    },
    '@/components/layout/topbar': {
      Topbar: ({ children }: any) => React.createElement('header', null, children),
    },
    '@/components/ui/ConfirmationDialog': { ConfirmationDialog: () => null },
    '@/components/ui/Modal': {
      Modal: (props: any) => {
        modalFooter = props.footer || null;
        return React.createElement('div', { 'data-testid': 'mock-modal' }, props.children);
      },
    },
    '@/components/ui/SearchableCombobox': { SearchableCombobox: () => null },
    '../../shipping/components/BoxFitNotice': { BoxFitNotice: () => null },
    './shalom-session-import': {
      SHALOM_IMPORT_GUIDANCE: '',
      refreshShalomSessionStatus: async () => null,
      startShalomImport: async () => null,
    },
    './delivery-evidence': {
      EVIDENCE_MAX_FILES: 5,
      canConfirmStoreDelivery: () => false,
      evidenceDownloadUrl: () => '',
      formatEvidenceSize: () => '',
      listOrderEvidence: async () => [],
      uploadOrderEvidence: async () => [],
      validateEvidenceFiles: () => [],
    },
  };

  function resolveFile(basePath: string): string {
    const candidates = [
      basePath, `${basePath}.ts`, `${basePath}.tsx`, `${basePath}.js`, `${basePath}.json`,
      path.join(basePath, 'index.ts'), path.join(basePath, 'index.tsx'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
    throw new Error(`Cannot resolve ${basePath}`);
  }
  function localRequire(fromDir: string) {
    return function req(specifier: string): any {
      if (specifier in mocks) return mocks[specifier];
      if (specifier.startsWith('@/')) return compileAndLoad(resolveFile(path.join(WEB_SRC_DIR, specifier.slice(2))));
      if (specifier.startsWith('./') || specifier.startsWith('../')) {
        return compileAndLoad(resolveFile(path.resolve(fromDir, specifier)));
      }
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
    const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', transpiled.outputText);
    fn(mod.exports, localRequire(path.dirname(normalized)), mod, normalized, path.dirname(normalized));
    return mod.exports;
  }

  (globalThis as any).window = {
    location: { search: '?uuid=journal-1730', origin: 'http://localhost' },
    open: () => null,
    setTimeout,
  };
  const detail = compileAndLoad(DETAIL_PATH);
  const table = compileAndLoad(TABLE_PATH);
  const status = compileAndLoad(STATUS_PATH);

  return {
    detail,
    table,
    status,
    updates,
    renderDetail(overrides: Record<string, any> = {}) {
      for (const key of Object.keys(stateOverrides)) delete stateOverrides[key];
      Object.assign(stateOverrides, overrides);
      stateIndex = 0;
      updates.length = 0;
      modalFooter = null;
      return renderToStaticMarkup(React.createElement(detail.default));
    },
    renderTable(orders: any[]) {
      return renderToStaticMarkup(React.createElement(table.SalesOrdersTableCard, {
        items: orders,
        paginatedOrders: orders,
        isLoading: false,
        reconcilingId: null,
        currentPage: 1,
        pageSize: 10,
        onPageChange: () => {},
        onPageSizeChange: () => {},
        onViewOrder: () => {},
        onReconcile: () => {},
      }));
    },
    modalFooter: () => modalFooter,
    waitForSwapCompletion() {
      return new Promise<void>((resolve) => { onSwapBusyFalse = resolve; });
    },
    lastUpdate(name: string) {
      return updates.filter((entry) => entry.name === name).at(-1)?.value;
    },
  };
}

function cell(html: string, orderNumber: string, kind: 'fiscal' | 'operational'): string {
  const escaped = orderNumber.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = html.match(new RegExp(
    `data-testid="sales-row-${kind}-${escaped}"[^>]*>([\\s\\S]*?)</td>`,
  ));
  assert.ok(match, `missing ${kind} cell for ${orderNumber}`);
  return match[1].replace(/<[^>]+>/g, '');
}

test('behavior: any-source void mapping is terminal and ordinary active mapping is unchanged', () => {
  const h = loadHarness();
  const voided = makeOrder();
  const mapped = h.status.deriveOperationalShippingStatus(voided);
  assert.equal(mapped.label, 'Anulado');
  assert.equal(mapped.nextActionLabel, 'Sin acciones');
  const active = h.status.deriveOperationalShippingStatus(makeOrder({ state: 'COMPLETED', errorCode: null }));
  assert.equal(active.label, 'Alistar pedido');
  const genericFailure = h.status.deriveOperationalShippingStatus(makeOrder({ errorCode: 'OTHER' }));
  assert.notEqual(genericFailure.label, 'Anulado');
});

test('behavior: rendered table cells show Anulado for Shopify and BSale, never Alistar', () => {
  const h = loadHarness();
  const shopifyVoid = makeOrder();
  const bsaleVoid = makeOrder({
    id: 'bsale-void', shopifyOrderId: null, orderNumber: 'B001-VOID', source: 'BSALE', salesId: 'BSALE-VOID',
  });
  const shopifyActive = makeOrder({ id: 'active', orderNumber: '#ACTIVE', state: 'COMPLETED', errorCode: null });
  const bsaleActive = makeOrder({
    id: 'bsale-active', shopifyOrderId: null, orderNumber: 'B001-ACTIVE', source: 'BSALE', salesId: 'BSALE-ACTIVE',
    documentTypeId: 52, state: 'COMPLETED', errorCode: null,
  });
  const html = h.renderTable([shopifyVoid, bsaleVoid, shopifyActive, bsaleActive]);
  for (const number of ['#1730', 'B001-VOID']) {
    assert.match(cell(html, number, 'fiscal'), /Anulado/);
    assert.match(cell(html, number, 'operational'), /Anulado/);
    assert.doesNotMatch(cell(html, number, 'operational'), /Alistar pedido/);
  }
  assert.match(cell(html, '#ACTIVE', 'fiscal'), /Emitida en BSale/);
  assert.match(cell(html, '#ACTIVE', 'operational'), /Alistar pedido/);
  assert.match(cell(html, 'B001-ACTIVE', 'operational'), /Emitido/);
});

test('behavior: detail void branch wins over done and disables normal actions while allowing only reissue', () => {
  const h = loadHarness();
  const html = h.renderDetail({ order: makeOrder({ shippingFlowState: 'DELIVERED_STORE' }) });
  assert.match(html, /Venta anulada en BSale/);
  assert.match(html, /Estado BSale: Anulada/);
  assert.match(html, /data-testid="sales-hero-action"[^>]*disabled/);
  assert.doesNotMatch(html, />Flujo completado<\/h1>/);
  assert.doesNotMatch(html, />Alistar pedido<\/button>/);
  assert.doesNotMatch(html, /data-testid="btn-convert-rt-to-shipping"/);
  assert.match(html, /data-testid="btn-swap-or-reissue"/);
  const directBsale = h.renderDetail({
    order: makeOrder({ shopifyOrderId: null, source: 'BSALE', salesId: 'BSALE-18076' }),
  });
  // Las ventas nacidas en BSale también pueden reemitirse (S1).
  assert.match(directBsale, /data-testid="btn-swap-or-reissue"/);
  assert.match(directBsale, /Modificar pedido y emitir nuevo comprobante/);
});

test('behavior: active emitted orders do NOT offer conversion; pre-emission orders do', () => {
  const h = loadHarness();
  // 540dc33: en una orden ACTIVA ya emitida (bsaleDocumentId presente,
  // canSwapOrReissue=false) el CTA destructivo de conversión queda OCULTO;
  // el pedido sigue listándose (Alistar pedido) pero no ofrece convertir.
  const activeEmitted = h.renderDetail({ order: makeOrder({ state: 'COMPLETED', errorCode: null }) });
  assert.match(activeEmitted, />Alistar pedido<\/button>/);
  assert.doesNotMatch(activeEmitted, /data-testid="btn-swap-or-reissue"/);
  assert.doesNotMatch(activeEmitted, /data-testid="btn-convert-rt-to-shipping"/);
  const preEmission = h.renderDetail({
    order: makeOrder({ state: 'VALIDATED', errorCode: null, bsaleDocumentId: null, bsaleSerialNumber: null }),
  });
  assert.match(preEmission, /data-testid="btn-swap-or-reissue"/);
  assert.match(preEmission, /data-testid="btn-convert-rt-to-shipping"/);
  assert.match(preEmission, /Modificar productos del pedido/);
  const activeShipping = h.renderDetail({
    order: makeOrder({
      state: 'VALIDATED', errorCode: null, bsaleDocumentId: null, documentTypeId: 50,
      shippingServiceVariantId: 453,
    }),
  });
  assert.match(activeShipping, /data-testid="envio-quote-controls"/);
  assert.match(activeShipping, /data-testid="quote-delivery-address"/);
  assert.match(activeShipping, /data-testid="shipping-payment-status"/);
});

test('behavior: a linked DC01 exposes its real BSale dispatch document button', () => {
  const h = loadHarness();
  const html = h.renderDetail({
    order: makeOrder({ shippingDispatchSerial: 'DC01-5157' }),
  });
  assert.match(html, /data-testid="btn-dispatch-document"/);
  assert.match(html, /Ver despacho BSale/);
  assert.match(html, /DC01-5157/);
});

test('behavior: voided shipping detail disables quote and guide controls', () => {
  const h = loadHarness();
  const html = h.renderDetail({
    order: makeOrder({
      documentTypeId: 50, shippingServiceVariantId: 453, shippingFlowState: 'QUOTE_CONFIRMED',
    }),
  });
  assert.match(html, /Venta anulada en BSale/);
  assert.doesNotMatch(html, /data-testid="envio-quote-controls"/);
  assert.match(html, /data-testid="sales-hero-action"[^>]*disabled/);
  assert.match(html, /data-testid="btn-register-guide"[^>]*disabled/);
  assert.doesNotMatch(html, /data-testid="btn-convert-shipping-to-rt"/);
});

async function submitReissue(response: any) {
  const h = loadHarness();
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; options: any }> = [];
  (globalThis as any).fetch = async (url: any, options: any) => {
    calls.push({ url: String(url), options });
    const target = String(url);
    if (target.includes('/reissue-after-void')) {
      return { ok: true, status: 200, json: async () => response } as any;
    }
    if (target === '/api/sales/orders') {
      return { ok: true, status: 200, json: async () => ({ items: [makeOrder()] }) } as any;
    }
    if (target === '/api/shipping/shipments') {
      return { ok: true, status: 200, json: async () => ({ items: [] }) } as any;
    }
    return { ok: true, status: 200, json: async () => [] } as any;
  };
  try {
    h.renderDetail({
      order: makeOrder(), swapModalOpen: true, swapReason: 'Replacement reason',
    });
    const footer = h.modalFooter() as React.ReactElement<any> | null;
    assert.ok(footer, 'modal footer was not rendered');
    const buttons = React.Children.toArray(footer.props.children) as React.ReactElement<any>[];
    const completion = h.waitForSwapCompletion();
    buttons[0].props.onClick();
    await completion;
    return { h, calls };
  } finally {
    (globalThis as any).fetch = originalFetch;
  }
}

test('behavior: reissue success notice uses the actual orderOutcome document', async () => {
  const { h, calls } = await submitReissue({
    orderOutcome: {
      orderId: 'journal-1730', outcome: 'EMITTED', bsaleDocumentId: 18077, bsaleSerialNumber: 'TK07-1026',
    },
    emission: { results: [{ orderId: 'other', outcome: 'EMITTED', bsaleDocumentId: 99999 }] },
  });
  const request = calls.find((call) => call.url.includes('/reissue-after-void'));
  assert.ok(request);
  assert.deepEqual(JSON.parse(request.options.body), {
    reason: 'Replacement reason', replacements: [],
  });
  const notice = h.lastUpdate('swapNotice');
  assert.match(notice, /#18077/);
  assert.match(notice, /TK07-1026/);
  assert.doesNotMatch(notice, /lista para re-emitir/);
  assert.equal(h.lastUpdate('swapModalOpen'), false);
});

test('behavior: missing orderOutcome cannot produce a false ready-to-reissue success', async () => {
  const { h } = await submitReissue({
    orderOutcome: null,
    emission: { results: [{ orderId: 'other', outcome: 'EMITTED', bsaleDocumentId: 99999 }] },
  });
  assert.match(h.lastUpdate('swapError'), /no se confirmó un comprobante nuevo/);
  assert.notEqual(h.lastUpdate('swapModalOpen'), false);
  assert.notEqual(h.lastUpdate('swapNotice'), 'string');
  assert.equal(h.lastUpdate('swapNotice'), undefined);
});
