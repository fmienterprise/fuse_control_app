import { OrderState } from '@fuse/shared-types';
import {
  EmitPendingOrdersUseCase,
  IEmissionJournalRepository,
  EmissionOrder,
} from './emit-pending-orders.use-case';
import { IErpPort } from '../../../../shared/ports/erp.port';
import { ISalesEmitConfigPort } from '../../../../shared/ports/sales-emit-config.port';
import {
  BsaleEmissionProfile,
  BsaleEmissionProfileResolver,
} from '../../../../shared/adapters/bsale/bsale-emission-profile';
import { AuditLogWriter } from '../../../../shared/infrastructure/audit-log.writer';

/** Perfil DEMO que el descubrimiento resuelve en el mundo de estas pruebas. */
const DEMO_PROFILE: BsaleEmissionProfile = {
  docTypeRecojo: 88,
  docTypeEnvio: 88,
  officeId: 1,
  sellerId: undefined,
  priceListId: 22,
  paymentTypeId: 1,
  taxId: '[1]',
};

/** Perfil de la instancia en que los scripts de Samir YA emitieron. */
const PRODUCTION_PROFILE: BsaleEmissionProfile = {
  docTypeRecojo: 49,
  docTypeEnvio: 50,
  officeId: 3,
  sellerId: 8,
  priceListId: 4,
  paymentTypeId: 14,
  taxId: '[1]',
};

const resolverOf = (profile: BsaleEmissionProfile): BsaleEmissionProfileResolver => ({
  resolve: async () => profile,
});

/**
 * HU-004 — Emisión automática de documentos de venta en BSale (TDD Suite).
 * Samir: "QUE SE EMITAN SOLAS LAS ORDENES PAGADAS, PERO JAMÁS DOS VECES
 * LA MISMA ORDEN Y SI FALLA QUE QUEDE PARA REVISIÓN, NO PERDIDA."
 */
