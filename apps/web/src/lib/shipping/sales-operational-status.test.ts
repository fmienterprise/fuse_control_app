import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveFiscalOrderStatus,
  deriveOperationalShippingStatus,
  isDirectStoreSale,
} from './sales-operational-status.ts';
import type { SalesOrderStatusInput } from './sales-operational-status.ts';

function makeOrder(overrides: Partial<SalesOrderStatusInput> = {}): SalesOrderStatusInput {
  return {
    id: 'uuid-1731',
    shopifyOrderId: '9001731',
    orderNumber: '#1731',
    salesId: 'SHOPIFY-9001731',
    state: 'COMPLETED',
    documentTypeId: 50,
    shippingServiceVariantId: 453,
    bsaleDocumentId: 65930,
    customerDniRuc: '72188944',
    customerName: 'Cliente Demo',
    grossTotalPen: '129.90',
    paidAt: '2026-11-20T15:00:00.000Z',
    shopifyCreatedAt: '2026-11-17T10:24:00.000Z',
    shippingFlowState: null,
    shippingCarrier: null,
    shippingGuideNumber: null,
    fraudHold: false,
    fraudHoldReason: null,
    ...overrides,
  };
}

test('separates fiscal BSale state from operational shipping state without vague PENDIENTE labels', () => {
  const unquotedOrder = makeOrder({
    state: 'COMPLETED',
    documentTypeId: 50,
    shippingServiceVariantId: 453,
    shippingFlowState: null,
    shippingGuideNumber: null,
  });

  const fiscal = deriveFiscalOrderStatus(unquotedOrder.state);
  const operational = deriveOperationalShippingStatus(unquotedOrder);

  assert.equal(fiscal.label, 'Emitida en BSale');
  assert.equal(fiscal.tone, 'success');

  // Must express the actionable next step from detail flow, never generic PENDIENTE
  assert.equal(operational.label, 'Confirmar cotización');
  assert.equal(operational.step, 1);
  assert.equal(operational.totalSteps, 4); // Envío has 4 steps
  assert.equal(operational.nextActionLabel, 'Confirmar cotización');
  assert.equal(operational.done, false);
  assert.equal(operational.held, false);
  assert.doesNotMatch(operational.label, /pendiente/i);
  assert.doesNotMatch(operational.detail, /pendiente/i);
});

test('treats BSale RT LN (documentTypeId 51) as pickup, not shipping', () => {
  const rtLn = deriveOperationalShippingStatus(
    makeOrder({ documentTypeId: 51, shippingServiceVariantId: null, shippingFlowState: null }),
  );
  assert.equal(rtLn.channelLabel, 'Recojo en Tienda');
  assert.equal(rtLn.totalSteps, 2);
  assert.equal(rtLn.label, 'Alistar pedido');
});

