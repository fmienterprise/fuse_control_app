import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Batería adversarial sobre bdb6abf — (a) el useEffect de cotización Shalom
 * movido antes de los early returns (fix T35 / React #310).
 *
 * Casos del pase: transición order=null → cargado, deps, unmount con fetch en
 * vuelo. El crash TDZ (notFound + pedido cargado) vive en
 * tests/invariantes/detalle-venta-no-rompe.test.ts (INV-003, rojo a propósito).
 */
const PAGE = fileURLToPath(
  new URL('../../apps/web/src/app/(dashboard)/sales/view/page.tsx', import.meta.url),
);
const source = readFileSync(PAGE, 'utf8');
const lines = source.split('\n');

const HOOKS = [
  'useState','useReducer','useEffect','useLayoutEffect','useMemo','useCallback','useRef',
  'useContext','useId','useImperativeHandle','useDebugValue','useTransition','useDeferredValue',
  'useSyncExternalStore','useOptimistic','useActionState','useFormStatus',
];
const HOOK_RE = new RegExp(`\\b(?:${HOOKS.join('|')})\\s*\\(`);

test('caso 4: transición order=null → cargado sin variar el nº de hooks (regla #310)', () => {
  const compStart = lines.findIndex((l) => /^export default function SalesViewPage\b/.test(l));
  assert.notEqual(compStart, -1, 'SalesViewPage no encontrada');
  const guard = lines.findIndex((l, i) => i > compStart && /^\s*if \(notFound\) \{\s*$/.test(l));
  assert.notEqual(guard, -1, 'guard if (notFound) no encontrado');
  const offenders: string[] = [];
  for (let i = guard; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) continue;
    if (HOOK_RE.test(lines[i])) offenders.push(`L${i + 1}: ${t}`);
  }
  assert.deepEqual(offenders, [], `hooks declarados tras los early returns (React #310): ${offenders.join(' | ')}`);
});

test('caso 6: las deps del efecto Shalom cubren todos los orígenes de envioCarrier/effective*', () => {
  // Ancla única del efecto Shalom: el efecto Olva también hace fetch al mismo
  // endpoint, por eso se ancla en setShalomQuoteLoading(true) (línea exclusiva).
  const q = source.indexOf('setShalomQuoteLoading(true)');
  assert.notEqual(q, -1, 'setShalomQuoteLoading(true) no encontrado');
  const start = source.lastIndexOf('useEffect(() => {', q);
  const close = source.slice(q).match(/\}, \[([^\]]*)\]\);/);
  assert.ok(close, 'cierre del efecto no encontrado');
  const deps = close[1].split(',').map((d) => d.trim());
  for (const dep of ['order', 'courierChoice', 'shipment', 'zonaChoice', 'bultoChoice']) {
    assert.ok(deps.includes(dep), `falta la dep «${dep}» → el quote no se refresca al cambiar ese estado`);
  }
  // No hace falta más: envioCarrier/effectiveZona/effectiveBulto derivan solo de estos.
  const bloque = source.slice(start, q);
  assert.doesNotMatch(
    bloque,
    /useState|useRef/,
    'el cuerpo del efecto no debe crear estado nuevo (rompería el orden de hooks)',
  );
});

test('caso 8: el fetch del efecto se cancela al desmontar o cambiar de pedido (sin setState huérfano)', () => {
  const q = source.indexOf('setShalomQuoteLoading(true)');
  assert.notEqual(q, -1, 'setShalomQuoteLoading(true) no encontrado');
  const start = source.lastIndexOf('useEffect(() => {', q);
  const close = source.slice(q).match(/\}, \[[^\]]*\]\);/);
  const bloque = source.slice(start, q + (close?.index ?? 0) + (close?.[0].length ?? 0));
  assert.match(bloque, /let cancelled = false/, 'el efecto debe declarar su bandera cancelled');
  assert.match(bloque, /cancelled = true/, 'el cleanup debe marcar cancelled');
  for (const rama of ['if (cancelled) return;', 'if (!cancelled)']) {
    assert.ok(bloque.includes(rama), `las respuestas del fetch deben respetar «${rama}»`);
  }
});

test('caso 5: los demás fetch en vuelo de la página también se cancelan al desmontar', () => {
  // /api/auth/me: bandera cancelled en su useEffect:
  const auth = source.slice(source.indexOf("fetch('/api/auth/me'"));
  const authEff = auth.slice(0, auth.indexOf('}, [') + 60);
  assert.match(authEff, /cancelled = true/, '/api/auth/me debe cancelarse al desmontar');
  // listOrderEvidence: bandera alive:
  const ev = source.slice(source.indexOf('void listOrderEvidence('));
  const evEff = ev.slice(0, ev.indexOf('}, [') + 40);
  assert.match(evEff, /alive = false/, 'listOrderEvidence debe cancelarse al desmontar');
  // courier-document status: bandera alive:
  const cd = source.slice(source.indexOf('void fetchCourierDocumentStatus('));
  const cdEff = cd.slice(0, cd.indexOf('}, [') + 40);
  assert.match(cdEff, /alive = false/, 'fetchCourierDocumentStatus debe cancelarse al desmontar');
});
