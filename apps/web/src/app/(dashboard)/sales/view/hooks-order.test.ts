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

/* ──────────────────────────────────────────────────────────────────────────
 * T48 (S1) — A1/A2: TDZ en el efecto de la cotización Shalom y
 * `setNotFound(true)` sin limpiar el pedido.
 *
 * El efecto de la tarifa Shalom se declaró ANTES de los guards de render
 * (commit bdb6abf) para no volver a romper React #310, pero su CALLBACK lee
 * `envioCarrier`/`effectiveZona`/`effectiveBulto`, consts declaradas DESPUÉS
 * de `if (notFound)` / `if (!order)`. Si el render hace early-return en ese
 * guard, el closure conserva ese binding en TDZ y, cuando las deps cambian
 * (refreshData / sondeo de 3 s), el callback lanza
 * `ReferenceError: Cannot access 'envioCarrier' before initialization`.
 *
 * El escenario que abre la puerta es A2: `refreshData` puede ejecutar
 * `setNotFound(true)` dejando `order` cargado (estado inconsistente).
 *
 * Estas pruebas ejecutan el TEXTO REAL del callback dentro de un harness que
 * replica el orden léxico de `SalesViewPage` (guards y consts en su sitio),
 * de modo que el fallo se reproduce con el código de producción, no con una
 * copia reescrita a mano.
 * ────────────────────────────────────────────────────────────────────────── */

const SHALOM_QUOTE_BODY_MARKER =
  /body: JSON\.stringify\(\{ carrier: 'shalom', bulto: effectiveBulto, zona: effectiveZona \}\)/;

interface ShalomQuoteEffect {
  /** Líneas del cuerpo del callback (sin `useEffect(() => {` ni su cierre). */
  body: string[];
  /** Identificadores del array de deps, en orden. */
  deps: string[];
}

function findSalesViewComponentStart(): number {
  const componentStart = lines.findIndex((line) =>
    /^export default function SalesViewPage\b/.test(line),
  );
  assert.notEqual(
    componentStart,
    -1,
    'No se encontró `export default function SalesViewPage` en page.tsx',
  );
  return componentStart;
}