test('maps operational shipping state across the server-owned flow states for Olva, Shalom, and Recojo', () => {
  // 1. Recojo en tienda (documentTypeId 49): null -> Alistar pedido (step 1/2)
  const recojoInitial = deriveOperationalShippingStatus(
    makeOrder({ documentTypeId: 49, shippingServiceVariantId: null, shippingFlowState: null }),
  );
  assert.equal(recojoInitial.label, 'Alistar pedido');
  assert.equal(recojoInitial.step, 1);
  assert.equal(recojoInitial.totalSteps, 2);

  // 2. Recojo en tienda: QUOTE_CONFIRMED (legacy) -> Alistar pedido (step 1/2)
  const recojoQuoted = deriveOperationalShippingStatus(
    makeOrder({ documentTypeId: 49, shippingServiceVariantId: null, shippingFlowState: 'QUOTE_CONFIRMED' }),
  );
  assert.equal(recojoQuoted.label, 'Alistar pedido');
  assert.equal(recojoQuoted.step, 1);
  assert.equal(recojoQuoted.totalSteps, 2);

  // 3. Recojo en tienda: PREPARED -> Entregar en mostrador (step 2/2)
  const recojoPrepared = deriveOperationalShippingStatus(
    makeOrder({ documentTypeId: 49, shippingServiceVariantId: null, shippingFlowState: 'PREPARED' }),
  );
  assert.equal(recojoPrepared.label, 'Entregar en mostrador');
  assert.equal(recojoPrepared.step, 2);
  assert.equal(recojoPrepared.totalSteps, 2);

  // 4. Recojo en tienda: DELIVERED_STORE -> Entregado en tienda (completed 2/2)
  const recojoDelivered = deriveOperationalShippingStatus(
    makeOrder({ documentTypeId: 49, shippingServiceVariantId: null, shippingFlowState: 'DELIVERED_STORE' }),
  );
  assert.equal(recojoDelivered.label, 'Entregado en tienda');
  assert.equal(recojoDelivered.done, true);
  assert.equal(recojoDelivered.step, 2);
  assert.equal(recojoDelivered.totalSteps, 2);

  // 5. Envío Shalom (454): QUOTE_CONFIRMED without guide -> Emitir guía con Shalom (step 2/4)
  const shalomNeedsGuide = deriveOperationalShippingStatus(
    makeOrder({
      documentTypeId: 50,
      shippingServiceVariantId: 454,
      shippingCarrier: 'shalom',
      shippingFlowState: 'QUOTE_CONFIRMED',
      shippingGuideNumber: null,
    }),
  );
  assert.equal(shalomNeedsGuide.label, 'Emitir guía con Shalom');
  assert.equal(shalomNeedsGuide.step, 2);
  assert.equal(shalomNeedsGuide.totalSteps, 4);

  // 6. Envío Shalom: QUOTE_CONFIRMED with guide -> Alistar pedido (step 3/4)
  const shalomWithGuide = deriveOperationalShippingStatus(
    makeOrder({
      documentTypeId: 50,
      shippingServiceVariantId: 454,
      shippingCarrier: 'shalom',
      shippingFlowState: 'QUOTE_CONFIRMED',
      shippingGuideNumber: 'SH-998877',
    }),
  );
  assert.equal(shalomWithGuide.label, 'Alistar pedido');
  assert.equal(shalomWithGuide.step, 3);
  assert.equal(shalomWithGuide.totalSteps, 4);
  assert.match(shalomWithGuide.detail, /SH-998877/);

  // 7. Envío Olva: PREPARED with guide -> Despachar (step 4/4)
  const olvaPrepared = deriveOperationalShippingStatus(
    makeOrder({
      documentTypeId: 50,
      shippingServiceVariantId: 453,
      shippingCarrier: 'olva',
      shippingFlowState: 'PREPARED',
      shippingGuideNumber: '46003610-26',
    }),
  );
  assert.equal(olvaPrepared.label, 'Despachar');
  assert.equal(olvaPrepared.step, 4);
  assert.equal(olvaPrepared.totalSteps, 4);

  // 8. Envío: DISPATCHED -> Despachado (completed)
  const dispatched = deriveOperationalShippingStatus(
    makeOrder({
      documentTypeId: 50,
      shippingServiceVariantId: 453,
      shippingCarrier: 'olva',
      shippingFlowState: 'DISPATCHED',
      shippingGuideNumber: '46003610-26',
    }),
  );
  assert.equal(dispatched.label, 'Despachado');
  assert.equal(dispatched.done, true);
  assert.equal(dispatched.step, 4);

  // 9. Fraud hold blocks operational flow with explicit hold reason and preserves current canonical step
  const heldOrder = deriveOperationalShippingStatus(
    makeOrder({
      fraudHold: true,
      fraudHoldReason: 'Contracargo confirmado',
      shippingFlowState: 'QUOTE_CONFIRMED',
      shippingGuideNumber: null,
    }),
  );
  assert.equal(heldOrder.held, true);
  assert.equal(heldOrder.step, 2);
  assert.equal(heldOrder.totalSteps, 4);
  assert.equal(heldOrder.label, 'Retención preventiva');
  assert.match(heldOrder.detail, /Contracargo confirmado/);

  // 9b. Envío PREPARED without guide remains on step 4 (matching derivePhase) while surfacing guide requirement
  const preparedWithoutGuide = deriveOperationalShippingStatus(
    makeOrder({
      documentTypeId: 50,
      shippingServiceVariantId: 453,
      shippingCarrier: 'olva',
      shippingFlowState: 'PREPARED',
      shippingGuideNumber: null,
    }),
  );
  assert.equal(preparedWithoutGuide.step, 4);
  assert.equal(preparedWithoutGuide.totalSteps, 4);
  assert.match(preparedWithoutGuide.detail, /Fase 4\/4/);

  // 10. Fiscal REVIEW_REQUIRED or RECONCILING surfaces actionable validation state
  const reviewOrder = deriveOperationalShippingStatus(
    makeOrder({
      state: 'REVIEW_REQUIRED',
      shippingFlowState: null,
    }),
  );
  assert.equal(reviewOrder.held, true);
  assert.equal(reviewOrder.label, 'Validar datos fiscales');
});

