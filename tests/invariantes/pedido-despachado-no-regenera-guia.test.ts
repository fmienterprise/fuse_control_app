import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * INV-001 — «Un pedido ya despachado (DISPATCHED, DELIVERED_STORE o con
 * despacho DC01) jamás ofrece regenerar ni re-emitir guía.»
 * Origen: bug real TK08-1118/#1821 (T37).
 *
 * ROJO A PROPÓSITO sobre bdb6abf: el árbol de este worktree no trae el fix de
 * T37. El estado corregido se verificó en el pase adversarial con una copia
 * scratch del árbol corregido (diferencial fuera del repo, mktemp): aquí el
 * test es la especificación ejecutable del corrector y pasa en verde cuando el
 * arreglo aterrice en este árbol.
 */
const PAGE = fileURLToPath(
  new URL('../../apps/web/src/app/(dashboard)/sales/view/page.tsx', import.meta.url),
);
const EMIT_GUIDE = fileURLToPath(
  new URL(
    '../../apps/api/src/modules/shipping/flow-actions/emit-guide.flow-action.ts',
    import.meta.url,
  ),
);

test('INV-001 front (ROJO en bdb6abf): el aviso «Volver a generar guía» está gateado al despacho/cierre', () => {
  const source = readFileSync(PAGE, 'utf8');
  const lines = source.split('\n');
  const idx = lines.findIndex((l) => /const expiredGuideNotice =/.test(l));
  assert.notEqual(idx, -1, 'no se encontró `const expiredGuideNotice` en page.tsx');
  const bloque = lines.slice(idx, idx + 5).join('\n');
  assert.match(
    bloque,
    /guideRegenerationBlocked|isGuideRegenerationBlocked|phase\.done|DISPATCHED|DELIVERED_STORE|shippingDispatchSerial/,
    'INV-001 violada: expiredGuideNotice no comprueba estado de despacho/cierre — un pedido ' +
      'DISPATCHED/DELIVERED_STORE/DC01 con documento expirado ofrece «Volver a generar guía» ' +
      '(btn-regenerate-guide, page.tsx)',
  );
});

test('INV-001 servidor (ROJO en bdb6abf): emit-guide rechaza re-emiter guía a un pedido despachado', () => {
  const source = readFileSync(EMIT_GUIDE, 'utf8');
  assert.match(
    source,
    /ORDER_ALREADY_DISPATCHED|shippingFlowState === 'DISPATCHED'|DELIVERED_STORE/,
    'INV-001 violada: emit-guide no rechaza pedidos despachados (DISPATCHED/DELIVERED_STORE/DC01) — ' +
      'la segunda guía solo depende del front y del guard genérico GUIDE_ALREADY_EMITTED',
  );
});
