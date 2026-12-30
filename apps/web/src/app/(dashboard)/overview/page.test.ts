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
const OVERVIEW_PAGE_SOURCE = fs.readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');

function loadOverviewPageModule(): Record<string, any> {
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
  };

  (global as any).fetch = async (): Promise<Response> =>
    new Response(JSON.stringify({ items: [], metrics: { total: 0 } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });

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

  return compileAndLoad(path.join(__dirname, 'page.tsx'));
}

test('T42: la página de overview pide una página acotada de pedidos (?limit=8), no la colección completa', () => {
  assert.match(
    OVERVIEW_PAGE_SOURCE,
    /fetch\('\/api\/sales\/orders\?limit=8'/,
    'el listado de overview debe pedir /api/sales/orders?limit=8 (el backend soporta limit)',
  );
  assert.doesNotMatch(
    OVERVIEW_PAGE_SOURCE,
    /fetch\('\/api\/sales\/orders'/,
    'queda prohibido el fetch sin acotar de TODOS los pedidos (descargaba la tabla completa para8 filas)',
  );
});

test('T42: el total global del KPI sale de metrics.total (no de items.length, que con limit=8 mostraría «8 Pedidos»)', () => {
  assert.match(
    OVERVIEW_PAGE_SOURCE,
    /salesData\?\.metrics\?\.total/,
    'total debe derivarse del objeto metrics que devuelve GET /sales/orders',
  );
  assert.doesNotMatch(
    OVERVIEW_PAGE_SOURCE,
    /total: orderItems\.length/,
    'total no puede derivarse de items.length: con la página acotada eso renderizaría el tamaño de la ventana',
  );
});

test('T42: el efecto de overview limpia con flag cancelled por R2.21 (unmount no aplica estados)', () => {
  assert.match(
    OVERVIEW_PAGE_SOURCE,
    /let cancelled = false;/,
    'el efecto debe declarar el flag cancelled',
  );
  assert.match(
    OVERVIEW_PAGE_SOURCE,
    /if \(cancelled\) return;/,
    'el .then debe descartar el resultado si el efecto ya se limpió',
  );
  assert.match(
    OVERVIEW_PAGE_SOURCE,
    /\.finally\(\(\) => \{\s*if \(!cancelled\) setIsLoading\(false\);\s*\}\)/,
    'setIsLoading(false) no debe ejecutarse tras desmontar',
  );
  assert.match(
    OVERVIEW_PAGE_SOURCE,
    /return \(\) => \{\s*cancelled = true;\s*\};/,
    'la limpieza del effect debe marcar cancelled = true',
  );
});

test('T42: los KPIs de modalidad salen de metrics (global) y se conserva la fetch dedicada de catálogo', () => {
  // Corrección del padre: shippingCount/pickupCount son campos AGREGATIVOS
  // de GET /sales/orders (get-orders.query.ts). Con la página acotada a8
  // filas ya no podían derivarse del payload sin mostrar números de
  // modalidad EQUIVOCADOS en el dashboard (antes eran globales).
  assert.match(
    OVERVIEW_PAGE_SOURCE,
    /salesData\?\.metrics\?\.shippingCount/,
    'shippingCount debe leerse de metrics (global)',
  );
  assert.match(
    OVERVIEW_PAGE_SOURCE,
    /salesData\?\.metrics\?\.pickupCount/,
    'pickupCount debe leerse de metrics (global)',
  );
  assert.doesNotMatch(
    OVERVIEW_PAGE_SOURCE,
    /shippingCount: shipping/,
    'ya no se asigna un conteo derivado de la ventana acotada',
  );
  assert.doesNotMatch(
    OVERVIEW_PAGE_SOURCE,
    /const shipping = activeOrders\.filter/,
    'la derivación de modalidad por payload desaparece (vive en el backend)',
  );

  // PRESERVE: fetch dedicada de catálogo (no acepta limit, solo status/search)
  // y totalCatalog desde los metrics de ese endpoint.
  assert.match(
    OVERVIEW_PAGE_SOURCE,
    /fetch\('\/api\/catalog-mappings'/,
    'debe conservarse la fetch dedicada de /api/catalog-mappings para totalCatalog',
  );
  assert.match(
    OVERVIEW_PAGE_SOURCE,
    /catalogData\?\.metrics\?\.total/,
    'totalCatalog debe salir de metrics del endpoint de catálogo',
  );
});

test('T42: la página de overview renderiza KPIs y la tabla sin cambios visibles', () => {
  const mod = loadOverviewPageModule();
  assert.equal(typeof mod.default, 'function', 'OverviewPage debe seguir siendo el default export');

  const html = renderToStaticMarkup(React.createElement(mod.default));
  assert.match(html, />Ventas Shopify</);
  assert.match(html, />A Domicilio</);
  assert.match(html, />Recojos Tienda</);
  assert.match(html, />Catálogo Homologado</);
  assert.match(html, /Ver todas/);
});
