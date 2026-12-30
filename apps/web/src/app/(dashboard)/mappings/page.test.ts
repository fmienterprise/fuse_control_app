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
const MAPPINGS_PAGE_SOURCE = fs.readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');

function loadMappingsPageModule(): Record<string, any> {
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
    new Response(JSON.stringify({ items: [], metrics: {} }), {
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

/** Bloque de código del `onChange` del input de búsqueda (testid único). */
function searchInputOnChangeBlock(): string {
  const inputIdx = MAPPINGS_PAGE_SOURCE.indexOf('data-testid="mappings-search-input"');
  assert.notEqual(inputIdx, -1, 'No se encontró el input mappings-search-input en page.tsx');
  const block = MAPPINGS_PAGE_SOURCE.slice(inputIdx, inputIdx + 900);
  const onChangeIdx = block.indexOf('onChange={');
  assert.notEqual(onChangeIdx, -1, 'El input de búsqueda no expone onChange');
  return block.slice(onChangeIdx, block.indexOf('className=', onChangeIdx));
}

test('T42: el input de búsqueda difiere el refetch (schedule 300ms) y no consulta el servidor en cada tecla', () => {
  const onChangeBlock = searchInputOnChangeBlock();

  assert.match(
    onChangeBlock,
    /searchController\.schedule\(next\)/,
    'onChange debe programar el fetch con el controlador debounced, no dispararlo en cada tecla',
  );
  assert.doesNotMatch(
    onChangeBlock,
    /fetchMappings\(/,
    'onChange no debe llamar fetchMappings directamente (eso refrescaba la colección completa por tecla)',
  );
  // El estado `search` se sigue actualizando al instante: el filtro cliente
  // (filteredItems) pinta los mismos resultados visibles sin esperar la red.
  assert.match(
    onChangeBlock,
    /setSearch\(next\)/,
    'setSearch(next) debe seguir siendo inmediato para que el filtro cliente no cambie',
  );
});

test('T42: reutiliza createDebouncedSearchController (SALES_SEARCH_DEBOUNCE_MS) con cleanup al desmontar', () => {
  assert.match(
    MAPPINGS_PAGE_SOURCE,
    /import \{[^}]*createDebouncedSearchController,[^}]*SALES_SEARCH_DEBOUNCE_MS[^}]*\} from '\.\.\/sales\/sales-table';/,
    'debe importarse el controlador debounced ya existente de la lista de ventas',
  );
  assert.match(
    MAPPINGS_PAGE_SOURCE,
    /createDebouncedSearchController\(/,
    'debe construirse el controlador con createDebouncedSearchController',
  );
  assert.match(
    MAPPINGS_PAGE_SOURCE,
    /SALES_SEARCH_DEBOUNCE_MS\)/,
    'el delay debe ser SALES_SEARCH_DEBOUNCE_MS (300 ms), el mismo de la lista de ventas',
  );

  const cleanupIdx = MAPPINGS_PAGE_SOURCE.indexOf('searchController.cancel();');
  assert.notEqual(cleanupIdx, -1, 'debe existir una limpieza que cancele el timer pendiente');
  const cleanupBlock = MAPPINGS_PAGE_SOURCE.slice(
    Math.max(0, cleanupIdx - 120),
    cleanupIdx + 60,
  );
  assert.match(
    cleanupBlock,
    /return \(\) => \{[\s\S]*searchController\.cancel\(\);/,
    'la limpieza del effect debe cancelar el debounce al desmontar',
  );
  assert.match(
    MAPPINGS_PAGE_SOURCE,
    /}, \[searchController\]\);/,
    'el effect de limpieza debe depender de [searchController]',
  );
});

test('T42: cambiar de pastilla de filtro cancela el debounce pendiente y consulta con la búsqueda actual', () => {
  const pillIdx = MAPPINGS_PAGE_SOURCE.indexOf('setFilterStatus(pill.status);');
  assert.notEqual(pillIdx, -1, 'No se encontró el handler de pastillas de filtro');
  const pillBlock = MAPPINGS_PAGE_SOURCE.slice(pillIdx, pillIdx + 400);

  assert.match(
    pillBlock,
    /searchController\.cancel\(\);/,
    'al elegir una pastilla debe cancelarse el fetch debounced pendiente (la consulta inmediata ya incluye la búsqueda actual)',
  );
  assert.match(
    pillBlock,
    /void fetchMappings\(pill\.status, search\);/,
    'la pastilla debe seguir consultando de inmediato con la búsqueda actual (resultados idénticos)',
  );
});

test('T42: el filtro cliente sigue pintando al instante — filteredItems conserva la regla sobre `search`', () => {
  // La visualización no depende de la red: filteredItems filtra `items` con el
  // estado `search` que se actualiza en el mismo keystroke (idéntico a antes).
  assert.match(
    MAPPINGS_PAGE_SOURCE,
    /if \(search\.trim\(\)\) \{/,
    'filteredItems debe seguir filtrando client-side por search',
  );
  assert.match(
    MAPPINGS_PAGE_SOURCE,
    /\}, \[items, filterStatus, search\]\);/,
    'el memo de filteredItems debe seguir dependiendo de [items, filterStatus, search]',
  );
});

test('T42: la página de homologación renderiza buscador y pastillas sin cambios visibles', () => {
  const mod = loadMappingsPageModule();
  assert.equal(typeof mod.default, 'function', 'MappingsPage debe seguir siendo el default export');

  const html = renderToStaticMarkup(React.createElement(mod.default));
  assert.match(html, /data-testid="mappings-search-input"/);
  assert.match(html, /data-testid="filter-pill-ALL"/);
  assert.match(html, /data-testid="kpi-confirmed"/);
  assert.match(html, /data-testid="mappings-filtered-count"/);
});
