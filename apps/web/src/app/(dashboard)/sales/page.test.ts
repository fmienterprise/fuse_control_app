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
const WEB_SRC_DIR = path.resolve(__dirname, '../../..');

function loadSalesPageModule(initialQuery = ''): Record<string, any> {
  const requireFromHere = Module.createRequire(import.meta.url);
  const cache = new Map<string, { exports: any }>();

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
    'lucide-react': iconProxy,
    'next/link': {
      __esModule: true,
      default: ({ href, children, ...rest }: any) =>
        React.createElement('a', { href, ...rest }, children),
    },
    'next/navigation': {
      __esModule: true,
      useRouter: () => ({
        push: () => {},
        replace: () => {},
        refresh: () => {},
      }),
      useSearchParams: () => new URLSearchParams(initialQuery),
    },
  };

  // Mock fetch globally to return mock data for API calls
  (global as any).fetch = async (url: string | URL | Request, options?: RequestInit): Promise<Response> => {
    const urlStr = url.toString();
    if (urlStr.includes('/api/sales/orders')) {
      return new Response(JSON.stringify({
        items: [],
        metrics: { total: 0, received: 0, completed: 0, reconciling: 0, reviewReq: 0 },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (urlStr.includes('/api/shipping/shipments')) {
      return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({}), { status: 404 });
  };

  function resolveFile(basePath: string): string {
    const candidates = [
      basePath,
      `${basePath}.ts`,
      `${basePath}.tsx`,
      `${basePath}.js`,
      path.join(basePath, 'index.ts'),
      path.join(basePath, 'index.tsx'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
    throw new Error(`Cannot resolve local module: ${basePath}`);
  }

  function localRequire(fromDir: string) {
    return function req(specifier: string): any {
      if (specifier in mocks) {
        return mocks[specifier];
      }
      if (specifier.startsWith('@/')) {
        const target = resolveFile(path.join(WEB_SRC_DIR, specifier.slice(2)));
        return compileAndLoad(target);
      }
      if (specifier.startsWith('./') || specifier.startsWith('../')) {
        const target = resolveFile(path.resolve(fromDir, specifier));
        return compileAndLoad(target);
      }
      return requireFromHere(specifier);
    };
  }

  function compileAndLoad(filePath: string): any {
    const normalized = path.normalize(filePath);
    const cached = cache.get(normalized);
    if (cached) return cached.exports;

    if (normalized.endsWith('.js') || normalized.endsWith('.cjs')) {
      return requireFromHere(normalized);
    }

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

  return {
    ...compileAndLoad(path.join(__dirname, 'sales-table.tsx')),
    ...compileAndLoad(path.join(__dirname, 'page.tsx')),
  };
}

function makeOrder(overrides: Record<string, any> = {}): Record<string, any> {
  return {
    id: 'ord-default',
    shopifyOrderId: '6001',
    orderNumber: '#1750',
    salesId: 'SHOPIFY-6001',
    source: 'SHOPIFY',
    channel: 'WEB',
    state: 'COMPLETED',
    documentTypeId: 50,
    shippingServiceVariantId: 453,
    bsaleDocumentId: 9001,
    bsaleSerialNumber: 'B001-1750',
    customerDniRuc: '72188944',
    customerName: 'Cliente Prueba',
    grossTotalPen: '120.00',
    paidAt: '2026-12-01T15:00:00.000Z',
    shopifyCreatedAt: '2026-12-01T14:55:00.000Z',
    createdAt: '2026-12-01T15:01:00.000Z',
    shippingFlowState: null,
    shippingCarrier: null,
    shippingGuideNumber: null,
    shippingSecurityCode: null,
    fraudHold: false,
    fraudHoldReason: null,
    lines: [],
    ...overrides,
  };
}

test('derives Origin badge label for all 4 source + channel combinations', () => {
  const mod = loadSalesPageModule();
  assert.equal(typeof mod.deriveOriginBadge, 'function', 'deriveOriginBadge must be exported');

  assert.equal(mod.deriveOriginBadge({ source: 'SHOPIFY', channel: 'WEB' }).label, 'Shopify');
  assert.equal(mod.deriveOriginBadge({ source: 'BSALE', channel: 'WEB' }).label, 'BSale Web');
  assert.equal(mod.deriveOriginBadge({ source: 'BSALE', channel: 'REDES' }).label, 'BSale Redes');
  assert.equal(mod.deriveOriginBadge({ source: 'BSALE', channel: 'TIENDA' }).label, 'BSale Tienda');
});

test('table renders rows with Origin column and exact badge for each combination', () => {
  const mod = loadSalesPageModule();
  assert.equal(typeof mod.SalesOrdersTableCard, 'function', 'SalesOrdersTableCard must be exported');

  const orders = [
    makeOrder({ id: 'o-1', orderNumber: '#1801', source: 'SHOPIFY', channel: 'WEB' }),
    makeOrder({
      id: 'o-2',
      shopifyOrderId: null,
      orderNumber: 'B001-2002',
      salesId: 'BSALE-2002',
      source: 'BSALE',
      channel: 'WEB',
      documentTypeId: 50,
    }),
    makeOrder({
      id: 'o-3',
      shopifyOrderId: null,
      orderNumber: 'B001-2003',
      salesId: 'BSALE-2003',
      source: 'BSALE',
      channel: 'REDES',
      documentTypeId: 45,
    }),
    makeOrder({
      id: 'o-4',
      shopifyOrderId: null,
      orderNumber: 'B001-2004',
      salesId: 'BSALE-2004',
      source: 'BSALE',
      channel: 'TIENDA',
      documentTypeId: 51,
    }),
  ];

  const html = renderToStaticMarkup(
    React.createElement(mod.SalesOrdersTableCard, {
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
    }),
  );

  assert.match(html, />Origen y Canal</);
  assert.match(html, /data-testid="sales-row-origin-#1801"[^>]*>[\s\S]*?Shopify/);
  assert.match(html, /data-testid="sales-row-origin-B001-2002"[^>]*>[\s\S]*?BSale Web/);
  assert.match(html, /data-testid="sales-row-origin-B001-2003"[^>]*>[\s\S]*?BSale Redes/);
  assert.match(html, /data-testid="sales-row-origin-B001-2004"[^>]*>[\s\S]*?BSale Tienda/);
});

test('channel completion state: shipping (45, 50) DISPATCHED and pickup (49, 51, tienda) DELIVERED_STORE', () => {
  const mod = loadSalesPageModule();
  const orders = [
    makeOrder({
      id: 'ship-45',
      shopifyOrderId: null,
      orderNumber: 'B001-3045',
      salesId: 'BSALE-3045',
      source: 'BSALE',
      channel: 'REDES',
      documentTypeId: 45,
      shippingFlowState: 'DISPATCHED',
      shippingGuideNumber: '99887766',
      shippingCarrier: 'shalom',
    }),
    makeOrder({
      id: 'ship-50',
      orderNumber: '#1850',
      source: 'SHOPIFY',
      channel: 'WEB',
      documentTypeId: 50,
      shippingFlowState: 'DISPATCHED',
      shippingGuideNumber: '46001122-26',
      shippingCarrier: 'olva',
    }),
    makeOrder({
      id: 'pick-49',
      orderNumber: '#1849',
      source: 'SHOPIFY',
      channel: 'WEB',
      documentTypeId: 49,
      shippingServiceVariantId: null,
      shippingFlowState: 'DELIVERED_STORE',
    }),
    makeOrder({
      id: 'pick-51',
      shopifyOrderId: null,
      orderNumber: 'B001-3051',
      salesId: 'BSALE-3051',
      source: 'BSALE',
      channel: 'TIENDA',
      documentTypeId: 51,
      shippingServiceVariantId: null,
      shippingFlowState: 'DELIVERED_STORE',
    }),
  ];

  const html = renderToStaticMarkup(
    React.createElement(mod.SalesOrdersTableCard, {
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
    }),
  );

  assert.match(html, /data-testid="sales-row-operational-B001-3045"[^>]*>[\s\S]*?Despachado/);
  assert.match(html, /data-testid="sales-row-operational-#1850"[^>]*>[\s\S]*?Despachado/);
  assert.match(html, /data-testid="sales-row-operational-#1849"[^>]*>[\s\S]*?Entregado en tienda/);
  assert.match(html, /data-testid="sales-row-operational-B001-3051"[^>]*>[\s\S]*?Entregado en tienda/);
});

test('BSale-only sales without FUSE shipping flow show BSale document status (Emitido/Anulado) + Sin flujo FUSE badge', () => {
  const mod = loadSalesPageModule();

  const bsaleOrders = [
    makeOrder({
      id: 'bsale-emitido',
      shopifyOrderId: null,
      orderNumber: 'B001-4001',
      salesId: 'BSALE-4001',
      source: 'BSALE',
      channel: 'WEB',
      state: 'COMPLETED',
      documentTypeId: 52,
      shippingFlowState: null,
      shippingGuideNumber: null,
    }),
    makeOrder({
      id: 'bsale-anulado',
      shopifyOrderId: null,
      orderNumber: 'B001-4002',
      salesId: 'BSALE-4002',
      source: 'BSALE',
      channel: 'TIENDA',
      state: 'ANULADO',
      documentTypeId: 52,
      shippingFlowState: null,
      shippingGuideNumber: null,
    }),
  ];

  const html = renderToStaticMarkup(
    React.createElement(mod.SalesOrdersTableCard, {
      items: bsaleOrders,
      paginatedOrders: bsaleOrders,
      isLoading: false,
      reconcilingId: null,
      currentPage: 1,
      pageSize: 10,
      onPageChange: () => {},
      onPageSizeChange: () => {},
      onViewOrder: () => {},
      onReconcile: () => {},
    }),
  );

  assert.match(html, /data-testid="sales-row-operational-B001-4001"[^>]*>[\s\S]*?Emitido/);
  assert.match(html, /data-testid="sales-row-operational-B001-4001"[^>]*>[\s\S]*?Sin flujo FUSE/);
  assert.match(html, /data-testid="sales-row-operational-B001-4002"[^>]*>[\s\S]*?Anulado/);
  assert.match(html, /data-testid="sales-row-operational-B001-4002"[^>]*>[\s\S]*?Sin flujo FUSE/);
});

test('filters by Origin (multi-select checkboxes) and Channel, and sorts most recent first by emissionDate / createdAt', () => {
  const mod = loadSalesPageModule();
  assert.equal(typeof mod.filterAndSortSalesOrders, 'function', 'filterAndSortSalesOrders must be exported');

  const raw = [
    makeOrder({
      id: 'older-shopify',
      orderNumber: '#1701',
      source: 'SHOPIFY',
      channel: 'WEB',
      shopifyCreatedAt: '2026-11-28T10:00:00.000Z',
      paidAt: '2026-11-28T10:00:00.000Z',
      createdAt: '2026-11-28T10:05:00.000Z',
    }),
    makeOrder({
      id: 'newest-bsale-redes',
      shopifyOrderId: null,
      orderNumber: 'B001-0099',
      salesId: 'BSALE-99',
      source: 'BSALE',
      channel: 'REDES',
      shopifyCreatedAt: null,
      emissionDate: '2026-12-02T14:00:00.000Z',
      paidAt: '2026-12-02T14:00:00.000Z',
      createdAt: '2026-12-02T14:05:00.000Z',
    }),
    makeOrder({
      id: 'mid-bsale-tienda',
      shopifyOrderId: null,
      orderNumber: 'B001-0500',
      salesId: 'BSALE-500',
      source: 'BSALE',
      channel: 'TIENDA',
      shopifyCreatedAt: null,
      paidAt: '2026-12-01T18:00:00.000Z',
      createdAt: '2026-12-01T18:05:00.000Z',
    }),
  ];

  // Order: most recent first (emissionDate / shopifyCreatedAt / paidAt / createdAt)
  const allSorted = mod.filterAndSortSalesOrders(raw, {
    selectedOrigins: [],
    channelFilter: 'ALL',
  });
  assert.deepEqual(
    allSorted.map((o: any) => o.id),
    ['newest-bsale-redes', 'mid-bsale-tienda', 'older-shopify'],
  );

  // Multi-select Origin filter (e.g. BSALE_REDES + BSALE_TIENDA)
  const multiOrigin = mod.filterAndSortSalesOrders(raw, {
    selectedOrigins: ['BSALE_REDES', 'BSALE_TIENDA'],
    channelFilter: 'ALL',
  });
  assert.deepEqual(
    multiOrigin.map((o: any) => o.id),
    ['newest-bsale-redes', 'mid-bsale-tienda'],
  );

  // Channel filter (REDES)
  const onlyRedes = mod.filterAndSortSalesOrders(raw, {
    selectedOrigins: [],
    channelFilter: 'REDES',
  });
  assert.deepEqual(onlyRedes.map((o: any) => o.id), ['newest-bsale-redes']);

  // Renders multi-select checkboxes and channel filter controls in SalesPage
  const pageHtml = renderToStaticMarkup(React.createElement(mod.default));
  assert.match(pageHtml, /type="checkbox"/);
  assert.match(pageHtml, /BSale Redes/);
  assert.match(pageHtml, /BSale Tienda/);
  assert.match(pageHtml, /BSale Web/);
  assert.match(pageHtml, /Shopify/);
});

test('buildSalesQueryParams maps desde/hasta to dateFrom/dateTo only when set (S8)', () => {
  const mod = loadSalesPageModule();
  assert.equal(typeof mod.buildSalesQueryParams, 'function', 'buildSalesQueryParams must be exported');

  const base = {
    state: 'ALL',
    search: '',
    selectedOrigins: [] as string[],
    channelFilter: 'ALL' as const,
  };

  const empty = mod.buildSalesQueryParams({ ...base, dateFrom: '', dateTo: '' });
  assert.equal(empty.has('dateFrom'), false);
  assert.equal(empty.has('dateTo'), false);

  const filled = mod.buildSalesQueryParams({
    ...base,
    dateFrom: '2026-12-01',
    dateTo: '2026-12-02',
  });
  assert.equal(filled.get('dateFrom'), '2026-12-01');
  assert.equal(filled.get('dateTo'), '2026-12-02');

  // Existing filters keep traveling alongside the date range.
  const combined = mod.buildSalesQueryParams({
    state: 'COMPLETED',
    search: 'B001',
    selectedOrigins: ['BSALE_REDES'],
    channelFilter: 'REDES',
    dateFrom: '2026-12-01',
    dateTo: '2026-12-02',
  });
  assert.equal(combined.get('state'), 'COMPLETED');
  assert.equal(combined.get('search'), 'B001');
  assert.equal(combined.get('source'), 'BSALE');
  assert.equal(combined.get('channel'), 'REDES');
  assert.equal(combined.get('dateFrom'), '2026-12-01');
  assert.equal(combined.get('dateTo'), '2026-12-02');
});

test('SalesPage renders Desde/Hasta date controls and a clear action (S8)', () => {
  const mod = loadSalesPageModule();
  const html = renderToStaticMarkup(React.createElement(mod.default));

  assert.match(html, /data-testid="sales-date-from"/);
  assert.match(html, /data-testid="sales-date-to"/);
  assert.match(html, />Desde</);
  assert.match(html, />Hasta</);
  assert.match(html, /Limpiar fechas/);
});

test('sales list URL round-trips all filters, modality, dates, and pagination for browser Back', () => {
  const mod = loadSalesPageModule();
  assert.equal(typeof mod.buildSalesListPath, 'function', 'buildSalesListPath must be exported');
  assert.equal(typeof mod.parseSalesListState, 'function', 'parseSalesListState must be exported');

  const state = {
    state: 'COMPLETED',
    search: 'B001',
    selectedOrigins: ['BSALE_REDES', 'BSALE_TIENDA'],
    channelFilter: 'REDES',
    modalityFilter: 'RECOJO',
    phaseFilter: 'ALL' as const,
    dateFrom: '2026-12-01',
    dateTo: '2026-12-02',
    page: 3,
    pageSize: 25,
  };

  const path = mod.buildSalesListPath(state);
  const url = new URL(path, 'http://localhost');
  assert.equal(url.pathname, '/sales');
  assert.equal(url.searchParams.get('modality'), 'RECOJO');
  assert.equal(url.searchParams.get('page'), '3');
  assert.equal(url.searchParams.get('pageSize'), '25');
  assert.deepEqual(mod.parseSalesListState(url.searchParams), state);
});

test('buildSalesQueryParams maps modality to canonical shipping/pickup document types', () => {
  const mod = loadSalesPageModule();
  const base = {
    state: 'ALL',
    search: '',
    selectedOrigins: [] as string[],
    channelFilter: 'ALL' as const,
    modalityFilter: 'ALL' as const,
    dateFrom: '2026-12-01',
    dateTo: '2026-12-02',
  };

  const all = mod.buildSalesQueryParams(base);
  assert.equal(all.has('documentTypeId'), false);

  const pickup = mod.buildSalesQueryParams({ ...base, modalityFilter: 'RECOJO' });
  assert.equal(pickup.get('documentTypeId'), '49,51');
  assert.equal(pickup.get('dateFrom'), '2026-12-01');
  assert.equal(pickup.get('dateTo'), '2026-12-02');

  const shipping = mod.buildSalesQueryParams({ ...base, modalityFilter: 'ENVIO' });
  assert.equal(shipping.get('documentTypeId'), '45,50');
});

test('SalesPage restores modality, date range, and pagination from the URL', () => {
  const mod = loadSalesPageModule(
    'modality=RECOJO&dateFrom=2026-12-01&dateTo=2026-12-02&page=3&pageSize=25',
  );
  const html = renderToStaticMarkup(React.createElement(mod.default));

  assert.match(html, /data-testid="sales-date-from"[^>]*value="2026-12-01"/);
  assert.match(html, /data-testid="sales-date-to"[^>]*value="2026-12-02"/);
  assert.match(html, /data-testid="modality-filter"/);
  assert.match(html, /value="RECOJO"/);
  assert.match(html, /value="ENVIO"/);
  assert.match(html, /data-testid="sales-list-state"[^>]*data-page="3"[^>]*data-page-size="25"/);
  assert.match(html, />Recojo</);
  assert.match(html, />Envío</);
});

test('view-order URL carries the complete encoded returnTo list state', () => {
  const mod = loadSalesPageModule();
  assert.equal(
    typeof mod.buildSalesOrderDetailPath,
    'function',
    'buildSalesOrderDetailPath must be exported',
  );

  const listState = {
    state: 'COMPLETED',
    search: 'B001',
    selectedOrigins: ['BSALE_REDES'],
    channelFilter: 'REDES',
    modalityFilter: 'ENVIO',
    phaseFilter: 'ALISTAR' as const,
    dateFrom: '2026-12-01',
    dateTo: '2026-12-02',
    page: 3,
    pageSize: 25,
  };
  const expectedReturnTo = mod.buildSalesListPath(listState);
  const detailPath = mod.buildSalesOrderDetailPath('order-uuid-1', listState);
  const expectedParams = new URLSearchParams({
    uuid: 'order-uuid-1',
    returnTo: expectedReturnTo,
  });

  assert.equal(detailPath, `/sales/view?${expectedParams.toString()}`);
  assert.match(detailPath, /returnTo=%2Fsales%3F/);

  const detailUrl = new URL(detailPath, 'http://localhost');
  assert.equal(detailUrl.searchParams.get('uuid'), 'order-uuid-1');
  assert.equal(detailUrl.searchParams.get('returnTo'), expectedReturnTo);
  const returnUrl = new URL(expectedReturnTo, 'http://localhost');
  assert.deepEqual(mod.parseSalesListState(returnUrl.searchParams), listState);
});

test('S10: a Shopify FAILED + BSALE_VOIDED row is Anulado, never Alistar; active rows stay unchanged', () => {
  const mod = loadSalesPageModule();
  const voided = makeOrder({
    source: 'SHOPIFY',
    salesId: 'SHOPIFY-6001',
    state: 'FAILED',
    errorCode: 'BSALE_VOIDED',
    documentTypeId: 49,
    shippingServiceVariantId: null,
    shippingFlowState: null,
  });

  assert.equal(mod.deriveTableFiscalStatus(voided).label, 'Anulado');
  const voidedOperational = mod.deriveTableOperationalStatus(voided);
  assert.equal(voidedOperational.label, 'Anulado');
  assert.equal(voidedOperational.nextActionLabel, 'Sin acciones');
  assert.notEqual(voidedOperational.label, 'Alistar pedido');

  const active = makeOrder({
    source: 'SHOPIFY',
    state: 'COMPLETED',
    errorCode: null,
    documentTypeId: 49,
    shippingServiceVariantId: null,
    shippingFlowState: null,
  });
  assert.equal(mod.deriveTableFiscalStatus(active).label, 'Emitida en BSale');
  assert.equal(mod.deriveTableOperationalStatus(active).label, 'Alistar pedido');
});

test('view-order navigation supports a constant to open a new tab or reuse the current one', () => {
  const mod = loadSalesPageModule();
  assert.equal(mod.OPEN_SALE_DETAIL_IN_NEW_TAB, true);
  assert.equal(typeof mod.navigateToSalesOrderDetail, 'function');

  const listState = {
    state: 'COMPLETED',
    search: '',
    selectedOrigins: [],
    channelFilter: 'ALL' as const,
    modalityFilter: 'ENVIO' as const,
    phaseFilter: 'ALL' as const,
    dateFrom: '',
    dateTo: '',
    page: 2,
    pageSize: 25,
  };
  const expectedPath = mod.buildSalesOrderDetailPath('order-uuid-1', listState);
  const newTabCalls: string[] = [];
  const pushCalls: string[] = [];
  const actions = {
    openNewTab: (path: string) => newTabCalls.push(path),
    push: (path: string) => pushCalls.push(path),
  };

  mod.navigateToSalesOrderDetail('order-uuid-1', listState, actions);
  assert.deepEqual(newTabCalls, [expectedPath]);
  assert.deepEqual(pushCalls, []);

  mod.navigateToSalesOrderDetail('order-uuid-1', listState, actions, false);
  assert.deepEqual(newTabCalls, [expectedPath]);
  assert.deepEqual(pushCalls, [expectedPath]);
});

test('phase filter uses operational status and round-trips through the sales URL', () => {
  const mod = loadSalesPageModule();
  const alistar = makeOrder({ documentTypeId: 49, shippingFlowState: null });
  const cotizar = makeOrder({ documentTypeId: 50, shippingFlowState: null });
  const completado = makeOrder({ documentTypeId: 50, shippingFlowState: 'DISPATCHED' });
  const anulado = makeOrder({ state: 'FAILED', errorCode: 'BSALE_VOIDED' });

  assert.equal(mod.matchesSalesPhaseFilter(alistar, 'ALISTAR'), true);
  assert.equal(mod.matchesSalesPhaseFilter(cotizar, 'ALISTAR'), false);
  assert.equal(mod.matchesSalesPhaseFilter(cotizar, 'COTIZAR'), true);
  assert.equal(mod.matchesSalesPhaseFilter(completado, 'COMPLETADOS'), true);
  assert.equal(mod.matchesSalesPhaseFilter(anulado, 'ANULADOS'), true);

  const state = {
    state: 'ALL',
    search: '',
    selectedOrigins: [],
    channelFilter: 'ALL' as const,
    modalityFilter: 'ENVIO' as const,
    phaseFilter: 'ALISTAR' as const,
    dateFrom: '',
    dateTo: '',
    page: 2,
    pageSize: 25,
  };
  const path = mod.buildSalesListPath(state);
  const params = new URL(path, 'http://localhost').searchParams;
  assert.equal(params.get('phase'), 'ALISTAR');
  assert.deepEqual(mod.parseSalesListState(params), state);

  const filtered = mod.filterAndSortSalesOrders([alistar, cotizar, completado, anulado], {
    selectedOrigins: [],
    channelFilter: 'ALL',
    phaseFilter: 'ALISTAR',
  });
  assert.deepEqual(filtered.map((order: any) => order.id), [alistar.id]);

  const html = renderToStaticMarkup(React.createElement(mod.default));
  assert.match(html, /data-testid="phase-filter"/);
});

test('BSale AGENCIA hint decides the courier when no carrier was persisted', () => {
  const mod = loadSalesPageModule();

  assert.equal(
    mod.resolveDisplayCarrier(
      makeOrder({ shippingServiceVariantId: 454, customerCarrierHint: 'OLVA DELIVERY' }),
    ),
    'olva',
  );
  assert.equal(
    mod.resolveDisplayCarrier(
      makeOrder({ shippingServiceVariantId: 453, customerCarrierHint: 'Agencia Shalom' }),
    ),
    'shalom',
  );
  assert.equal(
    mod.resolveDisplayCarrier(makeOrder({ shippingServiceVariantId: 454, customerCarrierHint: null })),
    'shalom',
  );
  assert.equal(
    mod.resolveDisplayCarrier(
      makeOrder({ shippingServiceVariantId: 454, customerCarrierHint: 'OLVA', shippingCarrier: 'shalom' }),
    ),
    'shalom',
  );
});

test('T19: horizontal filter bar uses Select controls for state, channel, modality, and phase without pill stacks', () => {
  const mod = loadSalesPageModule('state=COMPLETED&channel=REDES&modality=ENVIO&phase=ALISTAR');
  const html = renderToStaticMarkup(React.createElement(mod.default));

  assert.match(html, /data-testid="sales-filters-bar"/);
  assert.match(html, /data-testid="sales-search-input"/);
  assert.match(html, /<select[^>]*data-testid="state-filter"/);
  assert.match(html, /<select[^>]*data-testid="channel-filter"/);
  assert.match(html, /<select[^>]*data-testid="modality-filter"/);
  assert.match(html, /<select[^>]*data-testid="phase-filter"/);
  // Old vertical pill buttons for channel should no longer exist
  assert.doesNotMatch(html, /data-testid="channel-filter-ALL"/);
  // Origin multi-select checkboxes and date range remain intact
  assert.match(html, /data-testid="origin-filter-SHOPIFY"/);
  assert.match(html, /data-testid="sales-date-from"/);
  assert.match(html, /data-testid="sales-date-to"/);
});

test('T20: debounced search waits 300ms, cancels previous timer, supports immediate Enter flush, and cancels on unmount', () => {
  const mod = loadSalesPageModule();
  assert.equal(mod.SALES_SEARCH_DEBOUNCE_MS, 300);
  assert.equal(typeof mod.createDebouncedSearchController, 'function');

  let nextId = 1;
  const scheduled = new Map<number, { fn: () => void; ms: number }>();
  const cleared: number[] = [];
  const committed: string[] = [];

  const controller = mod.createDebouncedSearchController(
    (value: string) => committed.push(value),
    mod.SALES_SEARCH_DEBOUNCE_MS,
    {
      setTimeout: (fn: () => void, ms: number) => {
        const id = nextId++;
        scheduled.set(id, { fn, ms });
        return id as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout: (id: ReturnType<typeof setTimeout>) => {
        const num = id as unknown as number;
        cleared.push(num);
        scheduled.delete(num);
      },
    },
  );

  // Typing rapidly schedules 300ms timer and cancels superseded timer
  controller.schedule('B00');
  assert.equal(scheduled.get(1)?.ms, 300);
  assert.deepEqual(committed, []);

  controller.schedule('B001');
  assert.ok(cleared.includes(1));
  assert.equal(scheduled.has(2), true);
  assert.deepEqual(committed, []);

  // Firing timer commits only the latest value
  scheduled.get(2)?.fn();
  assert.deepEqual(committed, ['B001']);

  // Pressing Enter flushes immediately and cancels any pending debounce timer
  controller.schedule('TK05');
  assert.equal(scheduled.has(3), true);
  controller.flush('TK05');
  assert.ok(cleared.includes(3));
  assert.equal(scheduled.has(3), false);
  assert.deepEqual(committed, ['B001', 'TK05']);

  // Unmount cleanup cancels pending timer without committing
  controller.schedule('SHOPIFY');
  assert.equal(scheduled.has(4), true);
  controller.cancel();
  assert.ok(cleared.includes(4));
  assert.equal(scheduled.has(4), false);
  assert.deepEqual(committed, ['B001', 'TK05']);
});

test('T16: sales table displays Canal de venta and Usuario de red cleanly when present, preserving Ver first and Venta en Tienda', () => {
  const mod = loadSalesPageModule();
  assert.equal(typeof mod.resolveSalesChannelDisplay, 'function');
  assert.equal(typeof mod.resolveNetworkUserDisplay, 'function');

  const orders = [
    makeOrder({
      id: 'redes-ing-with-seller',
      shopifyOrderId: null,
      orderNumber: 'TK05-1980',
      salesId: 'BSALE-1980',
      source: 'BSALE',
      channel: 'REDES',
      salesChannel: 'ING',
      sellerName: 'yessxfs',
      documentTypeId: 45,
    }),
    makeOrder({
      id: 'redes-generic-channel',
      shopifyOrderId: null,
      orderNumber: 'B001-5001',
      salesId: 'BSALE-5001',
      source: 'BSALE',
      channel: 'REDES',
      salesChannel: 'REDES',
      sellerName: 'Ana Redes',
      documentTypeId: 45,
    }),
    makeOrder({
      id: 'web-shopify-hidden',
      orderNumber: '#5002',
      source: 'SHOPIFY',
      channel: 'WEB',
      salesChannel: 'WEB',
      sellerName: 'VENDEDOR WEB',
      documentTypeId: 50,
    }),
    makeOrder({
      id: 'tienda-direct-hidden',
      shopifyOrderId: null,
      orderNumber: 'B001-5003',
      salesId: 'BSALE-5003',
      source: 'BSALE',
      channel: 'TIENDA',
      salesChannel: 'TIENDA',
      sellerName: 'Fernando Tienda',
      documentTypeId: 52,
      shippingFlowState: null,
      shippingGuideNumber: null,
    }),
    makeOrder({
      id: 'bsale-web-hidden',
      shopifyOrderId: null,
      orderNumber: 'B001-5004',
      salesId: 'BSALE-5004',
      source: 'BSALE',
      channel: 'WEB',
      salesChannel: 'WEB',
      sellerName: 'Vendedor Web BSale',
      documentTypeId: 50,
    }),
  ];

  const html = renderToStaticMarkup(
    React.createElement(mod.SalesOrdersTableCard, {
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
    }),
  );

  // Desktop table has Origen y Canal column and keeps Acción / Ver first
  assert.match(html, /<thead[\s\S]*?<tr[^>]*>\s*<th[^>]*>Acción<\/th>/);
  assert.match(html, />Origen y Canal</);
  // BSALE REDES with ING maps to Instagram + yessxfs
  assert.match(html, /data-testid="sales-row-channel-TK05-1980"[^>]*>[\s\S]*?data-social-icon="instagram"[\s\S]*?Instagram[\s\S]*?yessxfs/);
  assert.match(html, /data-testid="sales-card-channel-TK05-1980"[^>]*>[\s\S]*?Instagram[\s\S]*?yessxfs/);

  // BSALE REDES with generic salesChannel "REDES" omits generic label and shows sellerName cleanly
  const row5001 = html.match(/data-testid="sales-row-channel-B001-5001"[\s\S]*?<\/div>/);
  assert.ok(row5001);
  assert.match(row5001[0], /Ana Redes/);
  assert.doesNotMatch(row5001[0], />REDES</);

  // Non-BSALE-REDES orders (SHOPIFY WEB, BSALE TIENDA, BSALE WEB) hide channel/user row completely
  assert.doesNotMatch(html, /data-testid="sales-row-channel-#5002"/);
  assert.doesNotMatch(html, /data-testid="sales-card-channel-#5002"/);
  assert.doesNotMatch(html, /data-testid="sales-row-channel-B001-5003"/);
  assert.doesNotMatch(html, /data-testid="sales-card-channel-B001-5003"/);
  assert.doesNotMatch(html, /data-testid="sales-row-channel-B001-5004"/);
  assert.doesNotMatch(html, /data-testid="sales-card-channel-B001-5004"/);

  // Venta en Tienda still hides operational flow
  assert.match(html, /data-testid="sales-row-operational-B001-5003"[^>]*>[\s\S]*?Sin flujo FUSE/);
});

test('T30 / S36-TABLE: resolveSocialChannelKind and resolveSalesChannelDisplay map BSale abbreviations (ING/IG, WSP/WA, FB, TT/TK) and hide non-BSALE-REDES', () => {
  const mod = loadSalesPageModule();
  assert.equal(typeof mod.resolveSocialChannelKind, 'function');

  assert.equal(mod.resolveSocialChannelKind({ salesChannel: 'Instagram', channel: 'REDES', source: 'BSALE' }), 'instagram');
  assert.equal(mod.resolveSocialChannelKind({ salesChannel: 'ING', channel: 'REDES', source: 'BSALE' }), 'instagram');
  assert.equal(mod.resolveSocialChannelKind({ salesChannel: 'IG', channel: 'REDES', source: 'BSALE' }), 'instagram');
  assert.equal(mod.resolveSocialChannelKind({ salesChannel: 'TIKTOK', channel: 'REDES', source: 'BSALE' }), 'tiktok');
  assert.equal(mod.resolveSocialChannelKind({ salesChannel: 'TT', channel: 'REDES', source: 'BSALE' }), 'tiktok');
  assert.equal(mod.resolveSocialChannelKind({ salesChannel: 'TK', channel: 'REDES', source: 'BSALE' }), 'tiktok');
  assert.equal(mod.resolveSocialChannelKind({ salesChannel: 'Facebook', channel: 'REDES', source: 'BSALE' }), 'facebook');
  assert.equal(mod.resolveSocialChannelKind({ salesChannel: 'FB', channel: 'REDES', source: 'BSALE' }), 'facebook');
  assert.equal(mod.resolveSocialChannelKind({ salesChannel: 'WhatsApp', channel: 'REDES', source: 'BSALE' }), 'whatsapp');
  assert.equal(mod.resolveSocialChannelKind({ salesChannel: 'WSP', channel: 'REDES', source: 'BSALE' }), 'whatsapp');
  assert.equal(mod.resolveSocialChannelKind({ salesChannel: 'WA', channel: 'REDES', source: 'BSALE' }), 'whatsapp');
  assert.equal(mod.resolveSocialChannelKind({ salesChannel: 'REDES', sellerName: 'Camila IG', channel: 'REDES', source: 'BSALE' }), 'instagram');
  assert.equal(mod.resolveSocialChannelKind({ salesChannel: 'REDES', sellerName: 'Camila Redes', channel: 'REDES', source: 'BSALE' }), 'social');
  assert.equal(mod.resolveSocialChannelKind({ salesChannel: null, channel: 'TIENDA', source: 'BSALE' }), 'store');
  assert.equal(mod.resolveSocialChannelKind({ salesChannel: null, channel: 'WEB', source: 'SHOPIFY' }), 'web');

  assert.equal(mod.resolveSalesChannelDisplay({ source: 'BSALE', channel: 'REDES', salesChannel: 'ING', sellerName: 'yessxfs' }), 'Instagram');
  assert.equal(mod.resolveSalesChannelDisplay({ source: 'BSALE', channel: 'REDES', salesChannel: 'WSP', sellerName: 'yessxfs' }), 'WhatsApp');
  assert.equal(mod.resolveSalesChannelDisplay({ source: 'BSALE', channel: 'REDES', salesChannel: 'FB', sellerName: 'yessxfs' }), 'Facebook');
  assert.equal(mod.resolveSalesChannelDisplay({ source: 'BSALE', channel: 'REDES', salesChannel: 'TK', sellerName: 'yessxfs' }), 'TikTok');
  assert.equal(mod.resolveSalesChannelDisplay({ source: 'BSALE', channel: 'REDES', salesChannel: 'REDES', sellerName: 'yessxfs' }), null);
  assert.equal(mod.resolveSalesChannelDisplay({ source: 'SHOPIFY', channel: 'WEB', salesChannel: 'ING', sellerName: 'yessxfs' }), null);
  assert.equal(mod.resolveSalesChannelDisplay({ source: 'BSALE', channel: 'TIENDA', salesChannel: 'TIENDA', sellerName: 'Fernando' }), null);
  assert.equal(mod.resolveNetworkUserDisplay({ source: 'SHOPIFY', channel: 'WEB', sellerName: 'VENDEDOR WEB' }), null);
  assert.equal(mod.resolveNetworkUserDisplay({ source: 'BSALE', channel: 'REDES', sellerName: 'yessxfs' }), 'yessxfs');
});

test('S36-TABLE: BSale doc 45 (TK05-1980) and doc 51 (RT LN) enter FUSE operational flow instead of Sin flujo FUSE', () => {
  const mod = loadSalesPageModule();
  const orders = [
    makeOrder({
      id: 'tk05-1980',
      shopifyOrderId: null,
      orderNumber: 'TK05-1980',
      salesId: 'BSALE-1980',
      bsaleSerialNumber: 'TK05-1980',
      source: 'BSALE',
      channel: 'REDES',
      salesChannel: 'ING',
      sellerName: 'yessxfs',
      state: 'COMPLETED',
      documentTypeId: 45,
      shippingFlowState: null,
      shippingGuideNumber: null,
    }),
    makeOrder({
      id: 'bsale-rt-51',
      shopifyOrderId: null,
      orderNumber: 'RT09-2001',
      salesId: 'BSALE-2001',
      bsaleSerialNumber: 'RT09-2001',
      source: 'BSALE',
      channel: 'REDES',
      state: 'COMPLETED',
      documentTypeId: 51,
      shippingFlowState: null,
      shippingGuideNumber: null,
    }),
  ];

  const doc45Status = mod.deriveTableOperationalStatus(orders[0]);
  assert.equal(doc45Status.noFuseFlow, false);
  assert.equal(doc45Status.label, 'Confirmar cotización');
  assert.equal(doc45Status.step, 1);
  assert.equal(doc45Status.totalSteps, 4);

  const doc51Status = mod.deriveTableOperationalStatus(orders[1]);
  assert.equal(doc51Status.noFuseFlow, false);
  assert.equal(doc51Status.label, 'Alistar pedido');
  assert.equal(doc51Status.step, 1);
  assert.equal(doc51Status.totalSteps, 2);

  const html = renderToStaticMarkup(
    React.createElement(mod.SalesOrdersTableCard, {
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
    }),
  );

  const doc45Cell = html.match(/data-testid="sales-row-operational-TK05-1980"[\s\S]*?<\/td>/);
  assert.ok(doc45Cell);
  assert.match(doc45Cell[0], /Confirmar cotización/);
  assert.match(doc45Cell[0], />1\/4</);
  assert.doesNotMatch(doc45Cell[0], /Sin flujo FUSE/);

  const doc51Cell = html.match(/data-testid="sales-row-operational-RT09-2001"[\s\S]*?<\/td>/);
  assert.ok(doc51Cell);
  assert.match(doc51Cell[0], /Alistar pedido/);
  assert.match(doc51Cell[0], />1\/2</);
  assert.doesNotMatch(doc51Cell[0], /Sin flujo FUSE/);
});

test('T30 (S26): decluttered 8-column sales table prioritizes Acción, Fecha, Estados, Códigos BSale, Origen y Canal with social SVG icons, Cliente, Modalidad, and Total', () => {
  const mod = loadSalesPageModule();
  const orders = [
    makeOrder({
      id: 's26-ig',
      shopifyOrderId: null,
      orderNumber: '#1979',
      salesId: 'BSALE-1979',
      source: 'BSALE',
      channel: 'REDES',
      salesChannel: 'Instagram',
      sellerName: 'Valeria IG',
      bsaleSerialNumber: 'TK05-1979',
      shippingDispatchSerial: 'DC01-5163',
      shippingGuideNumber: '106612405',
      documentTypeId: 45,
      shippingFlowState: 'DISPATCHED',
    }),
  ];

  const html = renderToStaticMarkup(
    React.createElement(mod.SalesOrdersTableCard, {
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
    }),
  );

  const theadMatch = html.match(/<thead[\s\S]*?<\/thead>/);
  assert.ok(theadMatch);
  const headers = Array.from(theadMatch[0].matchAll(/<th[^>]*>([^<]+)<\/th>/g)).map((m) => m[1]);
  assert.deepEqual(headers, [
    'Acción',
    'Fecha',
    'Estados',
    'Códigos BSale',
    'Origen y Canal',
    'Cliente',
    'Modalidad',
    'Total (S/)',
  ]);

  // No "Ver documento" button in table (S2) and no redundant 14-col headers
  assert.doesNotMatch(html, /Ver documento/);
  assert.doesNotMatch(theadMatch[0], /Destino de Entrega/);

  // Códigos BSale cell shows serial, order number, and dispatch serial together
  assert.match(html, /data-testid="sales-row-codes-#1979"[^>]*>[\s\S]*?TK05-1979[\s\S]*?#1979[\s\S]*?DC01-5163/);
  // Social network icon is rendered cleanly alongside channel and user
  assert.match(html, /data-testid="sales-row-channel-#1979"[^>]*>[\s\S]*?data-social-icon="instagram"[\s\S]*?Instagram[\s\S]*?Valeria IG/);

  // Empty state colSpan matches 8 columns
  const emptyHtml = renderToStaticMarkup(
    React.createElement(mod.SalesOrdersTableCard, {
      items: [],
      paginatedOrders: [],
      isLoading: false,
      reconcilingId: null,
      currentPage: 1,
      pageSize: 10,
      onPageChange: () => {},
      onPageSizeChange: () => {},
      onViewOrder: () => {},
      onReconcile: () => {},
    }),
  );
  assert.match(emptyHtml, /<td colSpan="8"|colspan="8"/i);
});

test('S30a: Mostrar BSale Tienda is OFF by default and excludes BSALE_TIENDA unless enabled or explicitly filtered', () => {
  const mod = loadSalesPageModule();
  const raw = [
    makeOrder({ id: 'shopify-web', orderNumber: '#1901', source: 'SHOPIFY', channel: 'WEB' }),
    makeOrder({ id: 'bsale-redes', shopifyOrderId: null, orderNumber: 'B001-1902', source: 'BSALE', channel: 'REDES' }),
    makeOrder({ id: 'bsale-tienda', shopifyOrderId: null, orderNumber: 'B001-1903', source: 'BSALE', channel: 'TIENDA' }),
  ];

  // showBsaleTienda: false hides BSALE_TIENDA by default
  const hiddenByDefault = mod.filterAndSortSalesOrders(raw, {
    selectedOrigins: [],
    channelFilter: 'ALL',
    showBsaleTienda: false,
  });
  assert.deepEqual(hiddenByDefault.map((o: any) => o.id), ['bsale-redes', 'shopify-web']);

  // showBsaleTienda: true includes BSALE_TIENDA
  const shownWhenChecked = mod.filterAndSortSalesOrders(raw, {
    selectedOrigins: [],
    channelFilter: 'ALL',
    showBsaleTienda: true,
  });
  assert.equal(shownWhenChecked.length, 3);
  assert.ok(shownWhenChecked.some((o: any) => o.id === 'bsale-tienda'));

  // Explicit Origin or Channel filter overrides showBsaleTienda: false
  const explicitOrigin = mod.filterAndSortSalesOrders(raw, {
    selectedOrigins: ['BSALE_TIENDA'],
    channelFilter: 'ALL',
    showBsaleTienda: false,
  });
  assert.deepEqual(explicitOrigin.map((o: any) => o.id), ['bsale-tienda']);

  const explicitChannel = mod.filterAndSortSalesOrders(raw, {
    selectedOrigins: [],
    channelFilter: 'TIENDA',
    showBsaleTienda: false,
  });
  assert.deepEqual(explicitChannel.map((o: any) => o.id), ['bsale-tienda']);

  // SalesPage renders "Mostrar BSale Tienda" checkbox unchecked by default
  const pageHtml = renderToStaticMarkup(React.createElement(mod.default));
  assert.match(pageHtml, /data-testid="toggle-show-bsale-tienda"/);
  assert.match(pageHtml, /Mostrar BSale Tienda/);
  const toggleMatch = pageHtml.match(/data-testid="toggle-show-bsale-tienda"[\s\S]*?<\/div>/);
  assert.ok(toggleMatch);
  assert.doesNotMatch(toggleMatch[0], /\schecked(?:=|[\s>])/);
});

test('S30b: resolveOrderCodeDisplay and table prioritize BSale serial (B128-416) over #orderNumber (#65918)', () => {
  const mod = loadSalesPageModule();
  assert.equal(typeof mod.resolveOrderCodeDisplay, 'function');

  assert.deepEqual(
    mod.resolveOrderCodeDisplay({
      bsaleSerialNumber: 'B128-416',
      orderNumber: '#65918',
      salesId: 'SHOPIFY-65918',
    }),
    { primary: 'B128-416', secondary: '#65918' },
  );

  assert.deepEqual(
    mod.resolveOrderCodeDisplay({
      bsaleSerialNumber: null,
      orderNumber: '#65918',
      salesId: 'SHOPIFY-65918',
    }),
    { primary: '#65918', secondary: 'Sin comprobante BSale' },
  );

  const order = makeOrder({
    id: 'ord-65918',
    orderNumber: '#65918',
    salesId: 'SHOPIFY-65918',
    bsaleSerialNumber: 'B128-416',
  });
  const html = renderToStaticMarkup(
    React.createElement(mod.SalesOrdersTableCard, {
      items: [order],
      paginatedOrders: [order],
      isLoading: false,
      reconcilingId: null,
      currentPage: 1,
      pageSize: 10,
      onPageChange: () => {},
      onPageSizeChange: () => {},
      onViewOrder: () => {},
      onReconcile: () => {},
    }),
  );

  assert.match(html, /data-testid="sales-row-codes-#65918"[^>]*>[\s\S]*?<strong[^>]*>B128-416<\/strong>[\s\S]*?#65918/);
});

test('S32: formatCronCountdown formats mm:ss, hh:mm:ss, expired 00:00, and null for invalid dates', () => {
  const mod = loadSalesPageModule();
  assert.equal(typeof mod.formatCronCountdown, 'function');

  const now = Date.parse('2026-12-05T23:00:00.000Z');
  assert.deepEqual(mod.formatCronCountdown('2026-12-05T23:00:42.000Z', now), {
    label: '00:42',
    remainingMs: 42000,
    expired: false,
  });
  assert.deepEqual(mod.formatCronCountdown('2026-12-05T23:05:00.000Z', now), {
    label: '05:00',
    remainingMs: 300000,
    expired: false,
  });
  assert.deepEqual(mod.formatCronCountdown('2026-12-06T00:05:09.000Z', now), {
    label: '01:05:09',
    remainingMs: 3909000,
    expired: false,
  });
  assert.deepEqual(mod.formatCronCountdown('2026-12-05T22:59:50.000Z', now), {
    label: '00:00',
    remainingMs: 0,
    expired: true,
  });
  assert.equal(mod.formatCronCountdown(null, now), null);
  assert.equal(mod.formatCronCountdown('not-a-date', now), null);
});

test('Operational status badge displays visible phase numbering (e.g. 1/4, 4/4, 2/2) and omits 0/0 when no FUSE flow', () => {
  const mod = loadSalesPageModule();
  const orders = [
    makeOrder({
      id: 'phase-1-4',
      orderNumber: '#2101',
      documentTypeId: 50,
      shippingServiceVariantId: 453,
      shippingFlowState: null,
      shippingGuideNumber: null,
    }),
    makeOrder({
      id: 'phase-4-4',
      orderNumber: '#2102',
      documentTypeId: 50,
      shippingServiceVariantId: 453,
      shippingFlowState: 'DISPATCHED',
      shippingGuideNumber: '46009999-26',
    }),
    makeOrder({
      id: 'phase-no-flow',
      shopifyOrderId: null,
      orderNumber: 'B001-2103',
      source: 'BSALE',
      channel: 'WEB',
      documentTypeId: 52,
      shippingFlowState: null,
      shippingGuideNumber: null,
    }),
  ];

  const html = renderToStaticMarkup(
    React.createElement(mod.SalesOrdersTableCard, {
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
    }),
  );

  assert.match(html, /data-testid="sales-row-operational-#2101"[^>]*>[\s\S]*?>1\/4</);
  assert.match(html, /data-testid="sales-row-operational-#2102"[^>]*>[\s\S]*?>4\/4</);
  const noFlowBlock = html.match(/data-testid="sales-row-operational-B001-2103"[\s\S]*?<\/td>/);
  assert.ok(noFlowBlock, 'Expected operational cell for B001-2103');
  assert.doesNotMatch(noFlowBlock[0], /0\/0/);
});

test('modality badge: fuera de Lima sale Envío a Provincia como en Shopify, aun con carrier persistido por la guía', () => {
  const mod = loadSalesPageModule();
  const baseBsale = {
    shopifyOrderId: null,
    salesId: 'BSALE-1981',
    source: 'BSALE',
    channel: 'REDES',
    documentTypeId: 45,
    shippingServiceVariantId: null,
    shippingCarrier: null,
  };
  const orders = [
    makeOrder({ ...baseBsale, id: 'tk-1981', orderNumber: 'TK05-1981', customerProvince: 'Junin' }),
    // TK05-1982 real: con la guía emitida el carrier queda persistido ('shalom');
    // el carrier no debe volver Lima una venta cuya provincia es Junín.
    makeOrder({
      ...baseBsale,
      id: 'tk-1982',
      orderNumber: 'TK05-1982',
      customerProvince: 'Junin',
      shippingCarrier: 'shalom',
    }),
    makeOrder({ ...baseBsale, id: 'tk-1983', orderNumber: 'TK05-1983', customerProvince: 'Lambayeque' }),
    makeOrder({ ...baseBsale, id: 'lima-1', orderNumber: 'B001-3001', customerProvince: 'Lima' }),
  ];

  const html = renderToStaticMarkup(
    React.createElement(mod.SalesOrdersTableCard, {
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
    }),
  );

  // Junín (con y sin carrier de guía) y Lambayeque salen como en Shopify.
  assert.equal((html.match(/Envío a Provincia/g) ?? []).length, 3);
  // La única ocurrencia de "Envío a Lima" es la orden con provincia Lima.
  assert.equal((html.match(/Envío a Lima/g) ?? []).length, 1);
});

test('T42 R2.18: fetchOrders crea AbortController y envía el signal a /api/sales/orders', () => {
  const salesPageSource = fs.readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');

  assert.match(
    salesPageSource,
    /new AbortController\(\)/,
    'fetchOrders debe crear un AbortController por solicitud',
  );
  assert.match(
    salesPageSource,
    /signal:\s*controller\.signal/,
    'fetch(/api/sales/orders) debe recibir el signal del AbortController',
  );
  assert.match(
    salesPageSource,
    /ordersAbortRef\.current\?\.abort\(\)/,
    'al iniciar una solicitud nueva debe abortarse la anterior (ordersAbortRef)',
  );
});

test('T42 R2.18: request id monótono — solo la última respuesta aplica estados y isLoading se limpia solo si sigue vigente', () => {
  const salesPageSource = fs.readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');

  assert.match(
    salesPageSource,
    /const requestId = \+\+requestSeqRef\.current/,
    'fetchOrders debe numerar cada solicitud con un id monótonamente creciente',
  );
  assert.match(
    salesPageSource,
    /if \(requestId !== requestSeqRef\.current\) return;/,
    'una respuesta rezagada debe descartarse antes de setItems/setMetrics',
  );
  assert.match(
    salesPageSource,
    /requestId !== requestSeqRef\.current \|\| controller\.signal\.aborted/,
    'el catch debe ignorar respuestas obsoletas y abortos (no setear fetchError)',
  );
  assert.match(
    salesPageSource,
    /if \(requestId === requestSeqRef\.current && !controller\.signal\.aborted\) \{\s*\n\s*setIsLoading\(false\);/,
    'setIsLoading(false) solo debe ejecutarse si la solicitud sigue siendo la vigente y no fue abortada',
  );
});

test('T42 R2.18: el effect de fetchOrders limpia abortando la solicitud en vuelo (unmount / cambio de listState)', () => {
  const salesPageSource = fs.readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');

  const effectIdx = salesPageSource.indexOf('void fetchOrders(listState);');
  assert.notEqual(effectIdx, -1, 'el effect debe seguir disparando fetchOrders(listState) en cada listState');
  const effectBlock = salesPageSource.slice(effectIdx, effectIdx + 400);
  assert.match(
    effectBlock,
    /return \(\) => \{\s*\n\s*ordersAbortRef\.current\?\.abort\(\);/,
    'la limpieza del effect debe abortar la solicitud en vuelo',
  );
  assert.match(
    salesPageSource,
    /\}, \[fetchOrders, listState\]\);/,
    'el effect debe seguir dependiendo de [fetchOrders, listState] (se refire ante cada cambio de filtros/página)',
  );
});

test('T42 (b): buildSalesQueryParams reenvía page/limit al backend y NUNCA phase (SalesOrdersQuery no lo acepta)', () => {
  const mod = loadSalesPageModule();
  const base = {
    state: 'ALL',
    search: '',
    selectedOrigins: [] as string[],
    channelFilter: 'ALL' as const,
  };

  // Sin paginación explícita no se añaden (compatibilidad con llamadas existentes).
  const legacy = mod.buildSalesQueryParams(base);
  assert.equal(legacy.has('page'), false);
  assert.equal(legacy.has('limit'), false);

  // Con paginación: page y limit viajan como strings (el backend los soporta).
  const paged = mod.buildSalesQueryParams({ ...base, page: 3, pageSize: 25 });
  assert.equal(paged.get('page'), '3');
  assert.equal(paged.get('limit'), '25');

  const first = mod.buildSalesQueryParams({ ...base, page: 1, pageSize: 10 });
  assert.equal(first.get('page'), '1');
  assert.equal(first.get('limit'), '10');

  // phase NUNCA se reenvía: GET /sales/orders acepta state, search, source,
  // channel, documentTypeId, page, limit, dateFrom, dateTo — no phase
  // (verificado en get-orders.query.ts SalesOrdersQuery).
  const withPhase = mod.buildSalesQueryParams({
    ...base,
    page: 1,
    pageSize: 10,
    phaseFilter: 'ALISTAR',
  } as any);
  assert.equal(withPhase.has('phase'), false);
  assert.equal(withPhase.get('page'), '1');
  assert.equal(withPhase.get('limit'), '10');
});

test('T42 (b): el servidor posee la ventana de página — sin doble paginación en cliente y total desde metrics', () => {
  const source = fs.readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');

  // La ventana ya viene cortada por el servidor (page/limit): el slice cliente
  // sobre visibleOrders desaparece (con ventana de pageSize, un slice
  // (page-1)*pageSize dejaría la página 2 en vacío).
  assert.doesNotMatch(
    source,
    /visibleOrders\.slice\(/,
    'el cliente no debe volver a cortar: la ventana ya la corta el servidor',
  );
  assert.doesNotMatch(
    source,
    /const paginatedOrders = useMemo/,
    'desaparece el memo de paginación client-side',
  );

  // La ventana filtrada se pasa tal cual y el total de la paginación sale de
  // metrics (state-metric para filtro de estado, total global para «Todas»).
  assert.match(source, /paginatedOrders=\{visibleOrders\}/);
  assert.match(source, /totalItems=\{listTotal\}/);
  assert.match(source, /const listTotal = useMemo/);
  assert.match(source, /case 'REVIEW_REQUIRED':\s*return metrics\.reviewReq;/);
  assert.match(source, /default:\s*return metrics\.total;/);
});

test('T42 (b): SalesOrdersTableCard honra totalItems y conserva el fallback a items.length', () => {
  const mod = loadSalesPageModule();
  const rows = [makeOrder({ id: 'o-total', orderNumber: '#1901' })];
  const baseProps = {
    items: rows,
    paginatedOrders: rows,
    isLoading: false,
    reconcilingId: null,
    currentPage: 1,
    pageSize: 10,
    onPageChange: () => {},
    onPageSizeChange: () => {},
    onViewOrder: () => {},
    onReconcile: () => {},
  };

  const withTotal = renderToStaticMarkup(
    React.createElement(mod.SalesOrdersTableCard, { ...baseProps, totalItems: 430 }),
  );
  assert.match(
    withTotal,
    /<strong[^>]*>430<\/strong>/,
    'con totalItems explícito la paginación muestra ese total',
  );

  const compat = renderToStaticMarkup(
    React.createElement(mod.SalesOrdersTableCard, baseProps),
  );
  assert.match(
    compat,
    /<strong[^>]*>1<\/strong>/,
    'sin totalItems sigue usando items.length (compatibilidad)',
  );
});

test('modality badge: detects BSale Redes composite districts and Lima Provincias while keeping Lima Metro/Callao as Envío a Lima', () => {
  const mod = loadSalesPageModule();
  const baseBsale = {
    shopifyOrderId: null,
    source: 'BSALE',
    channel: 'REDES',
    documentTypeId: 45,
    shippingServiceVariantId: null,
    shippingCarrier: null,
    customerProvince: null,
  };

  const provinciaOrders = [
    makeOrder({ ...baseBsale, id: 'tk-2005', orderNumber: 'TK05-2005', customerDistrict: 'Abancay, Apurímac', customerCarrierHint: 'SHALOM' }),
    makeOrder({ ...baseBsale, id: 'tk-2004', orderNumber: 'TK05-2004', customerDistrict: 'Concepción, Junín' }),
    makeOrder({ ...baseBsale, id: 'tk-2006', orderNumber: 'TK05-2006', customerDistrict: 'Tacna, Tacna' }),
    makeOrder({ ...baseBsale, id: 'tk-2007', orderNumber: 'TK05-2007', shippingServiceVariantId: 454, customerCarrierHint: 'OLVA AGENCIA', customerDistrict: 'Arequipa' }),
    makeOrder({ ...baseBsale, id: 'tk-2008', orderNumber: 'TK05-2008', customerDistrict: 'Marcona, Nazca, Ica' }),
    makeOrder({ ...baseBsale, id: 'tk-2009', orderNumber: 'TK05-2009', customerDistrict: 'Sullana, Piura' }),
    makeOrder({ ...baseBsale, id: 'tk-1993', orderNumber: 'TK05-1993', customerDistrict: '( Ayacucho -Huamanga )' }),
    makeOrder({ ...baseBsale, id: 'tk-1997', orderNumber: 'TK05-1997', customerDistrict: 'Wanchaq - cusco' }),
    makeOrder({ ...baseBsale, id: 'tk-2000', orderNumber: 'TK05-2000', customerProvince: 'Lima', customerDistrict: 'Barranca, Lima' }),
    makeOrder({ ...baseBsale, id: 'tk-1989', orderNumber: 'TK05-1989', customerDistrict: 'Lima / Huaura / Huaura / Huaura' }),
    makeOrder({ id: 'sh-1782', orderNumber: '#1782', documentTypeId: 50, shippingServiceVariantId: 453, customerProvince: 'Lima (departamento)', customerDistrict: 'Barranca' }),
    makeOrder({ id: 'sh-1795', orderNumber: '#1795', documentTypeId: 50, shippingServiceVariantId: 453, customerProvince: 'Lima (departamento)', customerDistrict: 'Chancay' }),
  ];

  const limaOrders = [
    makeOrder({ id: 'sh-1783', orderNumber: '#1783', documentTypeId: 50, shippingServiceVariantId: 453, customerProvince: 'Lima (provincia)', customerDistrict: 'Villa El Salvador' }),
    makeOrder({ id: 'sh-1773', orderNumber: '#1773', documentTypeId: 50, shippingServiceVariantId: 453, customerProvince: 'Lima (departamento)', customerDistrict: 'Villa María del Triunfo' }),
    makeOrder({ id: 'sh-olivos', orderNumber: '#1784', documentTypeId: 50, shippingServiceVariantId: 453, customerProvince: 'Lima', customerDistrict: 'Los Olivos' }),
    makeOrder({ id: 'sh-callao', orderNumber: '#1785', documentTypeId: 50, shippingServiceVariantId: 453, customerProvince: 'Callao', customerDistrict: 'Ventanilla' }),
  ];

  const allOrders = [...provinciaOrders, ...limaOrders];
  const html = renderToStaticMarkup(
    React.createElement(mod.SalesOrdersTableCard, {
      items: allOrders,
      paginatedOrders: allOrders,
      isLoading: false,
      reconcilingId: null,
      currentPage: 1,
      pageSize: 25,
      onPageChange: () => {},
      onPageSizeChange: () => {},
      onViewOrder: () => {},
      onReconcile: () => {},
    }),
  );

  assert.equal((html.match(/Envío a Provincia/g) ?? []).length, provinciaOrders.length);
  assert.equal((html.match(/Envío a Lima/g) ?? []).length, limaOrders.length);

  // Carrier resolution stays consistent for TK05-2007 (OLVA AGENCIA + 454) and TK05-2005 (SHALOM + null)
  assert.equal(mod.resolveDisplayCarrier(provinciaOrders[3]), 'olva');
  assert.equal(mod.resolveDisplayCarrier(provinciaOrders[0]), 'shalom');
});
