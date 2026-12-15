import {
  IngestPaidOrderUseCase,
  ShopifyOrderPayload,
} from './ingest-paid-order.use-case';
import { IOrderJournalRepository } from '../../domain/order-journal.repository';

describe('IngestPaidOrderUseCase (TDD Suite — Ingesta Idempotente / HU-003)', () => {
  let useCase: IngestPaidOrderUseCase;
  let mockRepo: jest.Mocked<IOrderJournalRepository>;
  let mockObservations: { createFromShopify: jest.Mock };

  beforeEach(() => {
    mockRepo = {
      findByShopifyOrderId: jest.fn(),
      findByBsaleDocumentId: jest.fn(),
      createOrderWithLines: jest.fn(),
      reclassifyDeliveryModality: jest.fn(),
    };
    mockObservations = {
      createFromShopify: jest.fn().mockResolvedValue({ created: true, observationId: 'obs-1' }),
    };
    useCase = new IngestPaidOrderUseCase(mockRepo, mockObservations as any);
  });

  const samplePaidOrder: ShopifyOrderPayload = {
    shopifyOrderId: '6190482190',
    orderNumber: '#1842',
    financialStatus: 'paid',
    cancelledAt: null,
    totalPricePen: '171.00',
    customerDniRuc: '72849102',
    customerName: 'María Fernanda Ríos',
    shippingTitle: 'ENVIO LIMA',
    shippingPricePen: '12.00',
    lineItems: [
      {
        shopifyVariantId: '49085196468324',
        bsaleVariantId: 1534,
        quantity: 1,
        unitPricePen: '159.00',
        discountPen: '0.00',
      },
    ],
  };

  it('debe conservar la fecha de compra de Shopify (shopifyCreatedAt) en lugar de la hora de ingestión', async () => {
    mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
    mockRepo.createOrderWithLines.mockResolvedValueOnce({
      id: 'journal-uuid-fecha',
      salesId: 'SHOPIFY-6190482190',
      state: 'RECEIVED',
    });

    // Samir: "george alrbert compró en web el 17 pero aca sale el 19"
    // La fecha de compra real de Shopify DEBE viajar hasta el journal.
    await useCase.execute({
      ...samplePaidOrder,
      shopifyCreatedAt: '2026-11-17T10:24:00.000Z',
    });

    expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
      expect.objectContaining({
        shopifyCreatedAt: '2026-11-17T10:24:00.000Z',
      }),
    );
  });

  it('T23: conserva contacto, dirección, provincia y cotización hasta el repositorio', async () => {
    mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
    mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-t23' });

    await useCase.execute({
      ...samplePaidOrder,
      customerPhone: '+51 987 654 321',
      customerAddress: 'Av. Los Rosales 123',
      customerDistrict: 'Los Olivos',
      customerProvince: 'Lima',
      quoteBulto: 'M',
      quoteZona: 'Lima Norte',
      quoteTariffPen: '12.00',
    });

    expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
      expect.objectContaining({
        customerPhone: '+51 987 654 321',
        customerAddress: 'Av. Los Rosales 123',
        customerDistrict: 'Los Olivos',
        customerProvince: 'Lima',
        quoteBulto: 'M',
        quoteZona: 'Lima Norte',
        quoteTariffPen: '12.00',
      }),
    );
  });

  it('debe conservar la URL de imagen de cada línea (imageUrl) hasta createOrderWithLines', async () => {
    mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
    mockRepo.createOrderWithLines.mockResolvedValueOnce({
      id: 'journal-uuid-imagen',
      salesId: 'SHOPIFY-6190482190',
      state: 'RECEIVED',
    });

    // Imagen real del producto en Shopify: debe viajar hasta el journal.
    // La línea SIN imagen debe viajar como null explícito (nunca undefined).
    await useCase.execute({
      ...samplePaidOrder,
      lineItems: [
        {
          shopifyVariantId: '49085196468324',
          bsaleVariantId: 1534,
          quantity: 1,
          unitPricePen: '159.00',
          discountPen: '0.00',
          imageUrl: 'https://cdn.shopify.com/s/files/1/0000/0001/products/camiseta.png',
        },
        {
          shopifyVariantId: '49085196468325',
          bsaleVariantId: 1535,
          quantity: 2,
          unitPricePen: '99.00',
          discountPen: '0.00',
        },
      ],
    });

    expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
      expect.objectContaining({
        lines: [
          expect.objectContaining({
            shopifyVariantId: '49085196468324',
            imageUrl: 'https://cdn.shopify.com/s/files/1/0000/0001/products/camiseta.png',
          }),
          expect.objectContaining({
            shopifyVariantId: '49085196468325',
            imageUrl: null,
          }),
          // Línea sintética de flete (orden envío): no es línea de producto.
          expect.objectContaining({
            shopifyVariantId: 'shipping-453',
            isShippingService: true,
          }),
        ],
      }),
    );
  });

  it('debe registrar exitosamente una orden pagada con documento Tipo 50 y servicio de envío 453 (Lima)', async () => {
    mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null); // No existe
    mockRepo.createOrderWithLines.mockResolvedValueOnce({
      id: 'journal-uuid-1',
      salesId: 'SHOPIFY-6190482190',
      state: 'RECEIVED',
    });

    const result = await useCase.execute(samplePaidOrder);

    expect(result.success).toBe(true);
    expect(result.salesId).toBe('SHOPIFY-6190482190');
    expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
      expect.objectContaining({
        shopifyOrderId: '6190482190',
        salesId: 'SHOPIFY-6190482190',
        documentTypeId: 50, // Envío
        shippingServiceVariantId: 453, // Variante de servicio ENVIO LIMA
      }),
    );
  });

  it('debe clasificar como documento Tipo 49 (Recojo Lima Norte) cuando el flete es RECOJO TIENDA LIMA NORTE', async () => {
    const pickupOrder: ShopifyOrderPayload = {
      ...samplePaidOrder,
      shopifyOrderId: '6190471104',
      orderNumber: '#1840',
      shippingTitle: 'Recojo Tienda Lima Norte',
      shippingPricePen: '0.00',
    };

    mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
    mockRepo.createOrderWithLines.mockResolvedValueOnce({
      id: 'journal-uuid-2',
      salesId: 'SHOPIFY-6190471104',
      state: 'RECEIVED',
    });

    const result = await useCase.execute(pickupOrder);

    expect(result.success).toBe(true);
    expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
      expect.objectContaining({
        documentTypeId: 49, // Recojo Lima Norte
        shippingServiceVariantId: null, // Sin ítem de envío en BSale
      }),
    );
  });

  it('debe responder idempotente de inmediato si la orden ya existe en el journal sin duplicar', async () => {
    mockRepo.findByShopifyOrderId.mockResolvedValueOnce({
      id: 'journal-uuid-existing',
      salesId: 'SHOPIFY-6190482190',
      state: 'COMPLETED',
    } as any);

    const result = await useCase.execute(samplePaidOrder);

    expect(result.success).toBe(true);
    expect(result.isDuplicate).toBe(true);
    expect(mockRepo.createOrderWithLines).not.toHaveBeenCalled(); // CERO RE-INSERCIONES
  });

  it('debe ignorar pedidos cuyo estado financiero no sea estrictamente paid (ej: pending o voided)', async () => {
    const pendingOrder: ShopifyOrderPayload = {
      ...samplePaidOrder,
      financialStatus: 'pending',
    };

    const result = await useCase.execute(pendingOrder);

    expect(result.success).toBe(false);
    expect(result.reason).toBe('ORDER_NOT_PAID');
    expect(mockRepo.findByShopifyOrderId).not.toHaveBeenCalled();
  });

  it('debe ignorar pedidos archivados en Shopify (closedAt) aunque estén pagados', async () => {
    // Caso real #1763: PAID y no cancelada, pero archivada (closedAt) en Shopify.
    // El poller la reingresaba cada tanto tras borrarla de FUSE.
    mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
    mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-archived' });

    const result = await useCase.execute({
      ...samplePaidOrder,
      closedAt: '2026-12-11T04:15:46Z',
    });

    expect(result.success).toBe(false);
    expect(result.reason).toBe('ORDER_ARCHIVED');
    expect(mockRepo.createOrderWithLines).not.toHaveBeenCalled();
  });

  describe('Card de retiro de Shopify (sucursal, gratis) — clasifica recojo', () => {
    it('el título nuevo «Retiro en tienda» clasifica Tipo 49 sin variante de envío', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-retiro' });

      const result = await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'Retiro en tienda',
        shippingPricePen: '0.00',
      });

      expect(result.success).toBe(true);
      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({ documentTypeId: 49, shippingServiceVariantId: null }),
      );
    });

    it('deliveryMethodType PICK_UP manda aunque el título sea la dirección de la sucursal', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-pickup' });

      const result = await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'Calle Manuel Ascencio Segura 307, Lima, PE-LMA',
        shippingPricePen: '0.00',
        deliveryMethodType: 'PICK_UP',
      });

      expect(result.success).toBe(true);
      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({ documentTypeId: 49, shippingServiceVariantId: null }),
      );
    });

    it('el código de la línea también delata el retiro (RETIRO_EN_TIENDA)', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-code' });

      await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'Gratis',
        shippingCode: 'RETIRO_EN_TIENDA',
        shippingPricePen: '0.00',
      });

      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({ documentTypeId: 49, shippingServiceVariantId: null }),
      );
    });

    it('SHIPPING explícito con LIMA Y CALLAO sigue siendo envío 50/453 (sin tocar lo que ya funciona)', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-envio' });

      await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'LIMA Y CALLAO',
        deliveryMethodType: 'SHIPPING',
      });

      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({ documentTypeId: 50, shippingServiceVariantId: 453 }),
      );
    });

    it('corrige a recojo una fila ya creada como envío pero aún sin emitir', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce({
        id: 'journal-mal',
        salesId: 'SHOPIFY-6190482190',
        state: 'RECEIVED',
        documentTypeId: 50,
        shippingServiceVariantId: 453,
        bsaleDocumentId: null,
        bsaleSerialNumber: null,
      } as any);

      const result = await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'Calle Manuel Ascencio Segura 307, Lima, PE-LMA',
        deliveryMethodType: 'PICK_UP',
      });

      expect(result.isDuplicate).toBe(true);
      expect(mockRepo.createOrderWithLines).not.toHaveBeenCalled();
      expect(mockRepo.reclassifyDeliveryModality).toHaveBeenCalledWith('journal-mal', {
        documentTypeId: 49,
        shippingServiceVariantId: null,
      });
    });

    it('NUNCA corrige una fila que ya tiene documento BSale emitido', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce({
        id: 'journal-emitida',
        salesId: 'SHOPIFY-6190482190',
        state: 'COMPLETED',
        documentTypeId: 50,
        shippingServiceVariantId: 453,
        bsaleDocumentId: 18375,
        bsaleSerialNumber: 'TK08-1079',
      } as any);

      const result = await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'Calle Manuel Ascencio Segura 307, Lima, PE-LMA',
        deliveryMethodType: 'PICK_UP',
      });

      expect(result.isDuplicate).toBe(true);
      expect(mockRepo.reclassifyDeliveryModality).not.toHaveBeenCalled();
    });
  });

  describe('S6 — nota de Shopify como observación', () => {
    it('persiste una nota no vacía con el id del journal creado', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-1' });

      await useCase.execute({ ...samplePaidOrder, shopifyNote: 'Entregar por la tarde' });

      expect(mockObservations.createFromShopify).toHaveBeenCalledWith('journal-1', 'Entregar por la tarde');
    });

    it('no persiste nada cuando la nota está vacía o ausente', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValue(null);
      mockRepo.createOrderWithLines.mockResolvedValue({ id: 'journal-1' });

      await useCase.execute({ ...samplePaidOrder, shopifyNote: '   ' });
      await useCase.execute({ ...samplePaidOrder, shopifyNote: null });
      await useCase.execute({ ...samplePaidOrder });

      expect(mockObservations.createFromShopify).not.toHaveBeenCalled();
    });

    it('en la ruta de duplicado reintenta la nota (idempotente en el servicio)', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce({ id: 'journal-9' });

      const result = await useCase.execute({ ...samplePaidOrder, shopifyNote: 'Nota X' });

      expect(result.isDuplicate).toBe(true);
      expect(mockRepo.createOrderWithLines).not.toHaveBeenCalled();
      expect(mockObservations.createFromShopify).toHaveBeenCalledWith('journal-9', 'Nota X');
    });

    it('un fallo al guardar la nota no rompe la ingesta de la orden', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-1' });
      mockObservations.createFromShopify.mockRejectedValueOnce(new Error('db down'));

      const result = await useCase.execute({ ...samplePaidOrder, shopifyNote: 'Nota' });

      expect(result.success).toBe(true);
      expect(result.orderJournalId).toBe('journal-1');
    });
  });

  describe('P2/P3 — elección de entrega del cliente (atributos > Address2 > clasificación actual)', () => {
    const branchAttrs = [
      { name: 'delivery_mode', value: 'courier_branch' },
      { name: 'courier', value: 'shalom' },
      { name: 'branch_id', value: '175' },
    ];

    it('(a) courier_branch/shalom persiste la elección y precarga courier+agencia', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-p2a' });

      await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'LIMA Y CALLAO',
        noteAttributes: branchAttrs,
      });

      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({
          documentTypeId: 50,
          shippingServiceVariantId: 453,
          deliveryMode: 'courier_branch',
          deliveryCourier: 'shalom',
          deliveryBranchId: '175',
          deliveryChoiceSource: 'NOTE_ATTRIBUTES',
          deliveryBranchFound: true,
          deliveryChoiceConflict: false,
          customerCarrierHint: 'SHALOM',
        }),
      );
    });

    it('(b) store_pickup por atributos clasifica recojo 49 aunque el título diga envío a provincia', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-p2b' });

      await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'ENVIO PROVINCIA',
        noteAttributes: [{ name: 'delivery_mode', value: 'store_pickup' }],
      });

      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({
          documentTypeId: 49,
          shippingServiceVariantId: null,
          deliveryMode: 'store_pickup',
          deliveryCourier: null,
        }),
      );
    });

    it('(c) sin atributos ni Address2 válido la clasificación actual queda intacta (regresión cero)', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-p2c' });

      await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'ENVIO LIMA',
        customerAddress2: 'Casa con reja negra, frente al parque',
      });

      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({
          documentTypeId: 50,
          shippingServiceVariantId: 453,
          deliveryMode: null,
          deliveryCourier: null,
          deliveryBranchId: null,
          customerCarrierHint: null,
        }),
      );
    });

    it('PAGAR EN AGENCIA en provincia clasifica envío 50 con variante PROVINCIA 454', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-pagar-prov' });

      await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'PAGAR EN AGENCIA',
        shippingPricePen: '0.00',
        customerProvince: 'Arequipa',
      });

      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({
          documentTypeId: 50,
          shippingServiceVariantId: 454,
          deliveryMode: null,
        }),
      );
    });

    it('PAGAR EN AGENCIA en Lima clasifica envío 50 con variante LIMA_Y_CALLAO 453', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-pagar-lima' });

      await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'PAGAR EN AGENCIA',
        shippingPricePen: '0.00',
        customerProvince: 'Lima',
      });

      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({
          documentTypeId: 50,
          shippingServiceVariantId: 453,
        }),
      );
    });

    it('PAGAR EN AGENCIA sin región registrada conserva la variante 453 actual', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-pagar-sin-region' });

      await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'PAGAR EN AGENCIA',
        shippingPricePen: '0.00',
      });

      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({
          documentTypeId: 50,
          shippingServiceVariantId: 453,
        }),
      );
    });

    it('Pin de domicilio: el sufijo | lat,lng de Address2 se persiste como coordenadas', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-pin' });

      await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'LIMA Y CALLAO',
        noteAttributes: [
          { name: 'delivery_mode', value: 'home_delivery' },
          { name: 'courier', value: 'olva' },
        ],
        customerAddress2:
          'OLVA - DOMICILIO | -12.059938219964755,-77.0519256591797 | @fuseprueba1',
      });

      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({
          documentTypeId: 50,
          deliveryMode: 'home_delivery',
          deliveryCourier: 'olva',
          deliveryLatitude: -12.059938219964755,
          deliveryLongitude: -77.0519256591797,
          customerInstagram: '@fuseprueba1',
          deliveryChoiceConflict: false,
        }),
      );
    });

    it('Claves limpias del tema: customer_instagram, delivery_zip y delivery_region se persisten', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-claves' });

      await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'LIMA Y CALLAO',
        noteAttributes: [
          { name: 'delivery_mode', value: 'home_delivery' },
          { name: 'courier', value: 'olva' },
          { name: 'delivery_address2_exact', value: 'OLVA - DOMICILIO' },
          { name: 'delivery_district', value: 'Surquillo' },
          { name: 'customer_instagram', value: '@mery.ig' },
          { name: 'delivery_zip', value: '000000' },
          { name: 'delivery_region', value: 'PE-LMA' },
        ],
        customerAddress2: 'OLVA - DOMICILIO',
      });

      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({
          deliveryMode: 'home_delivery',
          customerInstagram: '@mery.ig',
          deliveryZip: '000000',
          deliveryRegion: 'PE-LMA',
        }),
      );
    });

    it('Claves limpias vacías: se persisten como null, sin error', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-claves-vacias' });

      await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'LIMA Y CALLAO',
        noteAttributes: [
          { name: 'delivery_mode', value: 'home_delivery' },
          { name: 'courier', value: 'olva' },
          { name: 'customer_instagram', value: '' },
          { name: 'delivery_zip', value: '' },
          { name: 'delivery_region', value: '' },
        ],
        customerAddress2: 'OLVA - DOMICILIO',
      });

      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({
          deliveryMode: 'home_delivery',
          customerInstagram: null,
          deliveryZip: null,
          deliveryRegion: null,
        }),
      );
    });

    it('Domicilio sin pin: coordenadas null en la persistencia', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-sinpin' });

      await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'LIMA Y CALLAO',
        noteAttributes: [
          { name: 'delivery_mode', value: 'home_delivery' },
          { name: 'courier', value: 'olva' },
        ],
        customerAddress2: 'OLVA - DOMICILIO',
      });

      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({
          deliveryMode: 'home_delivery',
          deliveryCourier: 'olva',
          deliveryLatitude: null,
          deliveryLongitude: null,
        }),
      );
    });

    it('envío pagado: la ingesta agrega la línea sintética de flete con el precio de Shopify', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-flete' });

      await useCase.execute({ ...samplePaidOrder });

      const lines = (mockRepo.createOrderWithLines.mock.calls[0][0] as any).lines;
      expect(lines).toHaveLength(2);
      expect(lines).toContainEqual(
        expect.objectContaining({
          isShippingService: true,
          bsaleVariantId: 453,
          quantity: 1,
          unitPricePen: '12.00',
        }),
      );
      expect(lines[0]).toMatchObject({ shopifyVariantId: '49085196468324' });
      expect(lines[0].isShippingService).not.toBe(true);
    });

    it('envío gratis: línea de flete presente en S/ 0.00 (la UI no debe decir "no pagado")', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-flete-gratis' });

      await useCase.execute({
        ...samplePaidOrder,
        totalPricePen: '159.00',
        shippingPricePen: '0.00',
      });

      const lines = (mockRepo.createOrderWithLines.mock.calls[0][0] as any).lines;
      expect(lines).toContainEqual(
        expect.objectContaining({
          isShippingService: true,
          bsaleVariantId: 453,
          unitPricePen: '0.00',
        }),
      );
    });

    it('provincia: la línea de flete usa variante 454 y el precio de provincia', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-flete-prov' });

      await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'ENVIO PROVINCIA',
        shippingPricePen: '17.00',
        totalPricePen: '176.00',
      });

      const lines = (mockRepo.createOrderWithLines.mock.calls[0][0] as any).lines;
      expect(lines).toContainEqual(
        expect.objectContaining({
          isShippingService: true,
          bsaleVariantId: 454,
          unitPricePen: '17.00',
        }),
      );
    });

    it('recojo 49: sin línea de flete aunque el payload traiga precio de envío', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-recojo-sin-flete' });

      await useCase.execute({
        ...samplePaidOrder,
        noteAttributes: [{ name: 'delivery_mode', value: 'store_pickup' }],
      });

      const lines = (mockRepo.createOrderWithLines.mock.calls[0][0] as any).lines;
      expect(lines.some((l: any) => l.isShippingService === true)).toBe(false);
    });

    it('P3: Address2 estricto manda cuando no hay atributos P2', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-p3' });

      await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'ENVIO PROVINCIA',
        customerAddress2: 'OLVA - AGENCIA 86 - ACOBAMBA (HCV)',
      });

      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({
          documentTypeId: 50,
          shippingServiceVariantId: 454,
          deliveryMode: 'courier_branch',
          deliveryCourier: 'olva',
          deliveryBranchId: '86',
          deliveryChoiceSource: 'ADDRESS2',
          customerCarrierHint: 'OLVA',
        }),
      );
    });

    it('P2.4: Address2 que contradice los atributos marca conflicto sin sobreescribir', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-conf' });

      await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'LIMA Y CALLAO',
        noteAttributes: [
          { name: 'delivery_mode', value: 'home_delivery' },
          { name: 'courier', value: 'olva' },
        ],
        customerAddress2: 'SHALOM - DOMICILIO',
      });

      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({
          deliveryCourier: 'olva',
          deliveryChoiceSource: 'NOTE_ATTRIBUTES',
          deliveryChoiceConflict: true,
          deliveryAddress2Raw: 'SHALOM - DOMICILIO',
        }),
      );
    });

    it('P4.3: branch_id inexistente conserva la elección con branchFound=false', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({ id: 'journal-404' });

      await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'PROVINCIA',
        noteAttributes: [
          { name: 'delivery_mode', value: 'courier_branch' },
          { name: 'courier', value: 'shalom' },
          { name: 'branch_id', value: '999999' },
          { name: 'branch_name', value: 'AGENCIA FANTASMA' },
        ],
      });

      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({
          documentTypeId: 50,
          shippingServiceVariantId: 454,
          deliveryBranchId: '999999',
          deliveryBranchName: 'AGENCIA FANTASMA',
          deliveryBranchFound: false,
        }),
      );
    });

    it('corrección en duplicado: atributos store_pickup corrigen fila envío sin emitir a 49', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce({
        id: 'journal-mal2',
        salesId: 'SHOPIFY-6190482190',
        state: 'RECEIVED',
        documentTypeId: 50,
        shippingServiceVariantId: 453,
        bsaleDocumentId: null,
        bsaleSerialNumber: null,
      } as any);

      const result = await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'LIMA Y CALLAO',
        noteAttributes: [{ name: 'delivery_mode', value: 'store_pickup' }],
      });

      expect(result.isDuplicate).toBe(true);
      expect(mockRepo.reclassifyDeliveryModality).toHaveBeenCalledWith('journal-mal2', {
        documentTypeId: 49,
        shippingServiceVariantId: null,
      });
    });

    it('corrección simétrica: atributos de envío corrigen fila recojo sin emitir a 50 con su variante', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce({
        id: 'journal-mal3',
        salesId: 'SHOPIFY-6190482190',
        state: 'RECEIVED',
        documentTypeId: 49,
        shippingServiceVariantId: null,
        bsaleDocumentId: null,
        bsaleSerialNumber: null,
      } as any);

      const result = await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'ENVIO PROVINCIA',
        noteAttributes: [
          { name: 'delivery_mode', value: 'home_delivery' },
          { name: 'courier', value: 'olva' },
        ],
      });

      expect(result.isDuplicate).toBe(true);
      expect(mockRepo.reclassifyDeliveryModality).toHaveBeenCalledWith('journal-mal3', {
        documentTypeId: 50,
        shippingServiceVariantId: 454,
      });
    });

    it('nunca corrige modalidad tras emitir aunque los atributos contradigan', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce({
        id: 'journal-emitida2',
        salesId: 'SHOPIFY-6190482190',
        state: 'COMPLETED',
        documentTypeId: 49,
        shippingServiceVariantId: null,
        bsaleDocumentId: 18380,
        bsaleSerialNumber: 'TK09-1095',
      } as any);

      await useCase.execute({
        ...samplePaidOrder,
        shippingTitle: 'ENVIO PROVINCIA',
        noteAttributes: [
          { name: 'delivery_mode', value: 'home_delivery' },
          { name: 'courier', value: 'olva' },
        ],
      });

      expect(mockRepo.reclassifyDeliveryModality).not.toHaveBeenCalled();
    });
  });

  describe('T9a — coexistencia e idempotencia multi-canal', () => {
    it('deduplica exclusivamente por shopifyOrderId sin consultar findByBsaleDocumentId', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce({
        id: 'journal-shopify-dup',
        salesId: 'SHOPIFY-6190482190',
        state: 'RECEIVED',
      });

      const result = await useCase.execute(samplePaidOrder);

      expect(result.isDuplicate).toBe(true);
      expect(mockRepo.findByShopifyOrderId).toHaveBeenCalledWith('6190482190');
      expect(mockRepo.findByBsaleDocumentId).not.toHaveBeenCalled();
      expect(mockRepo.createOrderWithLines).not.toHaveBeenCalled();
    });

    it('propaga error de unicidad si una carrera concurrente intenta duplicar shopifyOrderId', async () => {
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(null);
      mockRepo.createOrderWithLines.mockRejectedValueOnce(
        Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
      );

      await expect(useCase.execute(samplePaidOrder)).rejects.toMatchObject({ code: 'P2002' });
    });
  });
});
