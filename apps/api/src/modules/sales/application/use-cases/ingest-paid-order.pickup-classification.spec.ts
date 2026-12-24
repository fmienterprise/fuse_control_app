import { createIngestHarness, IngestHarness, samplePaidOrder } from './ingest-paid-order.harness';

describe('IngestPaidOrderUseCase (TDD Suite — Ingesta Idempotente / HU-003)', () => {
  let useCase: IngestHarness['useCase'];
  let mockRepo: IngestHarness['mockRepo'];

  beforeEach(() => {
    ({ useCase, mockRepo } = createIngestHarness());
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
});