function findNotFoundRenderGuard(): number {
  const notFoundGuard = lines.findIndex(
    (line, i) => i > findSalesViewComponentStart() && /^\s*if \(notFound\) \{\s*$/.test(line),
  );
  assert.notEqual(
    notFoundGuard,
    -1,
    'No se encontró el guard de render `if (notFound) {` en SalesViewPage',
  );
  return notFoundGuard;
}

function extractShalomQuoteEffect(): ShalomQuoteEffect {
  const markerIdx = lines.findIndex((line) => SHALOM_QUOTE_BODY_MARKER.test(line));
  assert.notEqual(markerIdx, -1, 'No se encontró el body de la cotización Shalom en page.tsx');

  let start = markerIdx;
  while (start >= 0 && !/^\s*useEffect\(\(\) => \{\s*$/.test(lines[start])) start--;
  assert.notEqual(start, -1, 'No se encontró el `useEffect(() => {` que envuelve la cotización Shalom');

  let end = start + 1;
  let deps: string[] | null = null;
  while (end < lines.length) {
    const match = lines[end].match(/^\s*\}, \[(.*)\]\);\s*$/);
    if (match) {
      deps = match[1]
        .split(',')
        .map((dep) => dep.trim())
        .filter(Boolean);
      break;
    }
    end++;
  }
  assert.ok(deps !== null, 'No se encontró el cierre `}, [...]` del efecto de cotización Shalom');
  return { body: lines.slice(start + 1, end), deps: deps as string[] };
}

interface ShalomQuoteHarnessDeps {
  order: { documentTypeId: number; deliveryMode?: string | null } | null;
  notFound: boolean;
  envioCarrier: string;
  effectiveBulto: string;
  effectiveZona: string;
  isOperationalPickup: (documentTypeId: number, deliveryMode?: string | null) => boolean;
  fetch: (url: string, init?: unknown) => Promise<unknown>;
  onTariff: (value: unknown) => void;
  onLoading: (value: unknown) => void;
}

interface ShalomQuoteScenario {
  phase: 'notFound' | 'loading' | 'full';
  effect: () => unknown;
}

/**
 * Replica el orden léxico de `SalesViewPage`: el efecto se declara ANTES de
 * los guards de render y `envioCarrier`/`effectiveBulto`/`effectiveZona`
 * DESPUÉS, de modo que un render que retorna en `if (notFound)` deja el
 * closure apuntando a un binding en TDZ (igual que en producción).
 */
function buildShalomQuoteHarness(
  body: string[],
): (deps: ShalomQuoteHarnessDeps) => ShalomQuoteScenario {
  const source = [
    'return function renderScenario(deps) {',
    '  // Estado declarado ANTES de los guards de render (useState en page.tsx).',
    '  const { order, notFound } = deps;',
    '  const isOperationalPickup = deps.isOperationalPickup;',
    '  const setShalomTariffPen = deps.onTariff;',
    '  const setShalomQuoteLoading = deps.onLoading;',
    '  const fetch = deps.fetch;',
    '  // El efecto se registra ANTES de los guards: este closure pertenece al',
    '  // scope del render, igual que en React.',
    '  const effect = function () {',
    ...body,
    '  };',
    '  // Guards de render de page.tsx, en el mismo orden.',
    '  if (notFound) return { phase: "notFound", effect: effect };',
    '  if (!order) return { phase: "loading", effect: effect };',
    '  // consts declaradas DESPUÉS de los guards en page.tsx:',
    '  // envioCarrier / effectiveZona / effectiveBulto.',
    '  const envioCarrier = deps.envioCarrier;',
    '  const effectiveBulto = deps.effectiveBulto;',
    '  const effectiveZona = deps.effectiveZona;',
    '  return { phase: "full", effect: effect };',
    '};',
  ].join('\n');
  return new Function(source)() as (deps: ShalomQuoteHarnessDeps) => ShalomQuoteScenario;
}

test('A1: el callback del efecto Shalom no toca consts post-guard cuando el render retornó por notFound', () => {
  const { body } = extractShalomQuoteEffect();
  const renderScenario = buildShalomQuoteHarness(body);
  const observed = { fetch: [] as string[], tariff: [] as unknown[], loading: [] as unknown[] };

  // Estado inconsistente de A2: notFound=true CON el pedido todavía cargado.
  const scenario = renderScenario({
    order: { documentTypeId: 1, deliveryMode: null },
    notFound: true,
    envioCarrier: 'shalom',
    effectiveBulto: 'caja_m',
    effectiveZona: 'provincia',
    isOperationalPickup: () => false,
    fetch: (url) => {
      observed.fetch.push(String(url));
      return Promise.resolve({ ok: false, json: async () => ({}) });
    },
    onTariff: (value) => observed.tariff.push(value),
    onLoading: (value) => observed.loading.push(value),
  });

  assert.equal(
    scenario.phase,
    'notFound',
    'El render debe hacer early-return en el guard `if (notFound)` (pedido cargado)',
  );

  // RED (A1): sin el guard `notFound` en el callback, esta línea lanza
  //   ReferenceError: Cannot access 'envioCarrier' before initialization
  scenario.effect();

  assert.deepEqual(
    observed.fetch,
    [],
    'El efecto no debe cotizar cuando el render hizo early-return por notFound',
  );
  assert.deepEqual(observed.tariff, [], 'No debe tocarse la tarifa Shalom en un render notFound');
  assert.deepEqual(observed.loading, [], 'No debe tocarse el spinner de cotización en un render notFound');
});

test('A1: `notFound` forma parte de las deps del efecto Shalom', () => {
  const { deps } = extractShalomQuoteEffect();
  assert.ok(
    deps.includes('notFound'),
    'deps del efecto Shalom deben incluir `notFound` para re-evaluar el guard al cambiar el estado: ' +
      `[${deps.join(', ')}]`,
  );
});

test('A1: el callback protege las consts post-guard con el guard `notFound` y no lee ninguna otra', () => {
  const { body } = extractShalomQuoteEffect();
  const notFoundGuard = findNotFoundRenderGuard();

  // Consts del cuerpo del componente declaradas DESPUÉS del guard `if (notFound)`.
  const postGuardConsts = new Set<string>();
  for (let i = notFoundGuard + 1; i < lines.length; i++) {
    const match = lines[i].match(/^  const ([A-Za-z_$][A-Za-z0-9_$]*)/);
    if (match) postGuardConsts.add(match[1]);
  }

  // Sin literales de cadena (p. ej. '/api/shipping/quote') para no confundir
  // contenido de string con identificadores leídos.
  const codeOnly = body
    .join('\n')
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/`(?:[^`\\]|\\.)*`/g, '``');
  const identifiers = codeOnly.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) ?? [];
  const readPostGuard = [...new Set(identifiers.filter((id) => postGuardConsts.has(id)))].sort();

  assert.deepEqual(
    readPostGuard,
    ['effectiveBulto', 'effectiveZona', 'envioCarrier'],
    'El callback solo puede leer estas consts post-guard (ya protegidas por el guard `notFound`); ' +
      'cualquier otra implica TDZ en un render que retorna temprano',
  );

  const guardIdx = body.findIndex((line) => /\bnotFound\b/.test(line));
  assert.notEqual(
    guardIdx,
    -1,
    'El callback debe leer `notFound` (useState previo a los guards) antes de tocar cualquier const post-guard',
  );
  const firstReadIdx = body.findIndex((line) =>
    readPostGuard.some((id) => new RegExp(`\\b${id}\\b`).test(line)),
  );
  assert.notEqual(
    firstReadIdx,
    -1,
    'Se esperaba al menos una lectura de las consts post-guard protegidas',
  );
  assert.ok(
    guardIdx < firstReadIdx,
    `El guard \`notFound\` (L${guardIdx}) debe anteceder a la primera lectura post-guard (L${firstReadIdx})`,
  );
});

