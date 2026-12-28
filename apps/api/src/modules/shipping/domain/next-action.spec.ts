import { deriveNextAction, NextActionInput } from './next-action';

/**
 * Auditoría L17 hallazgo #2 — el árbol de decisión del CTA/hero de
 * `sales/view/page.tsx` (líneas 3071-3196 + flags 2747-2760, 2841-2855,
 * 2967) pasa al DOMINIO: el servidor deriva la próxima acción
 * `{code, enabled, reason}` y las banderas de superficie que la vista solo
 * presenta. Los textos de `reason` son VERBATIM de los `ctaReason` del front.
 */
describe('deriveNextAction — árbol CTA/hero server-owned (L17 #2)', () => {
  const base: NextActionInput = {
    state: 'VALIDATED',
    errorCode: null,
    source: 'SHOPIFY',
    channel: 'WEB',
    documentTypeId: 50,
    deliveryMode: null,
    deliveryCourier: null,
    deliveryBranchId: null,
    shopifyOrderId: '9001',
    bsaleDocumentId: null,
    shippingFlowState: null,
    shippingGuideNumber: null,
    shippingCarrier: null,
    customerCarrierHint: null,
    shippingServiceVariantId: null,
    fraudHold: false,
    shalomSessionValid: null,
  };
  const input = (over: Partial<NextActionInput> = {}) => ({ ...base, ...over });

  describe('ramas superiores del árbol (page.tsx:3078-3123)', () => {
    it('anulada en BSale → annulled, deshabilitada, motivo verbatim', () => {
      const { nextAction } = deriveNextAction(
        input({ state: 'FAILED', errorCode: 'BSALE_VOIDED' }),
      );

      expect(nextAction).toEqual({
        code: 'annulled',
        enabled: false,
        reason:
          'El comprobante está anulado. Puedes modificar el pedido y emitir un comprobante nuevo desde esta vista.',
      });
    });

    it('venta BSale directa sin flujo (doc fuera de 45/49/50/51) → no_flow', () => {
      const { nextAction } = deriveNextAction(
        input({ source: 'BSALE', documentTypeId: 1 }),
      );

      expect(nextAction.code).toBe('no_flow');
      expect(nextAction.enabled).toBe(false);
      expect(nextAction.reason).toBe(
        'Venta emitida directamente en BSale: FUSE solo refleja el comprobante y no gestiona alistado, guía ni despacho.',
      );
    });

    it('venta en Tienda (mostrador) → direct_store', () => {
      const { nextAction } = deriveNextAction(
        input({ source: 'BSALE', channel: 'TIENDA', documentTypeId: 50 }),
      );

      expect(nextAction.code).toBe('direct_store');
      expect(nextAction.enabled).toBe(false);
      expect(nextAction.reason).toBe(
        'Venta en tienda: la entrega es directa en mostrador y no requiere cotización, guía ni despacho.',
      );
    });

    it('flujo completado (envío DISPATCHED / recojo DELIVERED_STORE) → done', () => {
      expect(deriveNextAction(input({ shippingFlowState: 'DISPATCHED' })).nextAction).toEqual({
        code: 'done',
        enabled: false,
        reason: 'Este pedido ya completó su flujo: no quedan acciones pendientes.',
      });
      expect(
        deriveNextAction(
          input({ documentTypeId: 49, shippingFlowState: 'DELIVERED_STORE' }),
        ).nextAction.code,
      ).toBe('done');
    });

    it('retención preventiva (fraudHold o estado REVIEW_REQUIRED/RECONCILING) → held', () => {
      const fraud = deriveNextAction(input({ fraudHold: true })).nextAction;
      expect(fraud.code).toBe('held');
      expect(fraud.enabled).toBe(false);
      expect(fraud.reason).toBe(
        'Retención preventiva activa: resuelve la revisión del pedido antes de continuar.',
      );
      expect(deriveNextAction(input({ state: 'REVIEW_REQUIRED' })).nextAction.code).toBe('held');
      expect(deriveNextAction(input({ state: 'RECONCILING' })).nextAction.code).toBe('held');
    });
  });

  describe('fase 1 sin flowState (page.tsx:3124-3153)', () => {
    it('recojo → prepare habilitada con su motivo', () => {
      const { nextAction } = deriveNextAction(input({ documentTypeId: 49 }));

      expect(nextAction).toEqual({
        code: 'prepare',
        enabled: true,
        reason: 'Registra el responsable del alistado: obligatorio antes de entregar en mostrador.',
      });
    });

    it('envío → confirm_quote habilitada (sin oficina Olva pendiente)', () => {
      const { nextAction } = deriveNextAction(
        input({ shippingCarrier: 'olva', deliveryMode: 'home_delivery' }),
      );

      expect(nextAction).toEqual({
        code: 'confirm_quote',
        enabled: true,
        reason: 'Confirma la tarifa acordada con el cliente; queda registrada con tu nombre y hora.',
      });
    });

    it('envío Olva a Tienda/Agente SIN oficina → confirm_quote DESHABILITADA con el motivo', () => {
      const { nextAction, showEnvioControls } = deriveNextAction(
        input({
          shippingCarrier: 'olva',
          deliveryMode: 'courier_branch',
          deliveryCourier: 'olva',
          deliveryBranchId: null,
        }),
      );

      expect(nextAction).toEqual({
        code: 'confirm_quote',
        enabled: false,
        reason: 'Selecciona una tienda o agente Olva antes de confirmar la cotización.',
      });
      expect(showEnvioControls).toBe(true);
    });

    it('envío Olva a Tienda/Agente CON oficina → confirm_quote habilitada', () => {
      const { nextAction } = deriveNextAction(
        input({
          shippingCarrier: 'olva',
          deliveryMode: 'courier_branch',
          deliveryCourier: 'olva',
          deliveryBranchId: '161',
        }),
      );

      expect(nextAction.enabled).toBe(true);
    });
  });

  describe('QUOTE_CONFIRMED (page.tsx:3154-3186)', () => {
    it('con guía persistida → prepare (el alistado es obligatorio antes de avanzar)', () => {
      const { nextAction } = deriveNextAction(
        input({ shippingFlowState: 'QUOTE_CONFIRMED', shippingGuideNumber: '3275316' }),
      );

      expect(nextAction).toEqual({
        code: 'prepare',
        enabled: true,
        reason: 'Registra el responsable del alistado: obligatorio antes de avanzar.',
      });
    });

    it('recojo confirmado → prepare', () => {
      const { nextAction } = deriveNextAction(
        input({ documentTypeId: 49, shippingFlowState: 'QUOTE_CONFIRMED' }),
      );

      expect(nextAction.code).toBe('prepare');
      expect(nextAction.enabled).toBe(true);
    });

    it('Olva sin guía → emit_guide habilitada con el motivo de SEDE LIMA', () => {
      const { nextAction } = deriveNextAction(
        input({ shippingFlowState: 'QUOTE_CONFIRMED', shippingCarrier: 'olva' }),
      );

      expect(nextAction).toEqual({
        code: 'emit_guide',
        enabled: true,
        reason:
          'Abre Olva pre-llenado en SEDE LIMA para pagar y adjuntar la guía y rótulo automáticamente.',
      });
    });

    it('Shalom SIN sesión importada → emit_guide DESHABILITADA con el motivo de la sesión', () => {
      const sinSesion = deriveNextAction(
        input({
          shippingFlowState: 'QUOTE_CONFIRMED',
          shippingCarrier: 'shalom',
          shalomSessionValid: null,
        }),
      ).nextAction;
      const sesionInvalida = deriveNextAction(
        input({
          shippingFlowState: 'QUOTE_CONFIRMED',
          shippingCarrier: 'shalom',
          shalomSessionValid: false,
        }),
      ).nextAction;

      for (const nextAction of [sinSesion, sesionInvalida]) {
        expect(nextAction).toEqual({
          code: 'emit_guide',
          enabled: false,
          reason:
            'Shalom necesita la sesión de pro.shalom.pe importada: primero impórtala desde la tarjeta Guía · PIN, o registra la guía que te dio la courier.',
        });
      }
    });

    it('Shalom CON sesión válida → emit_guide habilitada con el motivo Shalom Pro', () => {
      const { nextAction } = deriveNextAction(
        input({
          shippingFlowState: 'QUOTE_CONFIRMED',
          shippingCarrier: 'shalom',
          shalomSessionValid: true,
        }),
      );

      expect(nextAction).toEqual({
        code: 'emit_guide',
        enabled: true,
        reason:
          'Emite la guía real de Shalom Pro para este pedido; queda registrada con tu nombre y hora.',
      });
    });
  });

  describe('PREPARED (page.tsx:3187-3213)', () => {
    it('recojo alistado → deliver_store con la exigencia del DNI', () => {
      const { nextAction } = deriveNextAction(
        input({ documentTypeId: 49, shippingFlowState: 'PREPARED' }),
      );

      expect(nextAction).toEqual({
        code: 'deliver_store',
        enabled: true,
        reason: 'Exige la confirmación del DNI físico del cliente.',
      });
    });

    it('envío con guía → dispatch habilitada nombrando la guía (Olva lleva el sufijo de año)', () => {
      const olva = deriveNextAction(
        input({ shippingFlowState: 'PREPARED', shippingCarrier: 'olva', shippingGuideNumber: '3275316' }),
      ).nextAction;
      const anio = String(new Date().getFullYear()).slice(-2);

      expect(olva).toEqual({
        code: 'dispatch',
        enabled: true,
        reason: `Registra el despacho con la guía 3275316-${anio} y lo refleja en BSale.`,
      });

      const shalom = deriveNextAction(
        input({
          shippingFlowState: 'PREPARED',
          shippingCarrier: 'shalom',
          shippingGuideNumber: 'SH-889',
        }),
      ).nextAction;
      expect(shalom.reason).toBe(
        'Registra el despacho con la guía SH-889 y lo refleja en BSale.',
      );
    });

    it('envío SIN guía → dispatch DESHABILITADA con el motivo de la fase de la courier', () => {
      const { nextAction } = deriveNextAction(
        input({ shippingFlowState: 'PREPARED', shippingCarrier: 'olva' }),
      );

      expect(nextAction).toEqual({
        code: 'dispatch',
        enabled: false,
        reason:
          'Sin guía registrada no se puede despachar: regístrala primero (fase de la courier).',
      });
    });
  });

  it('estado de flujo desconocido → pending_slice con el motivo verbatim', () => {
    const { nextAction } = deriveNextAction(input({ shippingFlowState: 'GUIDE_EMITTED' }));

    expect(nextAction).toEqual({
      code: 'pending_slice',
      enabled: false,
      reason: 'Esta acción se habilita en el próximo slice.',
    });
  });

  describe('banderas de superficie derivadas junto al CTA', () => {
    it('canRegisterGuide: solo fase de la courier (QUOTE_CONFIRMED/PREPARED), sin guía y sin anular', () => {
      expect(deriveNextAction(input({ shippingFlowState: 'QUOTE_CONFIRMED' })).canRegisterGuide).toBe(
        true,
      );
      expect(deriveNextAction(input({ shippingFlowState: 'PREPARED' })).canRegisterGuide).toBe(true);
      expect(deriveNextAction(input()).canRegisterGuide).toBe(false);
      expect(
        deriveNextAction(
          input({ shippingFlowState: 'QUOTE_CONFIRMED', shippingGuideNumber: 'X-1' }),
        ).canRegisterGuide,
      ).toBe(false);
      expect(
        deriveNextAction(
          input({ documentTypeId: 49, shippingFlowState: 'QUOTE_CONFIRMED' }),
        ).canRegisterGuide,
      ).toBe(false);
      expect(
        deriveNextAction(
          input({ state: 'FAILED', errorCode: 'BSALE_VOIDED', shippingFlowState: 'QUOTE_CONFIRMED' }),
        ).canRegisterGuide,
      ).toBe(false);
    });

    it('canSwapOrReissue: Shopify sin flujo emitido, o BSale anulado', () => {
      expect(deriveNextAction(input()).canSwapOrReissue).toBe(true);
      expect(
        deriveNextAction(input({ shippingFlowState: 'QUOTE_CONFIRMED' })).canSwapOrReissue,
      ).toBe(false);
      expect(
        deriveNextAction(input({ shippingGuideNumber: 'X-1' })).canSwapOrReissue,
      ).toBe(false);
      expect(
        deriveNextAction(input({ shippingFlowState: 'DISPATCHED' })).canSwapOrReissue,
      ).toBe(false);
      expect(
        deriveNextAction(
          input({ state: 'FAILED', errorCode: 'BSALE_VOIDED', bsaleDocumentId: 65930 }),
        ).canSwapOrReissue,
      ).toBe(true);
      expect(
        deriveNextAction(input({ bsaleDocumentId: 65930 })).canSwapOrReissue,
      ).toBe(false);
      expect(
        deriveNextAction(input({ shopifyOrderId: null, bsaleDocumentId: null })).canSwapOrReissue,
      ).toBe(false);
    });

    it('showEnvioControls: solo antes de empezar el flujo y sin anular/recojo/retención', () => {
      expect(deriveNextAction(input()).showEnvioControls).toBe(true);
      expect(
        deriveNextAction(input({ state: 'FAILED', errorCode: 'BSALE_VOIDED' })).showEnvioControls,
      ).toBe(false);
      expect(deriveNextAction(input({ documentTypeId: 49 })).showEnvioControls).toBe(false);
      expect(
        deriveNextAction(input({ shippingFlowState: 'QUOTE_CONFIRMED' })).showEnvioControls,
      ).toBe(false);
      expect(
        deriveNextAction(input({ shippingFlowState: 'DISPATCHED' })).showEnvioControls,
      ).toBe(false);
      expect(deriveNextAction(input({ fraudHold: true })).showEnvioControls).toBe(false);
      expect(deriveNextAction(input({ state: 'REVIEW_REQUIRED' })).showEnvioControls).toBe(false);
    });
  });
});
