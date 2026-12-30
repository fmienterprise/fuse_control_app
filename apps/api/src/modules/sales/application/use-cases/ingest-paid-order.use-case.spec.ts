import { ShopifyOrderPayload } from './ingest-paid-order.use-case';
import { createIngestHarness, IngestHarness, samplePaidOrder } from './ingest-paid-order.harness';

describe('IngestPaidOrderUseCase (TDD Suite — Ingesta Idempotente / HU-003)', () => {
  let useCase: IngestHarness['useCase'];
  let mockRepo: IngestHarness['mockRepo'];

  beforeEach(() => {
    ({ useCase, mockRepo } = createIngestHarness());
  });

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

    it('R2.16 — carrera concurrente (webhook + poll-now): P2002 en create se re-lee y responde isDuplicate', async () => {
      // El findByShopifyOrderId inicial ve la fila ausente, otro escritor gana
      // la carrera y el INSERT único (shopifyOrderId) revienta con P2002.
      mockRepo.findByShopifyOrderId
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'journal-concurrent-1',
          salesId: 'SHOPIFY-6190482190',
          state: 'RECEIVED',
        } as any);
      mockRepo.createOrderWithLines.mockRejectedValueOnce(
        Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
      );

      const result = await useCase.execute(samplePaidOrder);

      expect(result).toEqual({
        success: true,
        isDuplicate: true,
        salesId: 'SHOPIFY-6190482190',
        orderJournalId: 'journal-concurrent-1',
      });
      expect(mockRepo.findByShopifyOrderId).toHaveBeenCalledTimes(2);
      expect(mockRepo.findByShopifyOrderId).toHaveBeenLastCalledWith('6190482190');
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
