import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * INV-003 — «El detalle de una venta nunca rompe la pantalla, con cualquier
 * dato que devuelva la API (nulos, números donde se espera texto, fallos de
 * red al recargar).» Origen: bug de producción T35 (React #310 en
 * /sales/view?uuid=…) + hallazgo del pase adversarial sobre bdb6abf.
 *
 * Este archivo ejecuta el TEXTUAL REAL del callback del useEffect de cotización
 * Shalom de page.tsx con la misma estructura de control del componente (los
 * guards `if (notFound)` / `if (!order)` vuelven temprano ANTES de declarar
 * `envioCarrier`/`effectiveZona`/`effectiveBulto`). Un arreglo válido del bug
 * (mover las declaraciones, proteger el callback con notFound, o devolver el
 * efecto tras los guards) deja el test en verde; la posición real de cada pieza
 * se lee del archivo, nunca se hardcodea.
 *
 * ROJO A PROPÓSITO en bdb6abf (y en main): es la especificación ejecutable del
 * corrector de A1. El estado «notFound con order ya cargado» es alcanzable:
 * setNotFound solo recibe `true` (page.tsx:1373/1390/1436) y refreshData corre
 * desde 13 call sites incluido el polling de 3 s de waitingOlvaExtension.
 */
const PAGE = fileURLToPath(
  new URL('../../apps/web/src/app/(dashboard)/sales/view/page.tsx', import.meta.url),
);
const source = readFileSync(PAGE, 'utf8');
const lines = source.split('\n');

const GUARD_NOT_FOUND = lines.findIndex((l, i) => /^\s*if \(notFound\) \{\s*$/.test(l));
const ENVIO_CARRIER_DECL = lines.findIndex((l) => /^\s{2}const envioCarrier\b/.test(l));
const EFFECT_START = (() => {
  // Ancla única: `setShalomQuoteLoading(true)` solo existe dentro del efecto
  // de cotización Shalom (el efecto Olva también hace fetch al mismo endpoint).
  const q = source.indexOf('setShalomQuoteLoading(true)');
  assert.notEqual(q, -1, 'no se encontró setShalomQuoteLoading(true) en page.tsx');
  const start = source.lastIndexOf('useEffect(() => {', q);
  assert.notEqual(start, -1, 'no se encontró el useEffect que contiene el fetch de quote');
  const close = source.slice(q).match(/\}, \[[^\]]*\]\);/);
  assert.ok(close, 'no se encontró el cierre del useEffect de quote');
  return { start, end: q + close.index + close[0].length };
})();

/** Texto REAL del efecto (sin JSX) con useEffect → registro del simulador. */
function effectBlock(): string {
  return source.slice(EFFECT_START.start, EFFECT_START.end).replace('useEffect(', 'registerEffect(');
}

/**
 * Simulador fiel: registra el efecto y declara las consts en la MISMA posición
 * relativa a los guards que el archivo real (leída de arriba).
 */
async function simulate(opts: { notFound: boolean; order: unknown }) {
  // Posiciones INDEPENDIENTES leídas del archivo real: el efecto se registra
  // donde está hoy (antes de los guards) y las consts se declaran donde están
  // hoy (después de los guards). Un arreglo válido mueve cualquiera de las dos
  // y el simulador lo refleja.
  const declsBeforeGuards = ENVIO_CARRIER_DECL > -1 && ENVIO_CARRIER_DECL < GUARD_NOT_FOUND;
  const effectBeforeGuards = EFFECT_START.start < source.indexOf('  if (notFound) {');
  const declBlock = `
  const persistedCarrier = null;
  const envioCarrier = courierChoice ?? persistedCarrier ?? 'preseleccion';
  const resolvedDestinationProvince = null;
  const effectiveZona = zonaChoice ?? 'lima';
  const bultoOptions = [];
  const effectiveBulto = 'caja_xs';`;
  const code = `
export function simulateRender({ order, notFound }) {
  const effects = [];
  const registerEffect = (fn) => effects.push(fn);
  const setShalomTariffPen = () => {};
  const setShalomQuoteLoading = () => {};
  const isOperationalPickup = () => false;
  const preselectedCarrier = () => 'shalom';
  const preselectedZona = () => 'lima';
  const fetch = () => new Promise(() => {});
  const courierChoice = null, shipment = null, zonaChoice = null, bultoChoice = 'caja_xs';
${declsBeforeGuards ? declBlock : ''}
${effectBeforeGuards ? effectBlock() : ''}
  if (notFound) return { screen: 'notfound', effects };
  if (!order) return { screen: 'loading', effects };
${declsBeforeGuards ? '' : declBlock}
${effectBeforeGuards ? '' : effectBlock()}
  return { screen: 'detail', effects };
}
`;
  const mod = await import(
    'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
  );
  return mod.simulateRender(opts);
}

test('INV-003 (ROJO en bdb6abf): notFound con pedido cargado no revienta el efecto Shalom (TDZ)', async () => {
  const rendered = await simulate({
    notFound: true,
    order: { documentTypeId: 50, deliveryMode: null },
  });
  assert.equal(rendered.screen, 'notfound', 'escenario: el render debe salir por if (notFound)');
  assert.equal(rendered.effects.length, 1, 'el efecto Shalom queda registrado en ese render');
  assert.doesNotThrow(
    () => rendered.effects.forEach((fn: () => void) => fn()),
    'INV-003 violada: el callback del efecto accede a envioCarrier/effectiveZona/effectiveBulto ' +
      'antes de inicializarlos → ReferenceError (TDZ) → React desmonta la pantalla del detalle',
  );
});

test('INV-003 (control): con order=null el efecto sale limpio sin tocar las consts de después de los guards', async () => {
  const rendered = await simulate({ notFound: false, order: null });
  assert.equal(rendered.screen, 'loading');
  assert.doesNotThrow(() => rendered.effects.forEach((fn: () => void) => fn()));
});

test('INV-003 (ROJO en bdb6abf): un fallo transitorio de recarga no deja la pantalla en «pedido no encontrado»', () => {
  // refreshData() hace setNotFound(true) ante cualquier fallo de red/401/500
  // y nada lo limpia: para un pedido YA cargado la vista queda permanentemente
  // en «No se encontró el pedido solicitado» (y ese estado es el escenario del
  // test TDZ de arriba).
  assert.match(
    source,
    /setNotFound\(false\)/,
    'INV-003 violada: setNotFound nunca se limpia — tras un fallo transitorio de ' +
      'refreshData la pantalla muestra «No se encontró el pedido» para un pedido que sí existe',
  );
});
