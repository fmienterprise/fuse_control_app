import { GetSalesOrderDetailUseCase } from './get-order-detail.query';

/**
 * Auditoría L17 hallazgo HIGH #1 — `olvaScope` server-owned en el DTO de
 * detalle: la regla `shouldRestrictOlvaToLimaCallao` se evalúa con los hechos
 * PERSISTIDOS de la orden (courier/bulto/zona/método) y el resultado viaja en
 * el DTO; la vista V2 solo lo muestra y jamás decide cobertura.
 *
 * Hechos que alimentan la regla (mismas entradas que el front):
 *   · courier: persistido → hint del cliente → método 454/453;
 *   · bulto: `quote_bulto` si es un bulto válido, si no el por defecto
 *     `caja_xs` de la calculadora (el front usa su estado, siempre válido);
 *   · zona: `quote_zona` persistido, si no la zona preseleccionada desde el
 *     destino (provincia fuera de Lima/Callao → 'provincia').
 */
describe('GetSalesOrderDetailUseCase — olvaScope (L17 HIGH #1)', () => {
  const makeOrder = (over: Record<string, any> = {}) => ({
    id: 'uuid-det-1',
    shopifyOrderId: '9001',
    orderNumber: '#1900',
    salesId: 'SHOPIFY-9001',
    source: 'SHOPIFY',
    channel: 'WEB',
    state: 'VALIDATED',
    errorCode: null,
    documentTypeId: 50,
    shippingServiceVariantId: 453 as number | null,
    bsaleDocumentId: null as number | null,
    customerDniRuc: '61137172',
    customerName: 'Cliente FUSE',
    grossTotalPen: '173.44',
    paidAt: '2026-01-01T10:00:00.000Z',
    lines: [],
    ...over,
  });

  const makeTyped = (over: Record<string, any> = {}) => ({
    isFraudHeld: false,
    fraudHoldMeta: null,
    customerPhone: null,
    salesChannel: null,
    shipment: {
      flowState: null,
      carrier: null,
      guideNumber: null,
      courierVerificationCode: null,
      pickupPin: null,
      dispatchSerial: null,
      dispatchRetry: null,
      preparedBy: null,
      preparedAt: null,
      deliveryMode: null,
      destination: null,
      quote: null,
      ...((over.shipment as Record<string, any>) ?? {}),
    },
    ...((over.rest as Record<string, any>) ?? {}),
  });

  const build = (row: any, typed: any = null) => {
    const data: any = {
      orderJournal: { findFirst: jest.fn().mockResolvedValue(row) },
      order: { findUnique: jest.fn().mockResolvedValue(typed) },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    const lookup: any = { findByIdOrShopifyId: jest.fn().mockResolvedValue(row) };
    return { useCase: new GetSalesOrderDetailUseCase(data, lookup), data };
  };

  it('método 453 + ficha lima → lima_callao (restricción activa)', async () => {
    const { useCase } = build(
      makeOrder({ shippingServiceVariantId: 453 }),
      makeTyped({
        shipment: { quote: { bulto: 'caja_xs', zona: 'lima', tariffPen: 'S/ 13.00' } },
      }),
    );

    const dto = await useCase.execute('uuid-det-1');

    expect(dto.olvaScope).toBe('lima_callao');
  });

  it('método 454 → national (cobertura nacional, cualquier ficha)', async () => {
    const { useCase } = build(
      makeOrder({ shippingServiceVariantId: 454 }),
      makeTyped({
        shipment: { quote: { bulto: 'caja_xs', zona: 'lima', tariffPen: 'S/ 18.00 – 25.00' } },
      }),
    );

    const dto = await useCase.execute('uuid-det-1');

    expect(dto.olvaScope).toBe('national');
  });

  it('sin ficha y destino en Lima Metropolitana → lima_callao (zona preseleccionada)', async () => {
    const { useCase } = build(
      makeOrder({ shippingServiceVariantId: null }),
      makeTyped({
        shipment: { destination: { address: 'Av. 1', district: 'LIMA', province: 'LIMA' } },
      }),
    );

    const dto = await useCase.execute('uuid-det-1');

    expect(dto.olvaScope).toBe('lima_callao');
  });

  it('sin ficha y destino en provincia (HUARAL) → national', async () => {
    const { useCase } = build(
      makeOrder({ shippingServiceVariantId: null }),
      makeTyped({
        shipment: {
          destination: { address: 'Av. 1', district: 'CHANCAY', province: 'HUARAL' },
        },
      }),
    );

    const dto = await useCase.execute('uuid-det-1');

    expect(dto.olvaScope).toBe('national');
  });

  it('quote_zona provincia persistido manda sobre el destino (ficha ya cotizada)', async () => {
    const { useCase } = build(
      makeOrder({ shippingServiceVariantId: 453 }),
      makeTyped({
        shipment: {
          destination: { address: 'Av. 1', district: 'LIMA', province: 'LIMA' },
          quote: { bulto: 'caja_s', zona: 'provincia', tariffPen: 'S/ 25.00 – 35.00' },
        },
      }),
    );

    const dto = await useCase.execute('uuid-det-1');

    expect(dto.olvaScope).toBe('national');
  });

  it('courier persistido Shalom → national (la regla solo aplica a Olva)', async () => {
    const { useCase } = build(
      makeOrder({ shippingServiceVariantId: null }),
      makeTyped({
        shipment: {
          carrier: 'shalom',
          destination: { address: 'Av. 1', district: 'LIMA', province: 'LIMA' },
        },
      }),
    );

    const dto = await useCase.execute('uuid-det-1');

    expect(dto.olvaScope).toBe('national');
  });

  it('bulto de la ficha inválido → usa el por defecto caja_xs (siempre válido en la regla)', async () => {
    const { useCase } = build(
      makeOrder({ shippingServiceVariantId: 453 }),
      makeTyped({
        shipment: { quote: { bulto: 'Caja XS (etiqueta)', zona: 'lima', tariffPen: 'S/ 13.00' } },
      }),
    );

    const dto = await useCase.execute('uuid-det-1');

    expect(dto.olvaScope).toBe('lima_callao');
  });

  it('los campos existentes del DTO siguen intactos (aditivo, sin cambios de forma)', async () => {
    const { useCase } = build(makeOrder(), makeTyped());

    const dto = await useCase.execute('uuid-det-1');

    expect(dto.orderNumber).toBe('#1900');
    expect(dto.shippingFlowState).toBeNull();
    expect(dto.lines).toEqual([]);
    expect(dto.shippingPaymentMode).toBe('DESTINATION');
    expect(dto.paidShippingAmountPen).toBe(0);
    expect(dto.isFreeShipping).toBe(false);
    expect(dto.hasShippingPaymentInfo).toBe(false);
    expect(dto.reviewKind).toBeNull();
  });
});

/**
 * Auditoría L17 hallazgo #2 — `nextAction {code, enabled, reason}` y las
 * banderas de superficie viajan en el DTO de detalle, derivadas por el
 * dominio `shipping/domain/next-action` con los hechos del pedido (los
 * `reason` son verbatim de los `ctaReason` de page.tsx:3071-3196).
 */
describe('GetSalesOrderDetailUseCase — nextAction server-owned (L17 #2)', () => {
  const makeOrder = (over: Record<string, any> = {}) => ({
    id: 'uuid-det-2',
    shopifyOrderId: '9002',
    orderNumber: '#1901',
    salesId: 'SHOPIFY-9002',
    source: 'SHOPIFY',
    channel: 'WEB',
    state: 'VALIDATED',
    errorCode: null,
    documentTypeId: 50,
    shippingServiceVariantId: 453 as number | null,
    bsaleDocumentId: null as number | null,
    customerDniRuc: '61137172',
    customerName: 'Cliente FUSE',
    grossTotalPen: '173.44',
    paidAt: '2026-01-01T10:00:00.000Z',
    lines: [],
    ...over,
  });

  const makeTyped = (shipment: Record<string, any> = {}) => ({
    isFraudHeld: false,
    fraudHoldMeta: null,
    customerPhone: null,
    salesChannel: null,
    shipment: {
      flowState: null,
      carrier: null,
      guideNumber: null,
      courierVerificationCode: null,
      pickupPin: null,
      dispatchSerial: null,
      dispatchRetry: null,
      preparedBy: null,
      preparedAt: null,
      deliveryMode: null,
      destination: null,
      quote: null,
      ...shipment,
    },
  });

  const build = (row: any, typed: any = null) => {
    const data: any = {
      orderJournal: { findFirst: jest.fn().mockResolvedValue(row) },
      order: { findUnique: jest.fn().mockResolvedValue(typed) },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    const lookup: any = { findByIdOrShopifyId: jest.fn().mockResolvedValue(row) };
    return new GetSalesOrderDetailUseCase(data, lookup);
  };

  it('fase 1 sin flujo → confirm_quote habilitada + banderas de superficie', async () => {
    const dto = await build(makeOrder(), makeTyped()).execute('uuid-det-2');

    expect(dto.nextAction).toEqual({
      code: 'confirm_quote',
      enabled: true,
      reason: 'Confirma la tarifa acordada con el cliente; queda registrada con tu nombre y hora.',
    });
    expect(dto.canRegisterGuide).toBe(false);
    expect(dto.canSwapOrReissue).toBe(true);
    expect(dto.showEnvioControls).toBe(true);
  });

  it('QUOTE_CONFIRMED sin guía Shalom SIN sesión → emit_guide deshabilitada con el motivo', async () => {
    const dto = await build(
      makeOrder(),
      makeTyped({ flowState: 'QUOTE_CONFIRMED', carrier: 'shalom' }),
    ).execute('uuid-det-2');

    expect(dto.nextAction.code).toBe('emit_guide');
    expect(dto.nextAction.enabled).toBe(false);
    expect(dto.nextAction.reason).toContain('pro.shalom.pe');
    expect(dto.canRegisterGuide).toBe(true);
    expect(dto.showEnvioControls).toBe(false);
  });

  it('QUOTE_CONFIRMED con guía → prepare; PREPARED sin guía → dispatch deshabilitada', async () => {
    const conGuia = await build(
      makeOrder(),
      makeTyped({ flowState: 'QUOTE_CONFIRMED', carrier: 'olva', guideNumber: '3275316' }),
    ).execute('uuid-det-2');
    expect(conGuia.nextAction).toEqual({
      code: 'prepare',
      enabled: true,
      reason: 'Registra el responsable del alistado: obligatorio antes de avanzar.',
    });

    const sinGuia = await build(
      makeOrder(),
      makeTyped({ flowState: 'PREPARED', carrier: 'olva' }),
    ).execute('uuid-det-2');
    expect(sinGuia.nextAction.code).toBe('dispatch');
    expect(sinGuia.nextAction.enabled).toBe(false);
  });

  it('Olva Tienda/Agente sin oficina → confirm_quote deshabilitada (olvaOfficeMissing)', async () => {
    const dto = await build(
      makeOrder(),
      makeTyped({ carrier: 'olva', deliveryMode: 'courier_branch' }),
    ).execute('uuid-det-2');

    expect(dto.nextAction).toEqual({
      code: 'confirm_quote',
      enabled: false,
      reason: 'Selecciona una tienda o agente Olva antes de confirmar la cotización.',
    });
  });

  it('retención por contracargo → held deshabilitada', async () => {
    const typed = makeTyped();
    (typed as any).isFraudHeld = true;
    const dto = await build(makeOrder(), typed).execute('uuid-det-2');

    expect(dto.nextAction.code).toBe('held');
    expect(dto.nextAction.enabled).toBe(false);
  });

  it('anulada en BSale → annulled y sin banderas de acción', async () => {
    const dto = await build(
      makeOrder({ state: 'FAILED', errorCode: 'BSALE_VOIDED', bsaleDocumentId: 65930 }),
      makeTyped(),
    ).execute('uuid-det-2');

    expect(dto.nextAction.code).toBe('annulled');
    expect(dto.nextAction.enabled).toBe(false);
    expect(dto.canRegisterGuide).toBe(false);
    expect(dto.canSwapOrReissue).toBe(true);
    expect(dto.showEnvioControls).toBe(false);
  });
});

/**
 * Auditoría L17 hallazgo #5 — `reviewKind` y `lines[].shortage` se derivan en
 * el SERVIDOR con la misma lógica con que page.tsx:3911-3931 decide qué
 * tarjeta de remedación ve el operador (`CUSTOMER_REVIEW_CODES` de 5 códigos,
 * `showCustomerCompletionCard`, `shortageLines` solo en emisión pendiente).
 */
describe('GetSalesOrderDetailUseCase — reviewKind y shortage (L17 #5)', () => {
  const makeOrder = (over: Record<string, any> = {}) => ({
    id: 'uuid-det-3',
    shopifyOrderId: '9003',
    orderNumber: '#1902',
    salesId: 'SHOPIFY-9003',
    source: 'SHOPIFY',
    channel: 'WEB',
    state: 'REVIEW_REQUIRED',
    errorCode: null as string | null,
    documentTypeId: 50,
    shippingServiceVariantId: 453 as number | null,
    bsaleDocumentId: null as number | null,
    customerDniRuc: '61137172',
    customerName: 'Cliente FUSE',
    grossTotalPen: '173.44',
    paidAt: '2026-01-01T10:00:00.000Z',
    lines: [] as any[],
    ...over,
  });

  const makeData = (row: any, mappings: any[] = []) => ({
    orderJournal: { findFirst: jest.fn().mockResolvedValue(row) },
    order: { findUnique: jest.fn().mockResolvedValue(null) },
    variantMapping: { findMany: jest.fn().mockResolvedValue(mappings) },
    $queryRaw: jest.fn().mockResolvedValue([]),
  });

  const build = (row: any, mappings: any[] = []) => {
    const lookup: any = { findByIdOrShopifyId: jest.fn().mockResolvedValue(row) };
    return new GetSalesOrderDetailUseCase(makeData(row, mappings) as any, lookup);
  };

  it('reviewKind solo aplica en REVIEW_REQUIRED; el resto → null', async () => {
    const dto = await build(makeOrder({ state: 'VALIDATED' })).execute('uuid-det-3');
    expect(dto.reviewKind).toBeNull();
  });

  it('código de cliente (CLIENT_DNI_INVALID, uno de los 5) → customer_data', async () => {
    const dto = await build(makeOrder({ errorCode: 'CLIENT_DNI_INVALID' })).execute('uuid-det-3');
    expect(dto.reviewKind).toBe('customer_data');
  });

  it('REVIEW_REQUIRED sin código y sin nombre de cliente → customer_data (tarjeta de completar cliente)', async () => {
    const dto = await build(makeOrder({ customerName: '  ' })).execute('uuid-det-3');
    expect(dto.reviewKind).toBe('customer_data');
  });

  it('INSUFFICIENT_BSALE_STOCK con cliente completo → stock', async () => {
    const dto = await build(makeOrder({ errorCode: 'INSUFFICIENT_BSALE_STOCK' })).execute(
      'uuid-det-3',
    );
    expect(dto.reviewKind).toBe('stock');
  });

  it('INSUFFICIENT_BSALE_STOCK con comprobante ya emitido → stock (no tarjeta de cliente)', async () => {
    const dto = await build(
      makeOrder({ errorCode: 'INSUFFICIENT_BSALE_STOCK', bsaleDocumentId: 65930 }),
    ).execute('uuid-det-3');
    expect(dto.reviewKind).toBe('stock');
  });

  it('REVIEW_REQUIRED sin código con comprobante emitido → manual', async () => {
    const dto = await build(makeOrder({ bsaleDocumentId: 65930 })).execute('uuid-det-3');
    expect(dto.reviewKind).toBe('manual');
  });

  it('shortage: stock BSale menor que la cantidad en emisión pendiente → true por línea', async () => {
    const row = makeOrder({
      lines: [
        { id: 'l1', shopifyVariantId: 'v1', quantity: 2, isShippingService: false },
        { id: 'l2', shopifyVariantId: 'v2', quantity: 1, isShippingService: false },
        { id: 'l3', isShippingService: true, quantity: 1, shopifyUnitPricePen: '12.00' },
      ],
    });
    const mappings = [
      { shopifyVariantId: 'v1', snapshot: { bsaleOfficeAvailable: 1 } },
      { shopifyVariantId: 'v2', snapshot: { bsaleOfficeAvailable: 5 } },
    ];

    const dto = await build(row, mappings).execute('uuid-det-3');

    expect(dto.lines[0].shortage).toBe(true);
    expect(dto.lines[1].shortage).toBe(false);
    expect(dto.lines[2].shortage).toBe(false);
  });

  it('shortage: sin stock conocido (null), con comprobante o en COMPLETED → false', async () => {
    const line = { id: 'l1', shopifyVariantId: 'v1', quantity: 2, isShippingService: false };

    const sinStock = await build(makeOrder({ lines: [line] })).execute('uuid-det-3');
    expect(sinStock.lines[0].shortage).toBe(false);

    const emitido = await build(
      makeOrder({ lines: [line], bsaleDocumentId: 65930 }),
      [{ shopifyVariantId: 'v1', snapshot: { bsaleOfficeAvailable: 1 } }],
    ).execute('uuid-det-3');
    expect(emitido.lines[0].shortage).toBe(false);

    const completado = await build(
      makeOrder({ lines: [line], state: 'COMPLETED' }),
      [{ shopifyVariantId: 'v1', snapshot: { bsaleOfficeAvailable: 1 } }],
    ).execute('uuid-det-3');
    expect(completado.lines[0].shortage).toBe(false);
  });
});

/**
 * C2 (T58) — el lookup tipado (`order.findUnique`) y la consulta de
 * `variantMapping.findMany` son independientes entre sí: se disparan juntas
 * con Promise.all en vez de dos awaits encadenados (el detalle es una de las
 * rutas más calientes del front).
 */
describe('GetSalesOrderDetailUseCase — C2 (T58): consultas tipada y de mappings en paralelo', () => {
  const makeOrder = (over: Record<string, any> = {}) => ({
    id: 'uuid-det-c2',
    shopifyOrderId: '9010',
    orderNumber: '#1910',
    salesId: 'SHOPIFY-9010',
    source: 'SHOPIFY',
    channel: 'WEB',
    state: 'VALIDATED',
    errorCode: null as string | null,
    documentTypeId: 50,
    shippingServiceVariantId: 453 as number | null,
    bsaleDocumentId: null as number | null,
    customerDniRuc: '61137172',
    customerName: 'Cliente FUSE',
    grossTotalPen: '100.00',
    paidAt: '2026-01-01T10:00:00.000Z',
    lines: [
      { id: 'l1', shopifyVariantId: 'v1', quantity: 1, isShippingService: false },
    ] as any[],
    ...over,
  });

  it('dispara order.findUnique y variantMapping.findMany juntas (sin esperar a que la primera resuelva)', async () => {
    let releaseTyped!: (value: any) => void;
    let releaseMappings!: (value: any) => void;
    const data: any = {
      orderJournal: { findFirst: jest.fn() },
      order: {
        findUnique: jest.fn(
          () =>
            new Promise((resolve) => {
              releaseTyped = resolve;
            }),
        ),
      },
      variantMapping: {
        findMany: jest.fn(
          () =>
            new Promise((resolve) => {
              releaseMappings = resolve;
            }),
        ),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    const lookup: any = { findByIdOrShopifyId: jest.fn().mockResolvedValue(makeOrder()) };

    const pending = new GetSalesOrderDetailUseCase(data, lookup).execute('uuid-det-c2');
    // Deja resolver el lookup y el código síncrono hasta ambas queries.
    await new Promise((resolve) => setImmediate(resolve));

    expect(data.order.findUnique).toHaveBeenCalledTimes(1);
    // Con awaits secuenciales esta aserción falla: findMany no se dispara
    // hasta que findUnique resuelve.
    expect(data.variantMapping.findMany).toHaveBeenCalledTimes(1);

    releaseTyped({
      isFraudHeld: false,
      fraudHoldMeta: null,
      customerPhone: null,
      salesChannel: null,
      customerSocialHandle: null,
      shipment: null,
    });
    releaseMappings([
      {
        shopifyVariantId: 'v1',
        productName: 'Hoodie A',
        size: 'M',
        bsaleSku: 'SK-A',
        imageUrl: null,
        snapshot: { bsaleOfficeAvailable: 9 },
      },
    ]);

    const dto = await pending;
    // La forma del DTO no cambia por el paralelismo.
    expect(dto.lines[0].productName).toBe('Hoodie A');
    expect(dto.lines[0].bsaleStock).toBe(9);
  });

  it('conserva el manejo de errores: fallo tipado → DTO resuelve y mappings sigue; fallo de mappings → líneas sin enriquecer', async () => {
    // 1) La consulta tipada rechaza → flowRow {} (try/catch de siempre) y
    //    la consulta de mappings AÚN se ejecuta y enriquece.
    const typedFailData: any = {
      orderJournal: { findFirst: jest.fn() },
      order: { findUnique: jest.fn().mockRejectedValue(new Error('typed down')) },
      variantMapping: {
        findMany: jest.fn().mockResolvedValue([
          { shopifyVariantId: 'v1', productName: 'Hoodie A', snapshot: { bsaleOfficeAvailable: 9 } },
        ]),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    const lookup: any = { findByIdOrShopifyId: jest.fn().mockResolvedValue(makeOrder()) };

    const dtoConFalloTipado = await new GetSalesOrderDetailUseCase(
      typedFailData,
      lookup,
    ).execute('uuid-det-c2');
    expect(typedFailData.variantMapping.findMany).toHaveBeenCalledTimes(1);
    expect(dtoConFalloTipado.lines[0].productName).toBe('Hoodie A');
    expect(dtoConFalloTipado.shippingFlowState).toBeNull();

    // 2) La consulta de mappings rechaza → DTO resuelve con las líneas
    //    origiales (sin enriquecer), igual que el catch de siempre.
    const mappingFailData: any = {
      orderJournal: { findFirst: jest.fn() },
      order: { findUnique: jest.fn().mockResolvedValue(null) },
      variantMapping: { findMany: jest.fn().mockRejectedValue(new Error('mapping down')) },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };

    const dtoConFalloMappings = await new GetSalesOrderDetailUseCase(
      mappingFailData,
      lookup,
    ).execute('uuid-det-c2');
    expect(dtoConFalloMappings.lines).toHaveLength(1);
    expect(dtoConFalloMappings.lines[0].productName).toBeNull();
    expect(dtoConFalloMappings.lines[0].shortage).toBe(false);
  });
});
