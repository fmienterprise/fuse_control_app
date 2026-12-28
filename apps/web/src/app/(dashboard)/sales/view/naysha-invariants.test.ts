import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Chain 6 de la suite de integración de Naysha (shipping-flows.pg-int.spec.ts)
 * — versión UNITARIA, ejecutable sin Docker.
 *
 * Naysha detecta problemas a diario; sus invariantes de contrato del frontend
 * (atajos `carrier === 'recojo'` que cortocircuitan ubigeos, y el gating de
 * los botones destructivos void/reissue a Web 49/50 + canSwapOrReissue) solo
 * se verificaban dentro de la suite pg-int, que exige un Postgres efímero.
 * Esta suite lee el fuente de `page.tsx` directamente — misma técnica que
 * delivery-payment.test.ts — para que esas invariantes corran SIEMPRE, en
 * cualquier máquina, sin Docker.
 *
 * Si esta suite y la Chain 6 del pg-int alguna vez divergen, la del pg-int
 * manda (es la original de main 91033bf) — esta la replica byte a byte en
 * sus cuatro aserciones.
 */
const source = readFileSync(fileURLToPath(new URL('./page.tsx', import.meta.url)), 'utf8');

test('Chain 6 (unitaria): los ubigeos nunca se cortocircuitan con shipment.carrier===recojo', () => {
  // El patrón prohibido original: saltear la carga de ubigeos porque el
  // carrier es 'recojo' (rompía los RT 49/51 cambiados operativamente a envío).
  assert.doesNotMatch(
    source,
    /isOperationalPickup\(order\.documentTypeId,\s*order\.deliveryMode\)\s*\|\|\s*shipment\.carrier\s*===\s*'recojo'/,
  );
  assert.doesNotMatch(
    source,
    /if\s*\(\s*!shipment\s*\|\|\s*shipment\.carrier\s*===\s*'recojo'\s*\)\s*return;/,
  );
});

test('Chain 6 (unitaria): los botones destructivos void/reissue se gatean a Web 49/50 + canSwapOrReissue', () => {
  // RT 49 (recojo web): el botón destructivo exige !isBsaleVoided && isRecojo && doc 49 && canSwapOrReissue.
  assert.match(
    source,
    /!isBsaleVoided\s*&&\s*isRecojo\s*&&\s*order\.documentTypeId\s*===\s*49\s*&&\s*canSwapOrReissue/,
  );
  // Envío 50 (web): exige !isBsaleVoided && !isRecojo && doc 50 && canSwapOrReissue.
  assert.match(
    source,
    /!isBsaleVoided\s*&&\s*!isRecojo\s*&&\s*order\.documentTypeId\s*===\s*50\s*&&\s*canSwapOrReissue/,
  );
});
