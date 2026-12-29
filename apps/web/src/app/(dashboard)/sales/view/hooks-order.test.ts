import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * T35 — Regresión de orden de hooks en SalesViewPage (Rules of Hooks).
 *
 * Contexto (caíz ya diagnosticado por A/B + stack de CDP, no re-diagnosticar):
 * un useEffect declarado DESPUÉS de los early returns de render
 * (`if (notFound)` / `if (!order)`) registra hooks solo en la segunda carga
 * (cuando `order` ya tiene valor) → React error #310 «Rendered more hooks than
 * during the previous render» → «Application error: a client-side exception has
 * occurred while loading…» en /sales/view?uuid=... en builds de producción.
 *
 * Esta suite lee el fuente de `page.tsx` directamente — misma técnica que
 * naysha-invariants.test.ts / delivery-payment.test.ts — para que el orden de
 * hooks se verifique SIEMPRE, sin Docker y sin renderizar.
 *
 * Invariante: dentro del cuerpo de `SalesViewPage`, a partir del primer guard
 * de render (`if (notFound)`) hasta el final del componente, NO se declara
 * NINGÚN hook de React.
 */
const source = readFileSync(fileURLToPath(new URL('./page.tsx', import.meta.url)), 'utf8');
const lines = source.split('\n');

const HOOK_NAMES = [
  'useState',
  'useReducer',
  'useEffect',
  'useLayoutEffect',
  'useMemo',
  'useCallback',
  'useRef',
  'useContext',
  'useId',
  'useImperativeHandle',
  'useDebugValue',
  'useTransition',
  'useDeferredValue',
  'useSyncExternalStore',
  'useOptimistic',
  'useActionState',
  'useFormStatus',
];
const HOOK_CALL_RE = new RegExp(`\\b(?:${HOOK_NAMES.join('|')})\\s*\\(`);

test('SalesViewPage: 0 hooks de React declarados después de los early returns de render', () => {
  const componentStart = lines.findIndex((line) =>
    /^export default function SalesViewPage\b/.test(line),
  );
  assert.notEqual(
    componentStart,
    -1,
    'No se encontró `export default function SalesViewPage` en page.tsx',
  );

  // Primer guard de render del componente: `if (notFound) { return (…) }`.
  const notFoundGuard = lines.findIndex(
    (line, i) => i > componentStart && /^\s*if \(notFound\) \{\s*$/.test(line),
  );
  assert.notEqual(
    notFoundGuard,
    -1,
    'No se encontró el guard de render `if (notFound) {` en SalesViewPage',
  );

  // Segundo guard de render: `if (!order) { return (…) }` (la carga inicial).
  const orderGuard = lines.findIndex(
    (line, i) => i > notFoundGuard && /^\s*if \(!order\) \{\s*$/.test(line),
  );
  assert.notEqual(
    orderGuard,
    -1,
    'No se encontró el guard de render `if (!order) {` en SalesViewPage',
  );

  // SalesViewPage es la última declaración del archivo (termina en el EOF):
  // escanear hasta EOF equivale a escanear el cuerpo del componente.
  const offenders: string[] = [];
  for (let i = notFoundGuard; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    // Ignora líneas que son solo comentario (no son declaraciones de hook).
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
      continue;
    }
    if (HOOK_CALL_RE.test(lines[i])) {
      offenders.push(`L${i + 1}: ${trimmed}`);
    }
  }

  assert.deepEqual(
    offenders,
    [],
    'Hooks de React declarados DESPUÉS de los early returns `if (notFound)`/`if (!order)` ' +
      'de SalesViewPage (React #310 «Rendered more hooks than during the previous render»): ' +
      (offenders.length > 0 ? offenders.join(' | ') : 'ninguno'),
  );
});

test('fichaFleteRaw se coacciona con String( antes de cualquier .trim() (quoteTariffPen JSONB numérico)', () => {
  // T22 documenta que quoteTariffPen puede llegar como número crudo («22»)
  // desde el JSONB: un valor numérico en fichaFleteRaw hacía lanzar TypeError
  // EN RENDER en cada .trim() → «Application error: a client-side exception».
  const declIdx = lines.findIndex((line) => /const fichaFleteRaw =/.test(line));
  assert.notEqual(declIdx, -1, 'No se encontró la declaración `const fichaFleteRaw =` en page.tsx');
  assert.match(
    lines[declIdx],
    /const fichaFleteRaw = isRecojo \? 'S\/ 0\.00' : String\(order\.quoteTariffPen \|\| quote\.amount\);/,
    'fichaFleteRaw debe coaccionarse con String( order.quoteTariffPen || quote.amount ): ' +
      'quoteTariffPen puede ser numérico y .trim() en render lanzaría TypeError',
  );
  // La coacción ocurre EN la declaración, es decir antes de cualquier .trim().
  const trimIdx = lines.findIndex((line, i) => i > declIdx && /fichaFleteRaw\.trim\(\)/.test(line));
  assert.notEqual(trimIdx, -1, 'Se esperaba al menos un `.trim()` posterior sobre fichaFleteRaw');
});
