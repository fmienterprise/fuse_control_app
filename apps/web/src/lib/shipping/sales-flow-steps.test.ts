import test from 'node:test';
import assert from 'node:assert/strict';
import * as flowStepsModule from './sales-flow-steps.ts';
import {
  ENVIO_STEPS,
  RECOJO_STEPS,
  deriveFlowPhase,
  shouldOfferGuideRegeneration,
} from './sales-flow-steps.ts';

test('recojo has 2 canonical steps without quote confirmation or cosmetic steps', () => {
  assert.deepEqual(
    RECOJO_STEPS.map((s) => ({ n: s.n, title: s.title })),
    [
      { n: 1, title: 'Alistar pedido' },
      { n: 2, title: 'Entregar en mostrador' },
    ],
  );
  const titles = RECOJO_STEPS.map((s) => s.title);
  assert.ok(!titles.includes('Confirmar cotización'));
  assert.ok(!titles.includes('Pedido recibido'));
  assert.ok(!titles.includes('Revisar observaciones'));
  assert.ok(!titles.includes('Listo para retiro'));
  assert.ok(!titles.includes('Reflejar en BSale'));
});

test('recojo phase follows server state and preserves held flag without altering step', () => {
  const p = (flowState: string | null, held = false) =>
    deriveFlowPhase({ kind: 'recojo', flowState, hasGuide: false, held });
  assert.equal(p(null).n, 1);
  assert.equal(p(null).title, 'Alistar pedido');
  assert.equal(p(null).done, false);
  assert.equal(p('QUOTE_CONFIRMED').n, 1);
  assert.equal(p('QUOTE_CONFIRMED').title, 'Alistar pedido');
  assert.equal(p('QUOTE_CONFIRMED', true).n, 1);
  assert.equal(p('QUOTE_CONFIRMED', true).held, true);
  assert.equal(p('PREPARED').n, 2);
  assert.equal(p('PREPARED').title, 'Entregar en mostrador');
  const d = p('DELIVERED_STORE');
  assert.equal(d.n, 2);
  assert.equal(d.total, 2);
  assert.equal(d.done, true);
});

test('envio shares 4 canonical steps across Shalom and Olva; step 2 detail mentions PIN only for Shalom', () => {
  assert.deepEqual(
    ENVIO_STEPS.map((s) => ({ n: s.n, title: s.title })),
    [
      { n: 1, title: 'Confirmar cotización' },
      { n: 2, title: 'Emitir guía y documento de la courier' },
      { n: 3, title: 'Alistar pedido' },
      { n: 4, title: 'Despachar' },
    ],
  );
  const titles = ENVIO_STEPS.map((s) => s.title);
  assert.ok(!titles.includes('Elegir courier'));
  assert.ok(!titles.includes('Cotizar'));
  assert.ok(!titles.includes('Obtener PIN de recojo'));

  const getFlowSteps = flowStepsModule.getFlowSteps as (
    kind: 'recojo' | 'envio',
    carrier?: 'shalom' | 'olva' | 'recojo',
  ) => readonly { n: number; title: string; detail: string }[];
  const shalomSteps = getFlowSteps('envio', 'shalom');
  const olvaSteps = getFlowSteps('envio', 'olva');
  assert.deepEqual(
    shalomSteps.map((s) => ({ n: s.n, title: s.title })),
    olvaSteps.map((s) => ({ n: s.n, title: s.title })),
  );
  assert.match(shalomSteps[1].detail, /PIN/);
  assert.doesNotMatch(olvaSteps[1].detail, /PIN/i);
});

test('envio phase depends on server state and guide presence', () => {
  const p = (flowState: string | null, hasGuide: boolean, held = false) =>
    deriveFlowPhase({ kind: 'envio', flowState, hasGuide, held });
  assert.equal(p(null, false).n, 1);
  assert.equal(p('QUOTE_CONFIRMED', false).n, 2);
  assert.equal(p('QUOTE_CONFIRMED', false).title, 'Emitir guía y documento de la courier');
  assert.equal(p('QUOTE_CONFIRMED', true).n, 3);
  assert.equal(p('QUOTE_CONFIRMED', true).title, 'Alistar pedido');
  assert.equal(p('PREPARED', true).n, 4);
  assert.equal(p('PREPARED', true).title, 'Despachar');
  assert.equal(p('PREPARED', true, true).n, 4);
  assert.equal(p('PREPARED', true, true).held, true);
  const d = p('DISPATCHED', true);
  assert.equal(d.n, 4);
  assert.equal(d.total, 4);
  assert.equal(d.done, true);
});

test('expired guide notice and status fetcher cover S11 rules', async () => {
  assert.equal(shouldOfferGuideRegeneration({ available: false, reason: 'documento_expirado' }), true);
  assert.equal(shouldOfferGuideRegeneration({ available: false, reason: 'documento_no_disponible' }), true);
  assert.equal(shouldOfferGuideRegeneration({ available: false, reason: 'sin_guia' }), false);
  assert.equal(shouldOfferGuideRegeneration({ available: true, reason: null }), false);
  assert.equal(shouldOfferGuideRegeneration(null), false);

  const deriveExpiredGuideNotice = (flowStepsModule as any).deriveExpiredGuideNotice as (
    status: any,
    fallbackGuideNumber?: string | null,
  ) => { visible: boolean; guideNumber: string | null; reason: string | null; message: string; ctaLabel: string } | null;
  assert.equal(typeof deriveExpiredGuideNotice, 'function');

  const expired = deriveExpiredGuideNotice(
    {
      available: false,
      reason: 'documento_expirado',
      guideNumber: null,
      carrier: 'olva',
      message: 'El documento expiró en la courier.',
    },
    '46003610-26',
  );
  assert.ok(expired);
  assert.equal(expired.visible, true);
  assert.equal(expired.guideNumber, '46003610-26');
  assert.equal(expired.ctaLabel, 'Volver a generar guía');
  assert.match(expired.message, /expiró/i);

  const unavailable = deriveExpiredGuideNotice(
    {
      available: false,
      reason: 'documento_no_disponible',
      guideNumber: 'SH-123456',
      carrier: 'shalom',
      message: null,
    },
    'SH-000000',
  );
  assert.ok(unavailable);
  assert.equal(unavailable.guideNumber, 'SH-123456');
  assert.equal(unavailable.ctaLabel, 'Volver a generar guía');

  assert.equal(
    deriveExpiredGuideNotice({ available: false, reason: 'sin_guia', guideNumber: null }, '46003610-26'),
    null,
  );
  assert.equal(
    deriveExpiredGuideNotice({ available: true, reason: null, guideNumber: '46003610-26' }, '46003610-26'),
    null,
  );

  const fetchCourierDocumentStatus = (flowStepsModule as any).fetchCourierDocumentStatus as (
    orderNumber: string,
    fetchFn: (url: string, init?: { credentials?: 'include' }) => Promise<{ ok: boolean; json: () => Promise<any> }>,
  ) => Promise<any>;
  assert.equal(typeof fetchCourierDocumentStatus, 'function');

  const calls: string[] = [];
  const status = await fetchCourierDocumentStatus('#1731', async (url) => {
    calls.push(url);
    return {
      ok: true,
      json: async () => ({
        available: false,
        reason: 'documento_expirado',
        guideNumber: '46003610-26',
        carrier: 'olva',
        message: 'La guía expiró.',
      }),
    };
  });
  assert.deepEqual(calls, ['/api/shipping/shipments/%231731/courier-document/status']);
  assert.equal(status?.available, false);
  assert.equal(status?.reason, 'documento_expirado');
});

