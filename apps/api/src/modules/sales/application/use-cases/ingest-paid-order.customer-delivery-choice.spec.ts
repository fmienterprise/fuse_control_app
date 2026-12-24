import { createIngestHarness, IngestHarness, samplePaidOrder } from './ingest-paid-order.harness';

describe('IngestPaidOrderUseCase (TDD Suite — Ingesta Idempotente / HU-003)', () => {
  let useCase: IngestHarness['useCase'];
  let mockRepo: IngestHarness['mockRepo'];

  beforeEach(() => {
    ({ useCase, mockRepo } = createIngestHarness());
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
});
