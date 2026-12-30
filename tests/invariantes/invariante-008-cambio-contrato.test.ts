import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * INV-008 — «Los botones destructivos (anular despacho, reemitir) solo aparecen
 * en Web 49/50 y con `canSwapOrReissue`.» Origen: regla de negocio / Naysha
 * Chain 6.
 *
 * Su test original es la Chain 6 de `naysha-invariants.test.ts` (y la Chain 6
 * de `shipping-flows.pg-int.spec.ts`, que manda si divergen). Este archivo la
 * trae a `tests/invariantes/` para que el gate `invariantes` cubra las 9
 * invariantes, con una protección MÁS FUERTE que la cadena original: en vez de
 * solo buscar la expresión en el archivo, localiza el condicional JSX que
 * gatea a cada botón por su `data-testid` y exige que EL gate contenga las
 * condiciones — una segunda renderización sin gate o un gate recortado queda
 * en rojo.
 *
 * Alcance (decisión de lectura reportada al orquestador):
 *  - btn-convert-rt-to-shipping (RT→Envío) y btn-convert-shipping-to-rt
 *    (Envío→RT) son los botones void↔reissue que la Chain 6 gatea a Web
 *    49/50 + canSwapOrReissue: gate exacto de la cadena original.
 *  - btn-swap-or-reissue (reemitir comprobante anulado) exige canSwapOrReissue.
 *  - btn-void-dispatch-and-revert («Anular DC01 y retroceder») en este árbol
 *    se gatea con showVoidDispatchButton → canVoidDispatchAndRevert (ADMIN +
 *    estado final de flujo), regla pinneada además por
 *    sales-view-helpers.test.ts:1216; aquí se pinna para que jamás aparezca
 *    sin gate. Aplicarle literalmente «Web 49/50 + canSwapOrReissue» lo haría
 *    inalcanzable en su caso de uso (deshacer un despacho ya emitido) — esa
 *    interpretación requiere `cambio-invariantes-aprobado` y queda reportada.
 */
const PAGE = fileURLToPath(
  new URL('../../apps/web/src/app/(dashboard)/sales/view/page.tsx', import.meta.url),
);
const source = readFileSync(PAGE, 'utf8');
const lines = source.split('\n');

/** Condicional JSX `{ … ? (` que gatea al botón con el data-testid dado. */
function gateOf(testId: string): string {
  const idx = lines.findIndex((l) => l.includes(`data-testid="${testId}"`));
  assert.notEqual(idx, -1, `no se encontró data-testid="${testId}" en page.tsx`);
  const ventana = lines.slice(Math.max(0, idx - 6), idx);
  const gate = [...ventana].reverse().find((l) => l.trimEnd().endsWith('? ('));
  assert.ok(gate, `INV-008: el botón ${testId} no está bajo un condicional JSX {… ? (}`);
  return gate;
}

function ocurrencias(testId: string): number {
  return source.split(`data-testid="${testId}"`).length - 1;
}

test('INV-008: los botones destructivos de conversión void/reissue solo aparecen en Web 49/50 y con canSwapOrReissue', () => {
  // RT 49 (recojo web): exige !isBsaleVoided && isRecojo && doc 49 && canSwapOrReissue.
  const gateRt = gateOf('btn-convert-rt-to-shipping');
  assert.match(
    gateRt,
    /!isBsaleVoided\s*&&\s*isRecojo\s*&&\s*order\.documentTypeId\s*===\s*49\s*&&\s*canSwapOrReissue/,
    'INV-008 violada: btn-convert-rt-to-shipping debe exigir !isBsaleVoided && isRecojo && ' +
      'order.documentTypeId === 49 && canSwapOrReissue (gate de Naysha Chain 6)',
  );
  // Envío 50 (web): exige !isBsaleVoided && !isRecojo && doc 50 && canSwapOrReissue.
  const gate50 = gateOf('btn-convert-shipping-to-rt');
  assert.match(
    gate50,
    /!isBsaleVoided\s*&&\s*!isRecojo\s*&&\s*order\.documentTypeId\s*===\s*50\s*&&\s*canSwapOrReissue/,
    'INV-008 violada: btn-convert-shipping-to-rt debe exigir !isBsaleVoided && !isRecojo && ' +
      'order.documentTypeId === 50 && canSwapOrReissue (gate de Naysha Chain 6)',
  );
  // Cada botón se renderiza UNA sola vez (una segunda copia sin gate pasaría
  // desapercibida si solo buscáramos la expresión en el archivo).
  assert.equal(
    ocurrencias('btn-convert-rt-to-shipping'),
    1,
    'INV-008 violada: btn-convert-rt-to-shipping debe existir exactamente una vez en page.tsx',
  );
  assert.equal(
    ocurrencias('btn-convert-shipping-to-rt'),
    1,
    'INV-008 violada: btn-convert-shipping-to-rt debe existir exactamente una vez en page.tsx',
  );
});

test('INV-008: el botón de re-emisión (btn-swap-or-reissue) solo aparece con canSwapOrReissue', () => {
  const gate = gateOf('btn-swap-or-reissue');
  assert.match(
    gate,
    /canSwapOrReissue\s*\?/,
    'INV-008 violada: btn-swap-or-reissue debe renderizarse solo bajo canSwapOrReissue — ' +
      'reemitir/modificar un comprobante anulado sin ese gate destruye el estado del pedido',
  );
  assert.equal(
    ocurrencias('btn-swap-or-reissue'),
    1,
    'INV-008 violada: btn-swap-or-reissue debe existir exactamente una vez en page.tsx',
  );
});

test('INV-008: el botón de anular despacho (btn-void-dispatch-and-revert) jamás aparece sin gate', () => {
  const gate = gateOf('btn-void-dispatch-and-revert');
  assert.match(
    gate,
    /showVoidDispatchButton\s*\?/,
    'INV-008 violada: btn-void-dispatch-and-revert debe renderizarse solo bajo showVoidDispatchButton ' +
      '(gate real en este árbol: canVoidDispatchAndRevert, ADMIN + estado final de flujo)',
  );
  // El gate no puede trivializarse a `true` en su definición:
  assert.match(
    source,
    /const showVoidDispatchButton = canVoidDispatchAndRevert\(/,
    'INV-008 violada: showVoidDispatchButton debe derivar de canVoidDispatchAndRevert ' +
      '(ADMIN + FINAL_FLOW_STATES/shippingDispatchSerial)',
  );
  assert.equal(
    ocurrencias('btn-void-dispatch-and-revert'),
    1,
    'INV-008 violada: btn-void-dispatch-and-revert debe existir exactamente una vez en page.tsx',
  );
});
