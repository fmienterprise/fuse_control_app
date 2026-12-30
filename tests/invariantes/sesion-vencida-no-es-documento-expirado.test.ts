import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

/**
 * INV-002 — «Una sesión vencida del courier nunca se reporta como documento
 * expirado.» Origen: bug real TK08-1118/#1821 (T37).
 *
 * Ejecuta la FUNCIÓN REAL `isExplicitCourierDocumentExpiry` de
 * apps/api/src/modules/shipping/domain/courier-document.ts (módulo puro, sin
 * dependencias). ROJO A PROPÓSITO sobre bdb6abf: el árbol de este worktree no
 * trae el fix de T37 (distinguir sesión↔documento). El estado corregido se
 * verificó en el pase adversarial con una copia scratch del módulo corregido
 * (diferencial fuera del repo, mktemp); aquí el test es la especificación
 * ejecutable del corrector.
 */
const COURIER_DOC = new URL(
  '../../apps/api/src/modules/shipping/domain/courier-document.ts',
  import.meta.url,
).href;

test('INV-002 (ROJO en bdb6abf): sesión/auth vencida jamás se clasifica como documento expirado', async () => {
  const mod = await import(COURIER_DOC);
  const f = mod.isExplicitCourierDocumentExpiry;
  assert.equal(typeof f, 'function', 'falta isExplicitCourierDocumentExpiry en courier-document.ts');
  // Los tres casos del incidente: el portal habla de SESIÓN, no del documento.
  assert.equal(f(401, ['sesión vencida']), false, '401 + «sesión vencida» no es documento expirado');
  assert.equal(
    f(undefined, ['La sesión de Shalom ha expirado']),
    false,
    '«La sesión … ha expirado» no es documento expirado',
  );
  assert.equal(f(undefined, ['session expired']), false, '«session expired» no es documento expirado');
});

test('INV-002 (control verde): la expiración REAL del documento sigue clasificándose como expirada', async () => {
  const mod = await import(COURIER_DOC);
  const f = mod.isExplicitCourierDocumentExpiry;
  assert.equal(
    f(undefined, ['El documento de la guía expiró']),
    true,
    'no debilitar la regla buena: expiración real de documento sí cuenta',
  );
  assert.equal(f(410, []), true, 'HTTP 410 sigue siendo documento expirado');
});