test('A1/PRESERVE: con pedido cargado y notFound=false el efecto Shalom cotiza con bulto/zona reales', async () => {
  const { body } = extractShalomQuoteEffect();
  const renderScenario = buildShalomQuoteHarness(body);
  const requests: Array<{ url: string; body: string | undefined }> = [];

  const scenario = renderScenario({
    order: { documentTypeId: 1, deliveryMode: null },
    notFound: false,
    envioCarrier: 'shalom',
    effectiveBulto: 'caja_m',
    effectiveZona: 'provincia',
    isOperationalPickup: () => false,
    fetch: (url, init) => {
      requests.push({ url: String(url), body: (init as { body?: string } | undefined)?.body });
      return Promise.resolve({ ok: true, json: async () => ({ tariffPen: 23 }) });
    },
    onTariff: () => {},
    onLoading: () => {},
  });

  assert.equal(scenario.phase, 'full');
  scenario.effect();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(requests.length, 1, 'Debe pedirse exactamente una cotización Shalom');
  assert.equal(requests[0].url, '/api/shipping/quote');
  assert.deepEqual(JSON.parse(requests[0].body ?? '{}'), {
    carrier: 'shalom',
    bulto: 'caja_m',
    zona: 'provincia',
  });
});

test('A1/PRESERVE: con carrier != shalom el efecto limpia la tarifa y no cotiza', () => {
  const { body } = extractShalomQuoteEffect();
  const renderScenario = buildShalomQuoteHarness(body);
  const observed = { fetch: 0, tariff: [] as unknown[], loading: [] as unknown[] };

  const scenario = renderScenario({
    order: { documentTypeId: 1, deliveryMode: null },
    notFound: false,
    envioCarrier: 'olva',
    effectiveBulto: 'caja_m',
    effectiveZona: 'lima',
    isOperationalPickup: () => false,
    fetch: () => {
      observed.fetch += 1;
      return Promise.resolve({ ok: false, json: async () => ({}) });
    },
    onTariff: (value) => observed.tariff.push(value),
    onLoading: (value) => observed.loading.push(value),
  });

  scenario.effect();
  assert.equal(observed.fetch, 0, 'Olva no debe llamar al endpoint de cotización Shalom');
  assert.deepEqual(observed.tariff, [null], 'La tarifa Shalom debe limpiarse al no ser courier Shalom');
  assert.deepEqual(observed.loading, [false], 'El spinner de cotización debe apagarse');
});