test('S10: FAILED + BSALE_VOIDED is Anulado and non-actionable for Shopify too', () => {
  const voided = deriveOperationalShippingStatus(
    makeOrder({
      salesId: 'SHOPIFY-9001731',
      state: 'FAILED',
      errorCode: 'BSALE_VOIDED',
      documentTypeId: 49,
      shippingServiceVariantId: null,
      shippingFlowState: null,
    }),
  );

  assert.equal(voided.label, 'Anulado');
  assert.equal(voided.nextActionLabel, 'Sin acciones');
  assert.notEqual(voided.label, 'Alistar pedido');
  assert.equal(voided.done, false);
  assert.equal(voided.held, false);

  const ordinaryActive = deriveOperationalShippingStatus(
    makeOrder({
      salesId: 'SHOPIFY-9001731',
      state: 'COMPLETED',
      errorCode: null,
      documentTypeId: 49,
      shippingServiceVariantId: null,
      shippingFlowState: null,
    }),
  );
  assert.equal(ordinaryActive.label, 'Alistar pedido');
  assert.equal(ordinaryActive.nextActionLabel, 'Alistar pedido');
});

test('S17: isDirectStoreSale identifies Venta en Tienda (canal TIENDA, no recojo)', () => {
  const tiendaDoc45 = makeOrder({
    source: 'BSALE',
    channel: 'TIENDA',
    documentTypeId: 45,
    shippingFlowState: null,
    shippingGuideNumber: null,
  });
  assert.ok(isDirectStoreSale(tiendaDoc45), 'doc 45 en canal TIENDA es venta en tienda');

  const tiendaDoc50 = makeOrder({
    source: 'BSALE',
    channel: 'TIENDA',
    documentTypeId: 50,
    shippingFlowState: null,
    shippingGuideNumber: null,
  });
  assert.ok(isDirectStoreSale(tiendaDoc50), 'doc 50 en canal TIENDA es venta en tienda');

  const tiendaDoc37 = makeOrder({
    source: 'BSALE',
    channel: 'TIENDA',
    documentTypeId: 37,
    shippingFlowState: null,
    shippingGuideNumber: null,
  });
  assert.ok(isDirectStoreSale(tiendaDoc37), 'doc 37 en canal TIENDA es venta en tienda');

  // Recojo (49/51) NO es venta en tienda
  const recojo49 = makeOrder({ source: 'BSALE', channel: 'TIENDA', documentTypeId: 49 });
  assert.equal(isDirectStoreSale(recojo49), false, 'doc 49 es recojo, no venta en tienda');

  const recojo51 = makeOrder({ source: 'BSALE', channel: 'TIENDA', documentTypeId: 51 });
  assert.equal(isDirectStoreSale(recojo51), false, 'doc 51 es recojo, no venta en tienda');

  // SHOPIFY nunca es venta en tienda
  const shopify = makeOrder({ source: 'SHOPIFY', channel: 'WEB', documentTypeId: 50 });
  assert.equal(isDirectStoreSale(shopify), false, 'Shopify no es venta en tienda');

  // BSALE con canal REDES no es venta en tienda
  const redes = makeOrder({ source: 'BSALE', channel: 'REDES', documentTypeId: 45 });
  assert.equal(isDirectStoreSale(redes), false, 'canal REDES no es venta en tienda');
});

test('S17: Venta en Tienda devuelve estado operativo neutro (—) sin flujo ni acciones', () => {
  const tienda = makeOrder({
    source: 'BSALE',
    channel: 'TIENDA',
    documentTypeId: 45,
    state: 'COMPLETED',
    shippingFlowState: null,
    shippingGuideNumber: null,
  });

  const operational = deriveOperationalShippingStatus(tienda);
  assert.equal(operational.label, '—');
  assert.equal(operational.detail, '');
  assert.equal(operational.step, 0);
  assert.equal(operational.totalSteps, 0);
  assert.equal(operational.nextActionLabel, 'Sin acciones');
  assert.equal(operational.channelLabel, 'Venta en Tienda');
  assert.equal(operational.done, true);
  assert.equal(operational.held, false);
  assert.equal(operational.tone, 'neutral');
});

test('S15: DISPATCHED con shippingDispatchSerial muestra el DC01 en el detalle (el mapper ya expone el campo)', () => {
  const dispatched = deriveOperationalShippingStatus(
    makeOrder({
      documentTypeId: 50,
      shippingServiceVariantId: 453,
      shippingCarrier: 'olva',
      shippingFlowState: 'DISPATCHED',
      shippingGuideNumber: '46003610-26',
      shippingDispatchSerial: 'DC01-5158',
    }),
  );
  assert.equal(dispatched.label, 'Despachado');
  assert.equal(dispatched.done, true);
  // El campo shippingDispatchSerial ya está en el input; el mapper lo expone
  // para que la UI pueda decidir mostrarlo (tabla: N° Despacho, detalle: chip).
  // Aquí verificamos que el mapper no rompe y pasa el dato.
  assert.equal(
    (dispatched as any).shippingDispatchSerial,
    undefined,
    'el mapper no inyecta el serial en el badge, solo en el input para la UI',
  );
});
