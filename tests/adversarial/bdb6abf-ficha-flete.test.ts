import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Batería adversarial sobre bdb6abf — (b) la coacción String() de
 * fichaFleteRaw (fix T35: quoteTariffPen JSONB numérico reventaba .trim() en
 * render). Ejecuta el BLOQUE REAL extraído de page.tsx (líneas
 * `const fichaFleteRaw` … `: fichaFleteRaw;`) con la matriz de entradas del
 * pase: números, ceros, vacíos, rangos, nulos y basura.
 */
const PAGE = fileURLToPath(
  new URL('../../apps/web/src/app/(dashboard)/sales/view/page.tsx', import.meta.url),
);
const lines = readFileSync(PAGE, 'utf8').split('\n');

function fichaFlete(isRecojo: boolean, order: { quoteTariffPen?: unknown }, quote: { amount?: unknown }): string {
  const start = lines.findIndex((l) => /const fichaFleteRaw =/.test(l));
  assert.notEqual(start, -1, 'no se encontró const fichaFleteRaw');
  let end = start;
  while (end < lines.length && !/^\s*: fichaFleteRaw;$/.test(lines[end])) end++;
  assert.ok(end < lines.length, 'no se encontró el cierre de fichaFlete');
  const body = lines.slice(start, end + 1).join('\n');
  const fn = new Function('isRecojo', 'order', 'quote', `${body}\nreturn fichaFlete;`);
  return fn(isRecojo, order, quote);
}

test('matriz: la ficha formatea correctamente con datos reales de la API (sin crash ni basura)', () => {
  const realistas: Array<{ n: string; tar: unknown; amt: unknown; exp: string; recojo?: boolean }> = [
    { n: 'JSONB numérico 22 (crash previo a bdb6abf)', tar: 22, amt: 'No disponible', exp: 'S/ 22.00' },
    { n: "string '22'", tar: '22', amt: 'No disponible', exp: 'S/ 22.00' },
    { n: 'string ya formateado', tar: 'S/ 16.00', amt: 'No disponible', exp: 'S/ 16.00' },
    { n: 'rango oficial', tar: 'S/ 13.00 – 16.00', amt: 'No disponible', exp: 'S/ 13.00 – 16.00' },
    { n: 'decimal 22.5', tar: '22.5', amt: 'No disponible', exp: 'S/ 22.50' },
    { n: 'espacios al pegar', tar: ' 22 ', amt: 'No disponible', exp: 'S/ 22.00' },
    { n: "cero string '0'", tar: '0', amt: 'S/ 16.00', exp: 'S/ 0.00' },
    { n: "vacío '' → manda la vigente", tar: '', amt: 'No disponible', exp: 'No disponible' },
    { n: 'null → manda la vigente (documentado)', tar: null, amt: 'Cotizando…', exp: 'Cotizando…' },
    { n: 'recojo forzado', tar: null, amt: 'S/ 16.00', exp: 'S/ 0.00', recojo: true },
  ];
  for (const c of realistas) {
    const out = fichaFlete(Boolean(c.recojo), { quoteTariffPen: c.tar }, { amount: c.amt });
    assert.equal(out, c.exp, `${c.n}: esperaba «${c.exp}», salió «${out}»`);
    assert.ok(!/undefined|NaN|\[object/.test(out), `${c.n}: basura en pantalla: «${out}»`);
  }
});

test('matriz: entradas corruptas no revientan el render (daño medido, sin fallo)', () => {
  // No son datos que el backend deba producir hoy: se ejecutan para medir el
  // daño; si aparecen van como sospechas del informe, no como test rojo.
  const corruptas: Array<{ n: string; tar: unknown; amt: unknown }> = [
    { n: 'número 0 → cae a la tarifa vigente', tar: 0, amt: 'S/ 16.00' },
    { n: 'objeto JSONB', tar: {}, amt: 'No disponible' },
    { n: 'booleano true', tar: true, amt: 'No disponible' },
    { n: 'decimal con coma', tar: '22,50', amt: 'No disponible' },
    { n: 'quote.amount indefensivo (no alcanzable hoy)', tar: null, amt: undefined },
  ];
  for (const c of corruptas) {
    const out = fichaFlete(false, { quoteTariffPen: c.tar }, { amount: c.amt });
    assert.equal(typeof out, 'string', `${c.n}: debe devolver string, salió ${typeof out}`);
  }
});