test('A2: toda rama que pone `notFound = true` limpia también order y shipment', () => {
  const setters = lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => /setNotFound\(true\)/.test(line));

  assert.ok(setters.length > 0, 'Se esperaba al menos una rama que ejecute setNotFound(true)');

  const offenders: string[] = [];
  for (const { index } of setters) {
    // Ventana: las últimas líneas no vacías/no comentario antes del setNotFound(true).
    const preceding: string[] = [];
    for (let i = index - 1; i >= 0 && preceding.length < 4; i--) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith('//')) continue;
      preceding.push(trimmed);
    }
    const clearsOrder = preceding.some((line) => /setOrder\(null\)/.test(line));
    const clearsShipment = preceding.some((line) => /setShipment\(null\)/.test(line));
    if (!clearsOrder || !clearsShipment) {
      offenders.push(
        `L${index + 1} (order: ${clearsOrder ? 'ok' : 'SIN LIMPIAR'}, shipment: ${
          clearsShipment ? 'ok' : 'SIN LIMPIAR'
        })`,
      );
    }
  }

  assert.deepEqual(
    offenders,
    [],
    'Combinación inconsistente notFound=true + pedido cargado (dispara el TDZ de A1): ' +
      `setNotFound(true) sin setOrder(null)/setShipment(null) en ${offenders.join(', ')}`,
  );
});

test('A2/recíproca: la rama EXITOSA de refreshData limpia notFound (la pantalla se recupera sola)', () => {
  const falseIdx = lines.findIndex(
    (line) => !line.trim().startsWith('//') && /setNotFound\(false\)/.test(line),
  );
  assert.notEqual(
    falseIdx,
    -1,
    'INV: refreshData debe ejecutar `setNotFound(false)` cuando el pedido SÍ se encuentra; sin eso, ' +
      'un fallo transitorio de recarga (red/401/500) deja la pantalla en «No se encontró el pedido» ' +
      'para un pedido que sí existe',
  );

  const refreshIdx = lines.findIndex((line) => /const refreshData = async \(\) => \{/.test(line));
  assert.notEqual(refreshIdx, -1, 'No se encontró `refreshData` en page.tsx');
  const notFoundGuardIdx = lines.findIndex(
    (line, i) => i > refreshIdx && /^\s*if \(!found\) \{\s*$/.test(line),
  );
  assert.notEqual(notFoundGuardIdx, -1, 'No se encontró el guard `if (!found)` en refreshData');
  assert.ok(
    falseIdx > notFoundGuardIdx,
    '`setNotFound(false)` debe estar en la RAMA EXITOSA (después del guard `if (!found)` de L' +
      `${notFoundGuardIdx + 1}); está en L${falseIdx + 1}`,
  );

  // Antes de `setOrder(found)`: ningún frame debe renderizar notFound + pedido cargado.
  const setOrderIdx = lines.findIndex(
    (line, i) =>
      i > notFoundGuardIdx &&
      !line.trim().startsWith('//') &&
      /setOrder\(found\)/.test(line),
  );
  assert.notEqual(setOrderIdx, -1, 'No se encontró `setOrder(found)` en refreshData');
  assert.ok(
    falseIdx < setOrderIdx,
    '`setNotFound(false)` (L' +
      `${falseIdx + 1}) debe preceder a \`setOrder(found)\` (L${setOrderIdx + 1}) para no renderizar ` +
      'nunca notFound=true junto a un pedido cargado',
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
