import { OrderState } from '@fuse/shared-types';
import {
  EmitPendingOrdersUseCase,
  IEmissionJournalRepository,
  EmissionOrder,
} from './emit-pending-orders.use-case';
import { IErpPort } from '../../../../shared/ports/erp.port';
import { ISalesEmitConfigPort } from '../../../../shared/ports/sales-emit-config.port';
import { IAuditLogPort } from '../ports/audit-log.port';
import {
  DEMO_PROFILE,
  PROFILE_ENV_KEYS,
  PRODUCTION_PROFILE,
  actor,
  baseTddOrder as baseOrder,
  createTddMocks,
  resolverOf,
  wireTddRepo,
} from './emit-pending-orders.harness';
/**
 * HU-004 — Emisión automática de documentos de venta en BSale (TDD Suite).
 * Samir: "QUE SE EMITAN SOLAS LAS ORDENES PAGADAS, PERO JAMÁS DOS VECES
 * LA MISMA ORDEN Y SI FALLA QUE QUEDE PARA REVISIÓN, NO PERDIDA."
 */
describe('EmitPendingOrdersUseCase (TDD Suite — HU-004 emisión automática BSale)', () => {
  let useCase: EmitPendingOrdersUseCase;
  let mockRepo: jest.Mocked<IEmissionJournalRepository>;
  let mockErp: jest.Mocked<IErpPort>;
  let mockAudit: jest.Mocked<IAuditLogPort>;
  let mockEmitConfig: jest.Mocked<ISalesEmitConfigPort>;
  let orders: EmissionOrder[];

  beforeEach(() => {
    // Perfil DEMO determinista (sin variables de entorno heredadas)
    for (const key of PROFILE_ENV_KEYS) delete process.env[key];
  });

  afterEach(() => {
    for (const key of PROFILE_ENV_KEYS) delete process.env[key];
  });

  /** Repo en memoria: replica el filtro real (estados emitibles + sin documento). */
  function wireInMemoryRepo() {
    wireTddRepo(() => orders, mockRepo);
  }

  beforeEach(() => {
    orders = [baseOrder()];
    ({ mockRepo, mockErp, mockAudit, mockEmitConfig } = createTddMocks());
    wireInMemoryRepo();
    useCase = new EmitPendingOrdersUseCase(
      mockErp,
      mockRepo,
      mockAudit,
      resolverOf(DEMO_PROFILE),
      undefined,
      undefined,
      mockEmitConfig,
    );
  });

  it('línea de flete sintética en el journal: emite un solo flete 453 y totaliza S/ 171 igual que sin ella', async () => {
    orders = [
      {
        ...baseOrder(),
        lines: [
          ...baseOrder().lines,
          {
            id: 'line-uuid-ship',
            shopifyVariantId: 'shipping-453',
            bsaleVariantId: 453,
            quantity: 1,
            shopifyUnitPricePen: '12.00',
            allocatedDiscountPen: '0.00',
            isShippingService: true,
          },
        ],
      },
    ];
    wireInMemoryRepo();

    const result = await useCase.execute(actor);

    expect(result.emitted).toBe(1);
    expect(mockErp.emitSalesDocument).toHaveBeenCalledTimes(1);
    const doc = (mockErp.emitSalesDocument as jest.Mock).mock.calls[0][0];
    expect(doc.totalAmountPen).toBe(171);
    expect(doc.details.filter((d: any) => d.variantId === 453)).toHaveLength(1);
    expect(doc.details).toHaveLength(2);
    const computedIds = (mockRepo.persistComputedLines as jest.Mock).mock.calls.flatMap(
      (c: any) => c[1].map((v: any) => v.lineId),
    );
    expect(computedIds).not.toContain('line-uuid-ship');
  });

  it('emite el documento vía IErpPort y completa la orden con el bsaleDocumentId devuelto', async () => {
    const result = await useCase.execute(actor);

    // Payload canónico: scope de escritura FUSE + detalle calculado con la calculadora.
    // Perfil por defecto = DEMO CPN 18618 (doc 88, oficina 1, lista 22, pago 1).
    expect(mockErp.emitSalesDocument).toHaveBeenCalledTimes(1);
    expect(mockErp.emitSalesDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        documentTypeId: 88,
        officeId: 1,
        priceListId: 22,
        paymentTypeId: 1,
        dispatch: 0,
        salesId: 'SHOPIFY-6190482190',
        clientId: 9012,
        totalAmountPen: 171, // 159 de prenda + 12 de flete Lima
        details: [
          expect.objectContaining({ variantId: 1563, quantity: 1, netUnitValue: 134.745762711864, discount: 0, taxId: '[1]' }),
          expect.objectContaining({ variantId: 453, quantity: 1, netUnitValue: 10.169491525424, discount: 0, taxId: '[1]' }),
        ],
      }),
    );
    // El DEMO no usa sellerId (el script de sandbox no lo envía)
    expect((mockErp.emitSalesDocument as jest.Mock).mock.calls[0][0].sellerId).toBeUndefined();

    expect(result.emitted).toBe(1);
    expect(mockRepo.saveState).toHaveBeenLastCalledWith(
      'order-uuid-1',
      OrderState.COMPLETED,
      expect.objectContaining({ bsaleDocumentId: 89412, bsaleSerialNumber: 'TK08-1066' }),
    );
    expect(mockAudit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'SALE_DOCUMENT_EMITTED',
        targetRef: 'order-uuid-1',
        payloadDiff: expect.objectContaining({
          bsaleDocumentId: 89412,
          bsaleSerialNumber: 'TK08-1066',
          salesId: 'SHOPIFY-6190482190',
        }),
      }),
    );
  });

  it('corrige el placeholder bsaleNetUnitValue=0 persistiendo el neto calculado en la línea', async () => {
    await useCase.execute(actor);

    expect(mockRepo.persistComputedLines).toHaveBeenCalledWith('order-uuid-1', [
      { lineId: 'line-uuid-1', netUnitValue: 134.745762711864, discountPercent: 0 },
    ]);
  });

  it('aplica la máquina de estados legalmente: RECEIVED → VALIDATED → MAY_WRITE → RECONCILING (lock) → COMPLETED', async () => {
    await useCase.execute(actor);

    const states = mockRepo.saveState.mock.calls.map((c) => c[1]);
    expect(states).toEqual([
      OrderState.VALIDATED,
      OrderState.MAY_WRITE,
      OrderState.RECONCILING,
      OrderState.COMPLETED,
    ]);
  });

  it('deja la orden en RECONCILING con auditoría SALE_EMISSION_FAILED cuando el POST es ambiguo', async () => {
    mockErp.emitSalesDocument.mockRejectedValueOnce(
      new Error('POST_AMBIGUOUS: Error al emitir en BSale (ETIMEDOUT).'),
    );

    const result = await useCase.execute(actor);

    expect(result.reconciling).toBe(1);
    expect(mockRepo.saveState).toHaveBeenCalledWith(
      'order-uuid-1',
      OrderState.RECONCILING,
      expect.objectContaining({ errorCode: 'POST_AMBIGUOUS' }),
    );
    expect(mockAudit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'SALE_EMISSION_FAILED',
        targetRef: 'order-uuid-1',
        payloadDiff: expect.objectContaining({
          error: expect.stringContaining('POST_AMBIGUOUS'),
        }),
      }),
    );
    // Jamás completar sin documento
    expect(mockRepo.saveState).not.toHaveBeenCalledWith(
      'order-uuid-1',
      OrderState.COMPLETED,
      expect.anything(),
    );
  });

  it('es idempotente: una segunda corrida no vuelve a emitir la misma orden', async () => {
    const first = await useCase.execute(actor);
    const second = await useCase.execute(actor);

    expect(first.emitted).toBe(1);
    expect(second.emitted).toBe(0);
    expect(mockErp.emitSalesDocument).toHaveBeenCalledTimes(1);
    expect(orders[0].state).toBe(OrderState.COMPLETED);
    expect(orders[0].bsaleDocumentId).toBe(89412);
  });

  it('omite órdenes que ya tienen bsaleDocumentId aunque el repo las devuelva', async () => {
    orders[0].bsaleDocumentId = 65773;
    mockRepo.findPendingEmission.mockResolvedValue([orders[0]]);

    const result = await useCase.execute(actor);

    expect(result.skipped).toBe(1);
    expect(mockErp.emitSalesDocument).not.toHaveBeenCalled();
  });

  it('mantiene el ticket limpio omitiendo `comment` y envía observaciones solo en dynamicAttributes', async () => {
    mockRepo.listObservations.mockResolvedValue([
      {
        id: 'obs-1',
        text: 'Unir el pedido 1724 con el 1725',
        authorName: 'Samir (Dirección FUSE)',
        createdAt: new Date('2026-11-23T10:00:00.000Z'),
      },
      {
        id: 'obs-2',
        text: 'Cliente pide factura',
        authorName: 'María Quispe',
        createdAt: new Date('2026-11-23T11:00:00.000Z'),
      },
    ]);

    await useCase.execute(actor);

    const input = (mockErp.emitSalesDocument as jest.Mock).mock.calls[0][0];
    // No se envía `comment` para evitar que BSale imprima notas internas en la boleta.
    expect(input.comment).toBeUndefined();
    expect(input.dynamicAttributes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          dynamicAttributeId: 95,
          description: expect.stringContaining('Unir el pedido 1724 con el 1725'),
        }),
      ]),
    );
    expect(mockErp.addDocumentComment).not.toHaveBeenCalled();
  });

  it('omite el `comment` cuando el pedido no tiene observaciones', async () => {
    await useCase.execute(actor);

    const input = (mockErp.emitSalesDocument as jest.Mock).mock.calls[0][0];
    expect(input.comment).toBeUndefined();
  });

  it('un fallo al LEER las observaciones NUNCA tumba la emisión ya confirmada', async () => {
    mockRepo.listObservations.mockRejectedValueOnce(new Error('db caída'));

    const result = await useCase.execute(actor);

    expect(result.emitted).toBe(1);
    expect(mockRepo.saveState).toHaveBeenLastCalledWith(
      'order-uuid-1',
      OrderState.COMPLETED,
      expect.objectContaining({ bsaleDocumentId: 89412 }),
    );
    // Sin lectura no hay comment (honesto): la emisión no depende de las observaciones.
    const input = (mockErp.emitSalesDocument as jest.Mock).mock.calls[0][0];
    expect(input.comment).toBeUndefined();
  });

  it('deriva a REVIEW_REQUIRED sin emitir cuando el total de Shopify no es representable', async () => {
    orders[0].grossTotalPen = '100.00'; // 159 de línea no cuadra con 100 cobrados

    const result = await useCase.execute(actor);

    expect(result.reviewRequired).toBe(1);
    expect(mockErp.emitSalesDocument).not.toHaveBeenCalled();
    expect(mockRepo.saveState).toHaveBeenLastCalledWith(
      'order-uuid-1',
      OrderState.REVIEW_REQUIRED,
      expect.objectContaining({ errorCode: 'ORDER_TOTAL_NOT_REPRESENTABLE' }),
    );
    expect(mockAudit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: 'SALE_EMISSION_FAILED' }),
    );
  });

  it('emite documento Tipo 49 (Recojo LN) sin línea de flete', async () => {
    orders[0].documentTypeId = 49;
    orders[0].shippingServiceVariantId = null;
    orders[0].grossTotalPen = '159.00';

    await useCase.execute(actor);

    expect(mockErp.emitSalesDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        documentTypeId: 88, // clasificación FUSE 49 → perfil DEMO BSALE_DOC_TYPE_RECOJO
        totalAmountPen: 159,
        details: [expect.objectContaining({ variantId: 1563 })],
      }),
    );
    expect(mockErp.emitSalesDocument).toHaveBeenCalledTimes(1);
  });

  it('usa el perfil descubierto de la instancia de producción (49/50, oficina 3, vendedor 8, lista 4, pago 14)', async () => {
    useCase = new EmitPendingOrdersUseCase(
      mockErp,
      mockRepo,
      mockAudit,
      resolverOf(PRODUCTION_PROFILE),
      undefined,
      undefined,
      mockEmitConfig,
    );
    orders[0].documentTypeId = 50;

    await useCase.execute(actor);

    expect(mockErp.emitSalesDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        documentTypeId: 50,
        officeId: 3,
        sellerId: 8,
        priceListId: 4,
        paymentTypeId: 14,
        emissionDate: 1794268800, // paid_at 2026-11-10T16:45Z → medianoche UTC del 10/11 (Lima)
        paymentRecordDate: 1794329100,
      }),
    );
  });

  it('mapea la clasificación FUSE 49 → docTypeRecojo del perfil descubierto', async () => {
    useCase = new EmitPendingOrdersUseCase(
      mockErp,
      mockRepo,
      mockAudit,
      resolverOf(PRODUCTION_PROFILE),
      undefined,
      undefined,
      mockEmitConfig,
    );
    orders[0].documentTypeId = 49;
    orders[0].shippingServiceVariantId = null;
    orders[0].grossTotalPen = '159.00';

    await useCase.execute(actor);

    expect(mockErp.emitSalesDocument).toHaveBeenCalledWith(
      expect.objectContaining({ documentTypeId: 49, officeId: 3 }),
    );
  });

  describe('Auto-recuperación acotada de REVIEW_REQUIRED', () => {
    beforeEach(() => {
      // La feature está puertada por EMISSION_AUTO_RETRY (default off en el
      // runtime; aquí el doble del puerto se enciende SOLO en estas pruebas).
      mockEmitConfig.isAutoRetryEnabled.mockReturnValue(true);
    });
    afterEach(() => {
      mockEmitConfig.isAutoRetryEnabled.mockReturnValue(false);
    });

    it('recupera órdenes con fallo sistémico (BSALE_HTTP_ERROR) y las emite en la misma corrida', async () => {
      orders[0].state = OrderState.REVIEW_REQUIRED;
      orders[0].errorCode = 'BSALE_HTTP_ERROR_400';
      orders[0].reviewContext = { source: 'SALE_EMISSION_FAILED', autoRetryAttempts: 0 };
      mockRepo.findReviewRequired.mockResolvedValue([orders[0]]);

      const result = await useCase.execute(actor);

      expect(result.recovered).toBe(1);
      expect(mockRepo.saveState).toHaveBeenCalledWith(
        'order-uuid-1',
        OrderState.VALIDATED,
        expect.objectContaining({
          errorCode: null,
          reviewContext: expect.objectContaining({ autoRetryAttempts: 1 }),
        }),
      );
      expect(result.emitted).toBe(1);
      expect(mockRepo.saveState).toHaveBeenLastCalledWith(
        'order-uuid-1',
        OrderState.COMPLETED,
        expect.objectContaining({ bsaleDocumentId: 89412, reviewContext: null }),
      );
    });

    it('respeta el tope de 3 auto-reintentos: a la 4ta vez ya no vuelve a VALIDATED', async () => {
      orders[0].state = OrderState.REVIEW_REQUIRED;
      orders[0].errorCode = 'BSALE_HTTP_ERROR_400';
      orders[0].reviewContext = { autoRetryAttempts: 3 };
      mockRepo.findReviewRequired.mockResolvedValue([orders[0]]);

      const result = await useCase.execute(actor);

      expect(result.recovered).toBe(0);
      expect(result.emitted).toBe(0);
      expect(mockRepo.saveState).not.toHaveBeenCalled();
      expect(mockErp.emitSalesDocument).not.toHaveBeenCalled();
    });

    it('no auto-reintenta errores de datos que no son sistémicos', async () => {
      orders[0].state = OrderState.REVIEW_REQUIRED;
      orders[0].errorCode = 'VARIANT_MAPPING_MISSING';
      mockRepo.findReviewRequired.mockResolvedValue([orders[0]]);

      const result = await useCase.execute(actor);

      expect(result.recovered).toBe(0);
      expect(mockRepo.saveState).not.toHaveBeenCalled();
      expect(mockErp.emitSalesDocument).not.toHaveBeenCalled();
    });

    it('conserva el contador de intentos cuando la orden vuelve a fallar', async () => {
      orders[0].state = OrderState.REVIEW_REQUIRED;
      orders[0].errorCode = 'BSALE_HTTP_ERROR_400';
      orders[0].reviewContext = { autoRetryAttempts: 1 };
      mockRepo.findReviewRequired.mockResolvedValue([orders[0]]);
      mockErp.emitSalesDocument.mockRejectedValueOnce(
        new Error('POST_AMBIGUOUS: timeout de red'),
      );

      await useCase.execute(actor);

      // El reintento quedó en 2 y se conserva en el reviewContext del fallo
      expect(mockRepo.saveState).toHaveBeenCalledWith(
        'order-uuid-1',
        OrderState.VALIDATED,
        expect.objectContaining({
          reviewContext: expect.objectContaining({ autoRetryAttempts: 2 }),
        }),
      );
      expect(mockRepo.saveState).toHaveBeenCalledWith(
        'order-uuid-1',
        OrderState.RECONCILING,
        expect.objectContaining({
          errorCode: 'POST_AMBIGUOUS',
          reviewContext: expect.objectContaining({ autoRetryAttempts: 2 }),
        }),
      );
    });
  });

  describe('Disparo manual de emit-pending (auto-retry apagado)', () => {
    beforeEach(() => {
      // Decisión del usuario: EMISSION_AUTO_RETRY queda PAUSADO (apagado).
      mockEmitConfig.isAutoRetryEnabled.mockReturnValue(false);
    });

    it('recupera REVIEW_REQUIRED reintentables cuando el humano dispara emit-pending', async () => {
      // Los 8 pedidos con descuento real capturado siguen en REVIEW_REQUIRED
      // con ORDER_TOTAL_NOT_REPRESENTABLE: el disparo manual (único camino de
      // emisión) debe devolverlos a VALIDATED y emitirlos en la misma corrida.
      orders[0].state = OrderState.REVIEW_REQUIRED;
      orders[0].errorCode = 'ORDER_TOTAL_NOT_REPRESENTABLE';
      orders[0].reviewContext = {
        source: 'SALE_EMISSION_FAILED',
        errorCode: 'ORDER_TOTAL_NOT_REPRESENTABLE',
        autoRetryAttempts: 1,
      };
      mockRepo.findReviewRequired.mockResolvedValue([orders[0]]);

      const result = await useCase.execute({ ...actor, manual: true });

      expect(result.recovered).toBe(1);
      expect(result.emitted).toBe(1);
      expect(mockRepo.saveState).toHaveBeenLastCalledWith(
        'order-uuid-1',
        OrderState.COMPLETED,
        expect.objectContaining({ bsaleDocumentId: 89412, reviewContext: null }),
      );
    });

    it('el camino automático sigue pausado: sin manual y con EMISSION_AUTO_RETRY apagado no toca REVIEW_REQUIRED', async () => {
      orders[0].state = OrderState.REVIEW_REQUIRED;
      orders[0].errorCode = 'ORDER_TOTAL_NOT_REPRESENTABLE';
      orders[0].reviewContext = { autoRetryAttempts: 1 };
      mockRepo.findReviewRequired.mockResolvedValue([orders[0]]);

      const result = await useCase.execute({ actorRole: 'Sistema' });

      expect(result.recovered).toBe(0);
      expect(result.emitted).toBe(0);
      expect(mockRepo.saveState).not.toHaveBeenCalled();
      expect(mockErp.emitSalesDocument).not.toHaveBeenCalled();
    });

    it('construcción legacy sin el puerto inyectado mantiene el auto-retry apagado (default histórico)', async () => {
      // Especs que construyen el caso de uso a mano sin pasar el puerto:
      // el guard debe comportarse como EMISSION_AUTO_RETRY ausente (apagado).
      useCase = new EmitPendingOrdersUseCase(
        mockErp,
        mockRepo,
        mockAudit,
        resolverOf(DEMO_PROFILE),
      );
      orders[0].state = OrderState.REVIEW_REQUIRED;
      orders[0].errorCode = 'BSALE_HTTP_ERROR_400';
      orders[0].reviewContext = { autoRetryAttempts: 0 };
      mockRepo.findReviewRequired.mockResolvedValue([orders[0]]);

      const result = await useCase.execute({ actorRole: 'Sistema' });

      expect(result.recovered).toBe(0);
      expect(mockRepo.findReviewRequired).not.toHaveBeenCalled();
      expect(mockRepo.saveState).not.toHaveBeenCalled();
    });
  });

  it('aborta la corrida sin tocar estados cuando BSale responde 401 (fallo sistémico)', async () => {
    orders.push({ ...baseOrder(), id: 'order-uuid-2', salesId: 'SHOPIFY-2', orderNumber: '#1725' });
    mockErp.resolveOrCreateClient.mockRejectedValueOnce(
      new Error('BSALE_HTTP_ERROR: 401 Unauthorized | Sorry, this request can not be authenticated'),
    );

    const result = await useCase.execute(actor);

    expect(result.aborted).toBe(true);
    expect(result.abortReason).toContain('401');
    expect(mockRepo.saveState).not.toHaveBeenCalled();
    expect(mockErp.emitSalesDocument).not.toHaveBeenCalled();
    expect(result.results).toHaveLength(1); // la segunda orden ni se intentó
  });

  it('dual-write: tras procesar cada orden se espeja orders_journal → orders/order_shipments (Fase 2)', async () => {
    const dualWrite: any = {
      syncOrder: jest
        .fn()
        .mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'updated' }),
    };
    useCase = new EmitPendingOrdersUseCase(
      mockErp,
      mockRepo,
      mockAudit,
      resolverOf(DEMO_PROFILE),
      undefined,
      undefined,
      mockEmitConfig,
      dualWrite,
    );

    const result = await useCase.execute(actor);

    expect(result.emitted).toBe(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith('order-uuid-1');
    // La transición de estado del emisor quedó espejada DESPUÉS de persistirla.
    expect((mockRepo.saveState as jest.Mock).mock.calls.length).toBeGreaterThan(0);
    expect((dualWrite.syncOrder as jest.Mock).mock.calls[0][0]).toBe('order-uuid-1');
  });
});
