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
const WEB_SRC_DIR = path.resolve(__dirname, '../..');
const SIDEBAR_SOURCE = fs.readFileSync(path.join(__dirname, 'sidebar.tsx'), 'utf8');

function loadSidebarModule(): Record<string, any> {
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
      usePathname: () => '/sales',
      useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
    },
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

  return compileAndLoad(path.join(__dirname, 'sidebar.tsx'));
}

test('T42: el badge del sidebar consume el conteo ligero /api/sales/review-queue/count, no la cola completa', () => {
  assert.match(
    SIDEBAR_SOURCE,
    /fetch\('\/api\/sales\/review-queue\/count'/,
    'debe pedir el endpoint de conteo ({count})',
  );
  assert.doesNotMatch(
    SIDEBAR_SOURCE,
    /fetch\('\/api\/sales\/review-queue'/,
    'queda prohibido descargar la cola completa en cada navegación (solo se usaba data.length)',
  );
  assert.match(
    SIDEBAR_SOURCE,
    /typeof data\.count === 'number'/,
    'el valor debe salir de data.count (respuesta {count})',
  );
  assert.match(
    SIDEBAR_SOURCE,
    /setPendingReviewsCount\(data\.count\)/,
    'setPendingReviewsCount debe recibir data.count',
  );
});

test('T42: el effect del badge limpia con flag cancelled por R2.21 y sigue por pathname', () => {
  assert.match(SIDEBAR_SOURCE, /let cancelled = false;/, 'flag cancelled declarado');
  assert.match(
    SIDEBAR_SOURCE,
    /if \(!cancelled && data && typeof data\.count === 'number'\)/,
    'la respuesta no aplica estados si el efecto ya se limpió',
  );
  assert.match(
    SIDEBAR_SOURCE,
    /return \(\) => \{\s*cancelled = true;\s*\};/,
    'la limpieza marca cancelled = true',
  );
  assert.match(
    SIDEBAR_SOURCE,
    /}, \[pathname\]\);/,
    'el effect sigue dependiendo de [pathname] (se refire en cada navegación)',
  );
});

test('T42: el sidebar renderiza navegación, perfil y badge sin cambios visibles', () => {
  const mod = loadSidebarModule();
  assert.equal(typeof mod.Sidebar, 'function', 'Sidebar debe seguir exportándose');

  const html = renderToStaticMarkup(
    React.createElement(mod.Sidebar, {
      user: { role: 'Ow', fullName: 'Dirección Test', email: 'direccion@fuse.test' } as any,
    }),
  );

  assert.match(html, /FUSE APPAREL/);
  assert.match(html, /aria-label="Secciones"/);
  assert.match(html, /Almacén Lima Norte/);
  assert.match(html, /Dirección Test/);
  assert.match(html, /Dirección/);
});