describe('EmitPendingOrdersUseCase (TDD Suite — HU-004 emisión automática BSale)', () => {
  let useCase: EmitPendingOrdersUseCase;
  let mockRepo: jest.Mocked<IEmissionJournalRepository>;
  let mockErp: jest.Mocked<IErpPort>;
  let mockAudit: jest.Mocked<AuditLogWriter>;
  let mockEmitConfig: jest.Mocked<ISalesEmitConfigPort>;
  let orders: EmissionOrder[];

  const PROFILE_ENV_KEYS = [
    'BSALE_DOC_TYPE_RECOJO',
    'BSALE_DOC_TYPE_ENVIO',
    'BSALE_OFFICE_ID',
    'BSALE_SELLER_ID',
    'BSALE_PRICE_LIST_ID',
    'BSALE_PAYMENT_TYPE_ID',
    'BSALE_TAX_ID',
  ];

  beforeEach(() => {
    // Perfil DEMO determinista (sin variables de entorno heredadas)
    for (const key of PROFILE_ENV_KEYS) delete process.env[key];
  });

  afterEach(() => {
    for (const key of PROFILE_ENV_KEYS) delete process.env[key];
  });

  const actor = { userId: 'user-uuid-1', actorRole: 'Ow', ipAddress: '127.0.0.1' };

  const baseOrder = (): EmissionOrder => ({
    id: 'order-uuid-1',
    shopifyOrderId: '6190482190',
    orderNumber: '#1724',
    salesId: 'SHOPIFY-6190482190',
    state: OrderState.RECEIVED,
    documentTypeId: 50,
    shippingServiceVariantId: 453,
    bsaleDocumentId: null,
    customerDniRuc: '60749888',
    customerName: 'María Fernanda Ríos',
    grossTotalPen: '171.00',
    paidAt: new Date('2026-11-10T16:45:00.000Z'),
    lines: [
      {
        id: 'line-uuid-1',
        shopifyVariantId: '49085196468324',
        bsaleVariantId: 0, // El webhook siempre guarda 0: se cruza con variant_mappings
        quantity: 1,
        shopifyUnitPricePen: '159.00',
        allocatedDiscountPen: '0.00',
      },
    ],
  });

  /** Repo en memoria: replica el filtro real (estados emitibles + sin documento). */
  function wireInMemoryRepo() {
    mockRepo.findPendingEmission.mockImplementation(async () =>
      orders.filter(
        (o) =>
          [OrderState.RECEIVED, OrderState.VALIDATED, OrderState.MAY_WRITE].includes(o.state) &&
          !o.bsaleDocumentId,
      ),
    );
    mockRepo.saveState.mockImplementation(async (orderId, state, patch) => {
      const o = orders.find((x) => x.id === orderId);
      if (!o) return;
      o.state = state;
      if (patch?.bsaleDocumentId) o.bsaleDocumentId = patch.bsaleDocumentId;
      if (patch?.errorCode !== undefined) o.errorCode = patch.errorCode;
      if (patch?.reviewContext !== undefined) o.reviewContext = patch.reviewContext;
    });
  }

  beforeEach(() => {
    orders = [baseOrder()];
    mockRepo = {
      findPendingEmission: jest.fn(),
      findReviewRequired: jest.fn().mockResolvedValue([]),
      resolveBsaleVariantIds: jest.fn().mockResolvedValue({ '49085196468324': 1563 }),
      persistComputedLines: jest.fn().mockResolvedValue(undefined),
      saveState: jest.fn().mockResolvedValue(undefined),
      listObservations: jest.fn().mockResolvedValue([]),
      saveContactFields: jest.fn().mockResolvedValue(undefined),
      isFraudHeld: jest.fn().mockResolvedValue(false),
    };
    mockErp = {
      fetchOfficeStocks: jest.fn().mockResolvedValue([]),
      fetchVariantPrices: jest.fn().mockResolvedValue([]),
      fetchStockHistory: jest.fn().mockResolvedValue([]),
      emitSalesDocument: jest.fn().mockResolvedValue({
        documentId: 89412,
        salesId: 'SHOPIFY-6190482190',
        serialNumber: 'TK08-1066',
      }),
      resolveOrCreateClient: jest.fn().mockResolvedValue(9012),
      addDocumentComment: jest.fn().mockResolvedValue(undefined),
      addClientNote: jest.fn().mockResolvedValue({ clientId: 9012, note: '' }),
      readDocumentObservations: jest.fn(),
      readClientNote: jest.fn(),
    };
    mockAudit = {
      write: jest.fn().mockResolvedValue({ id: 'audit-1' }),
    } as any;
    // Puerto de configuración (G-07): doble con el default histórico (apagado).
    mockEmitConfig = {
      isAutoRetryEnabled: jest.fn(() => false),
    };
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
});

/**
 * HU-007 CA-5 / FT-004 RF-006 — guard duro antifraude en la EMISIÓN de
 * documentos: el pedido en retención por contracargo NO se emite (se consulta
 * `fraud_hold` ANTES del POST) y, al liberarlo, vuelve a emitirse solo.
 */
describe('EmitPendingOrdersUseCase — retención por contracargo (HU-007 CA-5)', () => {
  let useCase: EmitPendingOrdersUseCase;
  let mockRepo: jest.Mocked<IEmissionJournalRepository>;
  let mockErp: jest.Mocked<IErpPort>;
  let mockAudit: jest.Mocked<AuditLogWriter>;
  let mockEmitConfig: jest.Mocked<ISalesEmitConfigPort>;
  let orders: EmissionOrder[];

  const actor = { userId: 'user-uuid-1', actorRole: 'Ow', ipAddress: '127.0.0.1' };

  const baseOrder = (): EmissionOrder => ({
    id: 'order-uuid-hold',
    shopifyOrderId: '6190482191',
    orderNumber: '#1750',
    salesId: 'SHOPIFY-6190482191',
    state: OrderState.RECEIVED,
    documentTypeId: 50,
    shippingServiceVariantId: 453,
    bsaleDocumentId: null,
    customerDniRuc: '60749888',
    customerName: 'María Fernanda Ríos',
    grossTotalPen: '171.00',
    paidAt: new Date('2026-11-10T16:45:00.000Z'),
    lines: [
      {
        id: 'line-uuid-hold',
        shopifyVariantId: '49085196468324',
        bsaleVariantId: 1563,
        quantity: 1,
        shopifyUnitPricePen: '159.00',
        allocatedDiscountPen: '0.00',
      },
    ],
  });

  beforeEach(() => {
    orders = [baseOrder()];
    mockRepo = {
      findPendingEmission: jest.fn(async () => [...orders]),
      findReviewRequired: jest.fn().mockResolvedValue([]),
      resolveBsaleVariantIds: jest.fn().mockResolvedValue({ '49085196468324': 1563 }),
      persistComputedLines: jest.fn().mockResolvedValue(undefined),
      saveState: jest.fn().mockResolvedValue(undefined),
      listObservations: jest.fn().mockResolvedValue([]),
      saveContactFields: jest.fn().mockResolvedValue(undefined),
      isFraudHeld: jest.fn().mockResolvedValue(false),
    };
    mockErp = {
      fetchOfficeStocks: jest.fn().mockResolvedValue([]),
      fetchVariantPrices: jest.fn().mockResolvedValue([]),
      fetchStockHistory: jest.fn().mockResolvedValue([]),
      emitSalesDocument: jest.fn().mockResolvedValue({
        documentId: 89413,
        salesId: 'SHOPIFY-6190482191',
      }),
      resolveOrCreateClient: jest.fn().mockResolvedValue(9012),
      addDocumentComment: jest.fn().mockResolvedValue(undefined),
      addClientNote: jest.fn().mockResolvedValue({ clientId: 9012, note: '' }),
      readDocumentObservations: jest.fn(),
      readClientNote: jest.fn(),
    };
    mockAudit = { write: jest.fn().mockResolvedValue({ id: 'audit-1' }) } as any;
    // Puerto de configuración (G-07): doble con el default histórico (apagado).
    mockEmitConfig = {
      isAutoRetryEnabled: jest.fn(() => false),
    };
    mockRepo.saveState.mockImplementation(async (orderId, state, patch) => {
      const order = orders.find((o) => o.id === orderId);
      if (!order) return;
      order.state = state;
      if (patch?.bsaleDocumentId) order.bsaleDocumentId = patch.bsaleDocumentId;
    });
    useCase = new EmitPendingOrdersUseCase(
      mockErp,
      mockRepo,
      mockAudit,
      { resolve: async () => PRODUCTION_PROFILE },
      undefined,
      undefined,
      mockEmitConfig,
    );
  });

  it('pedido RETENIDO por contracargo → NO se emite: sin POST, sin transición y resultado SKIPPED', async () => {
    mockRepo.isFraudHeld.mockResolvedValue(true);

    const result = await useCase.execute(actor);

    expect(mockRepo.isFraudHeld).toHaveBeenCalledWith('order-uuid-hold');
    expect(mockErp.emitSalesDocument).not.toHaveBeenCalled();
    expect(result.emitted).toBe(0);
    expect(result.skipped).toBe(1);
    expect(orders[0].state).toBe(OrderState.RECEIVED);
    expect(orders[0].bsaleDocumentId).toBeNull();
  });

  it('RETENCIÓN LIBERADA (fraud_hold=false) → la orden se emite normalmente', async () => {
    mockRepo.isFraudHeld.mockResolvedValue(false);

    const result = await useCase.execute(actor);

    expect(mockErp.emitSalesDocument).toHaveBeenCalledTimes(1);
    expect(result.emitted).toBe(1);
    expect(orders[0].bsaleDocumentId).toBe(89413);
  });

  it('freno previo de stock BSale: si falta stock en oficina deriva a REVIEW_REQUIRED (INSUFFICIENT_BSALE_STOCK) sin emitir', async () => {
    mockErp.fetchOfficeStocks.mockResolvedValueOnce([
      { variantId: 1563, quantity: 0, quantityReserved: 0, quantityAvailable: 0 },
    ]);

    const result = await useCase.execute(actor);

    expect(mockErp.emitSalesDocument).not.toHaveBeenCalled();
    expect(result.emitted).toBe(0);
    expect(result.reviewRequired).toBe(1);
    expect(orders[0].state).toBe(OrderState.REVIEW_REQUIRED);
    expect(mockRepo.saveState).toHaveBeenCalledWith(
      'order-uuid-hold',
      OrderState.REVIEW_REQUIRED,
      expect.objectContaining({
        errorCode: 'INSUFFICIENT_BSALE_STOCK',
        reviewContext: expect.objectContaining({
          officeId: 3,
          shortages: [
            expect.objectContaining({
              lineId: 'line-uuid-hold',
              bsaleVariantId: 1563,
              requiredQty: 1,
              bsaleAvailable: 0,
            }),
          ],
        }),
      }),
    );
  });

  it('freno previo de stock BSale: si el operador aprobó stock físico (stockOverrideApproved) permite emitir', async () => {
    orders[0].state = OrderState.VALIDATED;
    orders[0].reviewContext = { stockOverrideApproved: true };
    mockErp.fetchOfficeStocks.mockResolvedValueOnce([
      { variantId: 1563, quantity: 0, quantityReserved: 0, quantityAvailable: 0 },
    ]);

    const result = await useCase.execute(actor);

    expect(mockErp.emitSalesDocument).toHaveBeenCalledTimes(1);
    expect(result.emitted).toBe(1);
    expect(orders[0].bsaleDocumentId).toBe(89413);
  });

  it('freno previo de stock BSale: dos órdenes compitiendo por 1 sola unidad en lote emiten la primera y frenan la segunda', async () => {
    const second = {
      ...baseOrder(),
      id: 'order-uuid-second',
      shopifyOrderId: '6190482192',
      orderNumber: '#1751',
      salesId: 'SHOPIFY-6190482192',
    };
    orders = [baseOrder(), second];
    mockErp.fetchOfficeStocks.mockResolvedValueOnce([
      { variantId: 1563, quantity: 1, quantityReserved: 0, quantityAvailable: 1 },
    ]);

    const result = await useCase.execute(actor);

    expect(mockErp.emitSalesDocument).toHaveBeenCalledTimes(1);
    expect(result.emitted).toBe(1);
    expect(result.reviewRequired).toBe(1);
    expect(orders[0].state).toBe(OrderState.COMPLETED);
    expect(orders[1].state).toBe(OrderState.REVIEW_REQUIRED);
  });

  it('S5: si resolveOrCreateClient lanza CLIENT_DNI_UNVERIFIED deriva a REVIEW_REQUIRED sin emitir comprobante', async () => {
    mockErp.resolveOrCreateClient.mockRejectedValueOnce(
      new Error(
        'CLIENT_DNI_UNVERIFIED: El DNI «78901234» no fue encontrado en RENIEC. Completa o corrige los datos del cliente en FUSE Control para emitir en BSale.',
      ),
    );

    const result = await useCase.execute(actor);

    expect(mockErp.emitSalesDocument).not.toHaveBeenCalled();
    expect(result.emitted).toBe(0);
    expect(result.reviewRequired).toBe(1);
    expect(orders[0].state).toBe(OrderState.REVIEW_REQUIRED);
    expect(mockRepo.saveState).toHaveBeenCalledWith(
      'order-uuid-hold',
      OrderState.REVIEW_REQUIRED,
      expect.objectContaining({
        errorCode: 'CLIENT_DNI_UNVERIFIED',
      }),
    );
  });

  it('S5: cuando reviewContext.manualCustomerVerified=true pasa skipDniLookup=true a resolveOrCreateClient y emite automáticamente', async () => {
    orders[0].state = OrderState.VALIDATED;
    orders[0].reviewContext = { manualCustomerVerified: true };

    const result = await useCase.execute(actor);

    expect(mockErp.resolveOrCreateClient).toHaveBeenCalledWith(
      expect.objectContaining({
        code: orders[0].customerDniRuc,
        name: orders[0].customerName,
        skipDniLookup: true,
      }),
    );
    expect(mockErp.emitSalesDocument).toHaveBeenCalledTimes(1);
    expect(result.emitted).toBe(1);
    expect(orders[0].bsaleDocumentId).toBe(89413);
  });

  it('T24: cuando BSale/RENIEC devuelve nombre real validado, actualiza y persiste customerName en el pedido', async () => {
    orders[0].customerName = 'mafer shopify';
    (mockErp as any).resolveOrCreateClientWithName = jest.fn().mockResolvedValueOnce({
      clientId: 9012,
      resolvedName: 'MARIA FERNANDA RIOS PEREZ',
    });

    const result = await useCase.execute(actor);

    expect(result.emitted).toBe(1);
    expect(orders[0].customerName).toBe('MARIA FERNANDA RIOS PEREZ');
    expect(mockRepo.saveState).toHaveBeenLastCalledWith(
      'order-uuid-hold',
      OrderState.COMPLETED,
      expect.objectContaining({
        bsaleDocumentId: 89413,
        customerName: 'MARIA FERNANDA RIOS PEREZ',
      }),
    );
  });

  it('T25: si resolveOrCreateClientWithName lanza CLIENT_DNI_UNVERIFIED deriva a REVIEW_REQUIRED sin emitir comprobante', async () => {
    (mockErp as any).resolveOrCreateClientWithName = jest
      .fn()
      .mockRejectedValueOnce(
        new Error(
          'CLIENT_DNI_UNVERIFIED: El DNI «78901234» no fue encontrado en RENIEC. Completa o corrige los datos del cliente en FUSE Control para emitir en BSale.',
        ),
      );

    const result = await useCase.execute(actor);

    expect(mockErp.emitSalesDocument).not.toHaveBeenCalled();
    expect(result.emitted).toBe(0);
    expect(result.reviewRequired).toBe(1);
    expect(orders[0].state).toBe(OrderState.REVIEW_REQUIRED);
    expect(mockRepo.saveState).toHaveBeenCalledWith(
      'order-uuid-hold',
      OrderState.REVIEW_REQUIRED,
      expect.objectContaining({
        errorCode: 'CLIENT_DNI_UNVERIFIED',
      }),
    );
  });
});
