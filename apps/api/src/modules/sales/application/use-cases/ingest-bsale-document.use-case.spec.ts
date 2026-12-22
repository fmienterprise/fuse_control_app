import { Test } from '@nestjs/testing';
import { OrderState } from '@fuse/shared-types';
import {
  extractClientInfo,
  IngestBsaleDocumentUseCase,
  resolveChannel,
} from './ingest-bsale-document.use-case';
import {
  IOrderJournalRepository,
  ORDER_JOURNAL_REPOSITORY,
} from '../../domain/order-journal.repository';
import { BsaleErpAdapter } from '../../../../shared/adapters/bsale/bsale-erp.adapter';
import { ERP_PORT } from '../../../../shared/ports/erp.port';
import { AuditLogWriter } from '../../../../shared/infrastructure/audit-log.writer';

describe('IngestBsaleDocumentUseCase (T9b — S5 multi-canal)', () => {
  let useCase: IngestBsaleDocumentUseCase;
  let mockRepo: jest.Mocked<IOrderJournalRepository>;
  let mockBsaleErp: { readDocumentWithAttributes: jest.Mock };
  let mockAudit: { write: jest.Mock };

  beforeEach(() => {
    mockRepo = {
      findByShopifyOrderId: jest.fn(),
      findByBsaleDocumentId: jest.fn().mockResolvedValue(null),
      findBySalesId: jest.fn().mockResolvedValue(null),
      createOrderWithLines: jest.fn(),
      saveState: jest.fn().mockResolvedValue(undefined),
      transitionToBsaleVoided: jest.fn().mockResolvedValue(true),
    };
    mockBsaleErp = {
      readDocumentWithAttributes: jest.fn(),
    };
    mockAudit = {
      write: jest.fn().mockResolvedValue({ id: 'audit-1' }),
    };

    useCase = new IngestBsaleDocumentUseCase(
      mockRepo,
      mockBsaleErp as unknown as BsaleErpAdapter,
      mockAudit as unknown as AuditLogWriter,
    );
  });

  const buildRawBsaleDoc = (overrides: Record<string, any> = {}) => ({
    id: 95001,
    number: 6235,
    serialNumber: 'B001-0006235',
    emissionDate: 1764604800, // 2025-12-01T16:00:00Z
    state: 0,
    totalAmount: 159.0,
    documentType: { id: 50 },
    seller: { id: 8 },
    office: { id: 3 },
    client: {
      id: 401,
      code: '72849102',
      firstName: 'María',
      lastName: 'Ríos',
    },
    details: {
      items: [
        {
          id: 1001,
          quantity: 1,
          totalUnitValue: 159.0,
          netUnitValue: 134.745762711864,
          discount: 0,
          totalDiscount: 0,
          variant: { id: 1534 },
        },
        {
          id: 1002,
          quantity: 1,
          totalUnitValue: 12.0,
          netUnitValue: 10.169491525424,
          discount: 0,
          totalDiscount: 0,
          variant: { id: 453 },
        },
      ],
    },
    payments: {
      items: [
        {
          id: 501,
          amount: 171.0,
          recordDate: 1764605000,
          paymentType: { id: 9 },
        },
      ],
    },
    ...overrides,
  });

  it('ingesta doc tipo 50 seller 8 → channel WEB y crea orderJournal con source BSALE', async () => {
    const rawDoc = buildRawBsaleDoc({
      id: 95001,
      documentType: { id: 50 },
      seller: { id: 8 },
      totalAmount: 171.0,
    });
    mockBsaleErp.readDocumentWithAttributes.mockResolvedValueOnce({
      document: rawDoc,
      rawAttributes: [],
    });
    mockRepo.createOrderWithLines.mockResolvedValueOnce({
      id: 'journal-uuid-web-1',
      salesId: 'BSALE-95001',
      channel: 'WEB',
      state: OrderState.COMPLETED,
    });

    const result = await useCase.execute({ bsaleDocumentId: 95001 });

    expect(result).toEqual({
      success: true,
      salesId: 'journal-uuid-web-1',
      isDuplicate: false,
      channel: 'WEB',
    });
    expect(mockRepo.findByBsaleDocumentId).toHaveBeenCalledWith(95001, 50);
    expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
      expect.objectContaining({
        shopifyOrderId: null,
        orderNumber: 'B001-0006235',
        salesId: 'BSALE-95001',
        source: 'BSALE',
        channel: 'WEB',
        state: OrderState.COMPLETED,
        documentTypeId: 50,
        shippingServiceVariantId: 453,
        bsaleDocumentId: 95001,
        bsaleSerialNumber: 'B001-0006235',
        sellerId: 8,
        customerDniRuc: '72849102',
        customerName: 'María Ríos',
        grossTotalPen: '171.00',
        lines: [
          expect.objectContaining({
            shopifyVariantId: null,
            bsaleVariantId: 1534,
            quantity: 1,
            unitPricePen: '159.00',
            isShippingService: false,
          }),
          expect.objectContaining({
            shopifyVariantId: null,
            bsaleVariantId: 453,
            quantity: 1,
            unitPricePen: '12.00',
            isShippingService: true,
          }),
        ],
      }),
    );
    expect(mockAudit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actorRole: 'Sistema',
        targetRef: 'journal-uuid-web-1',
        payloadDiff: expect.objectContaining({
          bsaleDocumentId: 95001,
          documentTypeId: 50,
          officeId: 3,
          channel: 'WEB',
          source: 'BSALE',
        }),
      }),
    );
  });

  it('ingesta doc tipo 51 (RT LN) con seller 10 → desambigua channel REDES (regla de oro)', async () => {
    const rawDoc = buildRawBsaleDoc({
      id: 95002,
      serialNumber: 'NV01-0001020',
      documentType: { id: 51 },
      seller: { id: 10 },
      details: [{ variantId: 1534, quantity: 2, totalUnitValue: 99.0 }],
    });
    mockBsaleErp.readDocumentWithAttributes.mockResolvedValueOnce({
      document: rawDoc,
      rawAttributes: [],
    });
    mockRepo.createOrderWithLines.mockResolvedValueOnce({
      id: 'journal-uuid-redes-1',
      salesId: 'BSALE-95002',
      channel: 'REDES',
      state: OrderState.COMPLETED,
    });

    const result = await useCase.execute({ bsaleDocumentId: 95002 });

    expect(result).toEqual({
      success: true,
      salesId: 'journal-uuid-redes-1',
      isDuplicate: false,
      channel: 'REDES',
    });
    expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'BSALE',
        channel: 'REDES',
        documentTypeId: 51,
        sellerId: 10,
      }),
    );
  });

  it('ingesta doc tipo 51 (RT LN) con seller 7 → desambigua channel TIENDA (regla de oro)', async () => {
    const rawDoc = buildRawBsaleDoc({
      id: 95003,
      serialNumber: 'NV01-0001021',
      documentType: { id: 51 },
      seller: undefined,
      user: { id: 7 },
      details: [{ variantId: 1534, quantity: 1, totalUnitValue: 120.0 }],
    });
    mockBsaleErp.readDocumentWithAttributes.mockResolvedValueOnce({
      document: rawDoc,
      rawAttributes: [],
    });
    mockRepo.createOrderWithLines.mockResolvedValueOnce({
      id: 'journal-uuid-tienda-1',
      salesId: 'BSALE-95003',
      channel: 'TIENDA',
      state: OrderState.COMPLETED,
    });

    const result = await useCase.execute({ bsaleDocumentId: 95003 });

    expect(result).toEqual({
      success: true,
      salesId: 'journal-uuid-tienda-1',
      isDuplicate: false,
      channel: 'TIENDA',
    });
    expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'BSALE',
        channel: 'TIENDA',
        documentTypeId: 51,
        sellerId: 7,
      }),
    );
  });

  it('re-ingestar mismo bsaleDocumentId + documentTypeId → isDuplicate: true y devuelve mismo salesId (orderJournal.id)', async () => {
    const rawDoc = buildRawBsaleDoc({
      id: 95004,
      documentType: { id: 45 },
      seller: { id: 10 },
    });
    mockBsaleErp.readDocumentWithAttributes.mockResolvedValueOnce({
      document: rawDoc,
      rawAttributes: [],
    });
    mockRepo.findByBsaleDocumentId.mockResolvedValueOnce({
      id: 'existing-journal-uuid-4',
      salesId: 'BSALE-95004',
      bsaleDocumentId: 95004,
      documentTypeId: 45,
      channel: 'REDES',
    });

    const result = await useCase.execute({ bsaleDocumentId: 95004 });

    expect(result).toEqual({
      success: true,
      salesId: 'existing-journal-uuid-4',
      isDuplicate: true,
      channel: 'REDES',
    });
    expect(mockRepo.createOrderWithLines).not.toHaveBeenCalled();
    expect(mockAudit.write).not.toHaveBeenCalled();
  });

  it('doc anulado en BSale (state 1) → guarda con state = FAILED y errorCode = BSALE_VOIDED sin romper el enum', async () => {
    const rawDoc = buildRawBsaleDoc({
      id: 95005,
      state: 1,
      documentType: { id: 45 },
      seller: { id: 10 },
    });
    mockBsaleErp.readDocumentWithAttributes.mockResolvedValueOnce({
      document: rawDoc,
      rawAttributes: [],
    });
    mockRepo.createOrderWithLines.mockResolvedValueOnce({
      id: 'journal-uuid-void-1',
      salesId: 'BSALE-95005',
      channel: 'REDES',
      state: OrderState.FAILED,
      errorCode: 'BSALE_VOIDED',
    });

    const result = await useCase.execute({ bsaleDocumentId: 95005 });

    expect(result).toEqual({
      success: true,
      salesId: 'journal-uuid-void-1',
      isDuplicate: false,
      channel: 'REDES',
    });
    expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
      expect.objectContaining({
        bsaleDocumentId: 95005,
        documentTypeId: 45,
        state: OrderState.FAILED,
        errorCode: 'BSALE_VOIDED',
      }),
    );
  });

  it('prioriza sellers[0] sobre user y extrae DNI/celular/dirección/ciudad desde attributes', async () => {
    const attrs = [
      { name: 'DNI', value: '72872591' },
      { name: 'NRO DE CELULAR', value: '912523375' },
      { name: 'DIRECCION', value: 'Av. Los Olivos 123' },
      { name: 'CIUDAD', value: 'Lima / Los Olivos' },
    ];
    const rawDoc = buildRawBsaleDoc({
      id: 95006,
      documentType: { id: 51 },
      user: { id: 2 },
      sellers: { items: [{ id: 10 }] },
      seller: undefined,
      client: { id: 500, firstName: 'Ana', lastName: 'Pérez', code: '' },
      attributes: attrs,
    });
    mockBsaleErp.readDocumentWithAttributes.mockResolvedValueOnce({
      document: rawDoc,
      rawAttributes: attrs,
    });
    mockRepo.saveContactFields = jest.fn().mockResolvedValueOnce(undefined);
    mockRepo.createOrderWithLines.mockResolvedValueOnce({
      id: 'journal-uuid-attrs-1',
      salesId: 'BSALE-95006',
      channel: 'REDES',
      state: OrderState.COMPLETED,
    });

    const result = await useCase.execute({ bsaleDocumentId: 95006 });

    expect(result.channel).toBe('REDES');
    expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
      expect.objectContaining({
        sellerId: 10,
        customerDniRuc: '72872591',
      }),
    );
    expect(mockRepo.saveContactFields).toHaveBeenCalledWith('journal-uuid-attrs-1', {
      customerPhone: '912523375',
      customerAddress: 'Av. Los Olivos 123',
      customerDistrict: 'Lima / Los Olivos',
      customerCarrierHint: null,
    });
  });

  it('S3: stores reversed CIUDAD/DIRECCION values by meaning and preserves unknown attributes', async () => {
    const attrs = [
      { name: 'AGENCIA', value: 'Olva Delivery' },
      { name: 'CANAL DE VENTA', value: 'WhatsApp' },
      { name: 'ING (1)', value: 'atributo adicional real' },
      { name: 'USUARIO DE REDES', value: 'samir' },
      { name: 'OBSERVACIONES', value: 'Entregar en la puerta principal' },
      { name: 'CELULAR', value: '912523375' },
      { name: 'DIRECCION', value: 'Lima - Cercado de Lima' },
      { name: 'CIUDAD', value: 'urbanización manzanilla BLOCK F9' },
      { name: 'ATRIBUTO DESCONOCIDO FUTURO', value: 'debe conservarse' },
    ];
    const originalAttrs = attrs.map((attr) => ({ ...attr }));
    const rawDoc = buildRawBsaleDoc({
      id: 95008,
      documentType: { id: 50 },
      sellers: { items: [{ id: 10 }] },
      seller: undefined,
      client: { id: 500, firstName: 'Ana', lastName: 'Pérez', code: '' },
      attributes: attrs,
    });
    mockBsaleErp.readDocumentWithAttributes.mockResolvedValueOnce({
      document: rawDoc,
      rawAttributes: attrs,
    });
    mockRepo.saveContactFields = jest.fn().mockResolvedValueOnce(undefined);
    mockRepo.createOrderWithLines.mockResolvedValueOnce({
      id: 'journal-uuid-attrs-swap-1',
      salesId: 'BSALE-95008',
      channel: 'REDES',
      state: OrderState.COMPLETED,
    });

    await useCase.execute({ bsaleDocumentId: 95008 });

    expect(mockRepo.saveContactFields).toHaveBeenCalledWith('journal-uuid-attrs-swap-1', {
      customerPhone: '912523375',
      customerAddress: 'urbanización manzanilla BLOCK F9',
      customerDistrict: 'Lima - Cercado de Lima',
      customerCarrierHint: 'Olva Delivery',
    });
    expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
      expect.objectContaining({
        salesChannel: 'WHATSAPP',
        sellerName: 'samir',
      }),
    );
    // Extraction is name-based and read-only: additional/unknown BSale
    // attributes stay in the source collection instead of being dropped.
    expect(attrs).toEqual(originalAttrs);
  });

  it('T32: extracts CANAL VENTA and USUARIOS REDES aliases into salesChannel and sellerName', async () => {
    const attrs = [
      { name: 'CANAL VENTA', value: 'Instagram' },
      { name: 'USUARIOS REDES', value: '@cliente.ig' },
    ];
    const rawDoc = buildRawBsaleDoc({
      id: 95009,
      documentType: { id: 45 },
      seller: { id: 10 },
      attributes: attrs,
    });
    mockBsaleErp.readDocumentWithAttributes.mockResolvedValueOnce({
      document: rawDoc,
      rawAttributes: attrs,
    });
    mockRepo.createOrderWithLines.mockResolvedValueOnce({
      id: 'journal-uuid-t32-alias',
      salesId: 'BSALE-95009',
      channel: 'REDES',
      state: OrderState.COMPLETED,
    });

    await useCase.execute({ bsaleDocumentId: 95009 });

    expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
      expect.objectContaining({
        salesChannel: 'INSTAGRAM',
        sellerName: '@cliente.ig',
      }),
    );
  });

  it('S36-BSALE-CHANNEL: resolves BSale dropdown CANAL DE VENTA via details[0].name (TK05-1980: 7402/ING -> INSTAGRAM) and USUARIO DE REDES -> sellerName', async () => {
    const attrs = [
      {
        id: 83,
        name: 'CANAL DE VENTA',
        value: '7402',
        details: [{ id: 7402, name: 'ING', value: '1' }],
      },
      { id: 85, name: 'USUARIO DE REDES', value: 'yessxfs' },
    ];
    const rawDoc = buildRawBsaleDoc({
      id: 18216,
      serialNumber: 'TK05-1980',
      documentType: { id: 45 },
      seller: { id: 10 },
      attributes: attrs,
    });
    mockBsaleErp.readDocumentWithAttributes.mockResolvedValueOnce({
      document: rawDoc,
      rawAttributes: attrs,
    });
    mockRepo.createOrderWithLines.mockResolvedValueOnce({
      id: 'journal-uuid-tk05-1980',
      salesId: 'BSALE-18216',
      channel: 'REDES',
      state: OrderState.COMPLETED,
    });

    await useCase.execute({ bsaleDocumentId: 18216 });

    expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
      expect.objectContaining({
        salesChannel: 'INSTAGRAM',
        sellerName: 'yessxfs',
        customerInstagram: '@yessxfs',
      }),
    );
  });

  it('S36-BSALE-CHANNEL: normalizes WSP/WA/FB/TT/TK dropdown abbreviations and keeps readable custom labels without leaking numeric IDs', async () => {
    const { extractSalesChannelAttributes } = await import('./ingest-bsale-document.use-case');

    expect(
      extractSalesChannelAttributes([
        { name: 'CANAL DE VENTA', value: '7401', details: [{ id: 7401, name: 'WSP', value: '1' }] },
        { name: 'USUARIO DE REDES', value: 'user1' },
      ]),
    ).toEqual({ salesChannel: 'WHATSAPP', sellerName: 'user1' });

    expect(
      extractSalesChannelAttributes([
        {
          name: 'CANAL DE VENTA',
          value: '7403',
          details: [
            { id: 7402, name: 'ING', value: '1' },
            { id: 7403, name: 'FB', value: '1' },
          ],
        },
      ]),
    ).toEqual({ salesChannel: 'FACEBOOK', sellerName: null });

    expect(
      extractSalesChannelAttributes([
        { name: 'CANAL DE VENTA', value: '7404', details: [{ id: 7404, name: 'TK', value: '1' }] },
      ]),
    ).toEqual({ salesChannel: 'TIKTOK', sellerName: null });

    expect(
      extractSalesChannelAttributes([
        { name: 'CANAL DE VENTA', value: '7405', details: [{ id: 7405, name: 'TT', value: '1' }] },
      ]),
    ).toEqual({ salesChannel: 'TIKTOK', sellerName: null });

    expect(
      extractSalesChannelAttributes([
        {
          name: 'CANAL DE VENTA',
          value: '7499',
          details: [{ id: 7499, name: '  Web Directo  ', value: '1' }],
        },
      ]),
    ).toEqual({ salesChannel: 'Web Directo', sellerName: null });

    expect(
      extractSalesChannelAttributes([
        { name: 'CANAL DE VENTA', value: '7402', details: [] },
      ]),
    ).toEqual({ salesChannel: null, sellerName: null });
  });

  it('deriveCustomerInstagram: solo canal INSTAGRAM con handle válido', async () => {
    const { deriveCustomerInstagram } = await import('./ingest-bsale-document.use-case');
    expect(deriveCustomerInstagram('INSTAGRAM', 'yessxfs')).toBe('@yessxfs');
    expect(deriveCustomerInstagram('INSTAGRAM', '@yessxfs')).toBe('@yessxfs');
    expect(deriveCustomerInstagram('WHATSAPP', 'samir')).toBeNull();
    expect(deriveCustomerInstagram('INSTAGRAM', 'con espacios')).toBeNull();
    expect(deriveCustomerInstagram(null, 'yessxfs')).toBeNull();
    expect(deriveCustomerInstagram('INSTAGRAM', null)).toBeNull();
  });

  it('resolveChannel aplica fallbacks por tipo cuando el sellerId no es 7, 8 ni 10', () => {
    expect(resolveChannel({ seller: { id: 99 }, documentType: { id: 45 } })).toBe('REDES');
    expect(resolveChannel({ seller: { id: 99 }, documentType: { id: 49 } })).toBe('WEB');
    expect(resolveChannel({ seller: { id: 99 }, documentType: { id: 50 } })).toBe('WEB');
    expect(resolveChannel({ seller: { id: 99 }, documentType: { id: 60 } })).toBe('TIENDA');
  });

  it('se resuelve correctamente en el contenedor DI con BsaleErpAdapter (useExisting ERP_PORT) y ORDER_JOURNAL_REPOSITORY', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        IngestBsaleDocumentUseCase,
        { provide: ORDER_JOURNAL_REPOSITORY, useValue: mockRepo },
        { provide: ERP_PORT, useValue: mockBsaleErp },
        { provide: BsaleErpAdapter, useExisting: ERP_PORT },
        { provide: AuditLogWriter, useValue: mockAudit },
      ],
    }).compile();

    const resolved = moduleRef.get(IngestBsaleDocumentUseCase);
    expect(resolved).toBeInstanceOf(IngestBsaleDocumentUseCase);
  });

  it('maneja carrera concurrente P2002 devolviendo isDuplicate: true con el registro existente', async () => {
    const rawDoc = buildRawBsaleDoc({
      id: 95006,
      documentType: { id: 51 },
      seller: { id: 10 },
    });
    mockBsaleErp.readDocumentWithAttributes.mockResolvedValueOnce({
      document: rawDoc,
      rawAttributes: [],
    });
    mockRepo.findByBsaleDocumentId
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'concurrent-journal-uuid-6',
        salesId: 'BSALE-95006',
        bsaleDocumentId: 95006,
        documentTypeId: 51,
        channel: 'REDES',
      });
    mockRepo.createOrderWithLines.mockRejectedValueOnce(
      Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
    );

    const result = await useCase.execute({ bsaleDocumentId: 95006 });

    expect(result).toEqual({
      success: true,
      salesId: 'concurrent-journal-uuid-6',
      isDuplicate: true,
      channel: 'REDES',
    });
    expect(mockAudit.write).not.toHaveBeenCalled();
  });

  it('evita duplicar una orden Shopify ya emitida por FUSE cuando coincide doc.salesId (SHOPIFY-*)', async () => {
    const rawDoc = buildRawBsaleDoc({
      id: 95007,
      salesId: 'SHOPIFY-6190482190',
      documentType: { id: 50 },
      seller: { id: 8 },
    });
    mockBsaleErp.readDocumentWithAttributes.mockResolvedValueOnce({
      document: rawDoc,
      rawAttributes: [],
    });
    mockRepo.findByBsaleDocumentId.mockResolvedValueOnce(null);
    (mockRepo.findBySalesId as jest.Mock).mockResolvedValueOnce({
      id: 'shopify-journal-uuid-7',
      salesId: 'SHOPIFY-6190482190',
      channel: 'WEB',
    });

    const result = await useCase.execute({ bsaleDocumentId: 95007 });

    expect(result).toEqual({
      success: true,
      salesId: 'shopify-journal-uuid-7',
      isDuplicate: true,
      channel: 'WEB',
    });
    expect(mockRepo.createOrderWithLines).not.toHaveBeenCalled();
  });

  describe('S10 phase 1 — synchronize BSale voids on existing orders', () => {
    const existingDocumentOrder = (overrides: Record<string, any> = {}) => ({
      id: 'journal-1730',
      orderNumber: '#1730',
      salesId: 'SHOPIFY-19020707004516',
      shopifyOrderId: '19020707004516',
      bsaleDocumentId: 18076,
      bsaleSerialNumber: 'TK07-1025',
      documentTypeId: 49,
      channel: 'WEB',
      state: OrderState.COMPLETED,
      errorCode: null,
      ...overrides,
    });

    const bsaleDocument = (overrides: Record<string, any> = {}) =>
      buildRawBsaleDoc({
        id: 18076,
        salesId: 'SHOPIFY-19020707004516',
        serialNumber: 'TK07-1025',
        documentType: { id: 49 },
        seller: { id: 8 },
        state: 1,
        ...overrides,
      });

    const mockDocument = (doc: Record<string, any>) => {
      mockBsaleErp.readDocumentWithAttributes.mockResolvedValueOnce({
        document: doc,
        rawAttributes: [],
      });
    };

    const expectVoidAudit = (orderId: string, previousState: OrderState) => {
      expect(mockAudit.write).toHaveBeenCalledTimes(1);
      const audit = mockAudit.write.mock.calls[0][0];
      expect(audit).toMatchObject({
        userId: null,
        actorRole: 'Sistema',
        actionCode: 'SALE_DOCUMENT_VOIDED',
        targetRef: orderId,
        payloadDiff: {
          previousState,
          salesId: 'SHOPIFY-19020707004516',
          bsaleDocumentId: 18076,
          bsaleSerialNumber: 'TK07-1025',
          state: OrderState.FAILED,
          errorCode: 'BSALE_VOIDED',
        },
      });
      expect(audit.payloadDiff.text).toContain('anulada');
      expect(audit.payloadDiff.text).toContain('18076');
    };

    it('transitions an active existing document to FAILED + BSALE_VOIDED and audits once', async () => {
      const existing = existingDocumentOrder();
      mockRepo.findByBsaleDocumentId.mockResolvedValueOnce(existing);
      mockDocument(bsaleDocument());

      const result = await useCase.execute({ bsaleDocumentId: 18076 });

      expect(result).toEqual({
        success: true,
        salesId: existing.id,
        isDuplicate: true,
        channel: 'WEB',
      });
      expect(mockRepo.transitionToBsaleVoided).toHaveBeenCalledWith(
        {
          orderId: existing.id,
          state: OrderState.COMPLETED,
          errorCode: null,
          salesId: 'SHOPIFY-19020707004516',
          bsaleDocumentId: 18076,
          bsaleSerialNumber: 'TK07-1025',
          documentTypeId: 49,
        },
        {},
      );
      expect(mockRepo.saveState).not.toHaveBeenCalled();
      expect(mockRepo.createOrderWithLines).not.toHaveBeenCalled();
      expectVoidAudit(existing.id, OrderState.COMPLETED);
    });

    it('keeps repeated void reads idempotent without another write or audit', async () => {
      const existing = existingDocumentOrder({
        state: OrderState.FAILED,
        errorCode: 'BSALE_VOIDED',
      });
      mockRepo.findByBsaleDocumentId.mockResolvedValueOnce(existing);
      mockDocument(bsaleDocument());

      const result = await useCase.execute({ bsaleDocumentId: 18076 });

      expect(result.isDuplicate).toBe(true);
      expect(mockRepo.saveState).not.toHaveBeenCalled();
      expect(mockRepo.transitionToBsaleVoided).not.toHaveBeenCalled();
      expect(mockAudit.write).not.toHaveBeenCalled();
      expect(mockRepo.createOrderWithLines).not.toHaveBeenCalled();
    });

    it('leaves an active duplicate unchanged', async () => {
      const existing = existingDocumentOrder();
      mockRepo.findByBsaleDocumentId.mockResolvedValueOnce(existing);
      mockDocument(bsaleDocument({ state: 0 }));

      const result = await useCase.execute({ bsaleDocumentId: 18076 });

      expect(result.isDuplicate).toBe(true);
      expect(mockRepo.saveState).not.toHaveBeenCalled();
      expect(mockRepo.transitionToBsaleVoided).not.toHaveBeenCalled();
      expect(mockAudit.write).not.toHaveBeenCalled();
      expect(mockRepo.createOrderWithLines).not.toHaveBeenCalled();
    });

    it('never resurrects a locally voided order when BSale later reads active', async () => {
      const existing = existingDocumentOrder({
        state: OrderState.FAILED,
        errorCode: 'BSALE_VOIDED',
      });
      mockRepo.findByBsaleDocumentId.mockResolvedValueOnce(existing);
      mockDocument(bsaleDocument({ state: 0 }));

      await useCase.execute({ bsaleDocumentId: 18076 });

      expect(mockRepo.saveState).not.toHaveBeenCalled();
      expect(mockRepo.transitionToBsaleVoided).not.toHaveBeenCalled();
      expect(mockAudit.write).not.toHaveBeenCalled();
    });

    it('synchronizes the exact SHOPIFY-* salesId fallback and attaches only missing identity', async () => {
      const existing = existingDocumentOrder({
        bsaleDocumentId: null,
        bsaleSerialNumber: null,
      });
      mockRepo.findByBsaleDocumentId.mockResolvedValueOnce(null);
      (mockRepo.findBySalesId as jest.Mock).mockResolvedValueOnce(existing);
      mockDocument(bsaleDocument());

      const result = await useCase.execute({ bsaleDocumentId: 18076 });

      expect(result).toEqual({
        success: true,
        salesId: existing.id,
        isDuplicate: true,
        channel: 'WEB',
      });
      expect(mockRepo.transitionToBsaleVoided).toHaveBeenCalledWith(
        {
          orderId: existing.id,
          state: OrderState.COMPLETED,
          errorCode: null,
          salesId: 'SHOPIFY-19020707004516',
          bsaleDocumentId: null,
          bsaleSerialNumber: null,
          documentTypeId: 49,
        },
        { bsaleDocumentId: 18076, bsaleSerialNumber: 'TK07-1025' },
      );
      expect(mockRepo.saveState).not.toHaveBeenCalled();
      expect(mockRepo.findByShopifyOrderId).not.toHaveBeenCalled();
      expect(mockRepo.createOrderWithLines).not.toHaveBeenCalled();
      expectVoidAudit(existing.id, OrderState.COMPLETED);
    });

    it('synchronizes a void when create loses a P2002 race', async () => {
      const concurrent = existingDocumentOrder({ id: 'journal-concurrent-void' });
      mockRepo.findByBsaleDocumentId
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(concurrent);
      mockRepo.createOrderWithLines.mockRejectedValueOnce(
        Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
      );
      mockDocument(bsaleDocument());

      const result = await useCase.execute({ bsaleDocumentId: 18076 });

      expect(result).toEqual({
        success: true,
        salesId: concurrent.id,
        isDuplicate: true,
        channel: 'WEB',
      });
      expect(mockRepo.transitionToBsaleVoided).toHaveBeenCalledWith(
        {
          orderId: concurrent.id,
          state: OrderState.COMPLETED,
          errorCode: null,
          salesId: 'SHOPIFY-19020707004516',
          bsaleDocumentId: 18076,
          bsaleSerialNumber: 'TK07-1025',
          documentTypeId: 49,
        },
        {},
      );
      expect(mockRepo.saveState).not.toHaveBeenCalled();
      expectVoidAudit(concurrent.id, OrderState.COMPLETED);
    });

    it.each([
      { bsaleDocumentId: 18077, bsaleSerialNumber: null },
      { bsaleDocumentId: null, bsaleSerialNumber: 'TK07-OTHER' },
      { bsaleDocumentId: 18076, bsaleSerialNumber: 'TK07-OTHER' },
    ])('treats conflicting document identity as historical without mutation: %p', async (identity) => {
      const existing = existingDocumentOrder(identity);
      mockRepo.findByBsaleDocumentId.mockResolvedValueOnce(null);
      (mockRepo.findBySalesId as jest.Mock).mockResolvedValueOnce(existing);
      mockDocument(bsaleDocument());

      const result = await useCase.execute({ bsaleDocumentId: 18076 });

      expect(result).toEqual({
        success: true,
        salesId: existing.id,
        isDuplicate: true,
        channel: 'WEB',
      });
      expect(mockRepo.transitionToBsaleVoided).not.toHaveBeenCalled();
      expect(mockRepo.saveState).not.toHaveBeenCalled();
      expect(mockRepo.createOrderWithLines).not.toHaveBeenCalled();
      expect(mockAudit.write).not.toHaveBeenCalled();
    });

    it('audits only the atomic winner when two void reads race', async () => {
      const stored = existingDocumentOrder();
      let reads = 0;
      let releaseReads!: () => void;
      const bothRead = new Promise<void>((resolve) => {
        releaseReads = resolve;
      });
      mockRepo.findByBsaleDocumentId.mockImplementation(async () => {
        const snapshot = { ...stored };
        reads += 1;
        if (reads === 2) releaseReads();
        await bothRead;
        return snapshot;
      });
      mockRepo.transitionToBsaleVoided.mockImplementation(async (snapshot, identityPatch) => {
        const matches =
          stored.state === snapshot.state &&
          (stored.errorCode ?? null) === (snapshot.errorCode ?? null) &&
          stored.salesId === snapshot.salesId &&
          stored.bsaleDocumentId === snapshot.bsaleDocumentId &&
          stored.bsaleSerialNumber === snapshot.bsaleSerialNumber &&
          stored.documentTypeId === snapshot.documentTypeId;
        if (!matches) return false;
        Object.assign(stored, {
          state: OrderState.FAILED,
          errorCode: 'BSALE_VOIDED',
          ...identityPatch,
        });
        return true;
      });
      mockBsaleErp.readDocumentWithAttributes.mockResolvedValue({
        document: bsaleDocument(),
        rawAttributes: [],
      });

      await Promise.all([
        useCase.execute({ bsaleDocumentId: 18076 }),
        useCase.execute({ bsaleDocumentId: 18076 }),
      ]);

      expect(mockRepo.transitionToBsaleVoided).toHaveBeenCalledTimes(2);
      expect(mockAudit.write).toHaveBeenCalledTimes(1);
      expect(stored.state).toBe(OrderState.FAILED);
      expect(stored.errorCode).toBe('BSALE_VOIDED');
      expect(mockRepo.saveState).not.toHaveBeenCalled();
    });

    it('does not void or audit a replacement that changed after the snapshot read', async () => {
      const stored = existingDocumentOrder();
      const snapshot = { ...stored };
      mockRepo.findByBsaleDocumentId.mockResolvedValueOnce(snapshot);
      mockRepo.transitionToBsaleVoided.mockImplementation(async () => {
        // Reissue wins between the read and the guarded write.
        Object.assign(stored, {
          salesId: 'SHOPIFY-19020707004516-R1',
          bsaleDocumentId: 18077,
          bsaleSerialNumber: 'TK07-1026',
          state: OrderState.VALIDATED,
          errorCode: null,
        });
        return false;
      });
      mockDocument(bsaleDocument());

      const result = await useCase.execute({ bsaleDocumentId: 18076 });

      expect(result.isDuplicate).toBe(true);
      expect(mockRepo.transitionToBsaleVoided).toHaveBeenCalledTimes(1);
      expect(mockAudit.write).not.toHaveBeenCalled();
      expect(stored).toMatchObject({
        salesId: 'SHOPIFY-19020707004516-R1',
        bsaleDocumentId: 18077,
        bsaleSerialNumber: 'TK07-1026',
        state: OrderState.VALIDATED,
        errorCode: null,
      });
      expect(mockRepo.saveState).not.toHaveBeenCalled();
    });

    it('does not resurrect FAILED on an active P2002 duplicate read', async () => {
      const concurrent = existingDocumentOrder({
        state: OrderState.FAILED,
        errorCode: 'BSALE_VOIDED',
      });
      mockRepo.findByBsaleDocumentId
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(concurrent);
      mockRepo.createOrderWithLines.mockRejectedValueOnce(
        Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
      );
      mockDocument(bsaleDocument({ state: 0 }));

      await useCase.execute({ bsaleDocumentId: 18076 });

      expect(mockRepo.transitionToBsaleVoided).not.toHaveBeenCalled();
      expect(mockRepo.saveState).not.toHaveBeenCalled();
      expect(mockAudit.write).not.toHaveBeenCalled();
    });

    it('ignores a stale pre-R void after replacement instead of voiding or creating a row', async () => {
      const replacement = existingDocumentOrder({
        id: 'journal-replacement-r2',
        salesId: 'SHOPIFY-19020707004516-R2',
        bsaleDocumentId: 18078,
        bsaleSerialNumber: 'TK07-1027',
        state: OrderState.VALIDATED,
      });
      mockRepo.findByBsaleDocumentId.mockResolvedValueOnce(null);
      (mockRepo.findBySalesId as jest.Mock).mockResolvedValueOnce(null);
      mockRepo.findByShopifyOrderId.mockResolvedValueOnce(replacement);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({
        id: 'must-not-be-created',
        salesId: 'BSALE-18076',
        channel: 'WEB',
      });
      mockDocument(bsaleDocument());

      const result = await useCase.execute({ bsaleDocumentId: 18076 });

      expect(result).toEqual({
        success: true,
        salesId: replacement.id,
        isDuplicate: true,
        channel: 'WEB',
      });
      expect(mockRepo.findByShopifyOrderId).toHaveBeenCalledWith('19020707004516');
      expect(mockRepo.saveState).not.toHaveBeenCalled();
      expect(mockRepo.transitionToBsaleVoided).not.toHaveBeenCalled();
      expect(mockRepo.createOrderWithLines).not.toHaveBeenCalled();
      expect(mockAudit.write).not.toHaveBeenCalled();
    });
  });

  describe('BSale customerProvince extraction and persistence', () => {
    it('extractClientInfo derives customerProvince from resolved location, with doc.province and client.province fallbacks', () => {
      expect(
        extractClientInfo({}, [
          { name: 'DIRECCION', value: 'Jr. Lima 123' },
          { name: 'CIUDAD', value: 'Abancay, Apurímac' },
        ]),
      ).toMatchObject({
        customerAddress: 'Jr. Lima 123',
        customerDistrict: 'Abancay, Apurímac',
        customerProvince: 'Apurímac',
      });

      expect(
        extractClientInfo({}, [
          { name: 'DIRECCION', value: 'Av. Grau 50' },
          { name: 'CIUDAD', value: 'Barranca, Lima' },
        ]),
      ).toMatchObject({
        customerDistrict: 'Barranca, Lima',
        customerProvince: 'Lima Provincias',
      });

      expect(
        extractClientInfo(
          { province: '  Arequipa  ', client: { city: 'Cayma', province: 'Cusco' } },
          [],
        ),
      ).toMatchObject({
        customerDistrict: 'Cayma',
        customerProvince: 'Arequipa',
      });

      expect(
        extractClientInfo({ client: { city: 'Wanchaq', province: '  Cusco  ' } }, []),
      ).toMatchObject({
        customerDistrict: 'Wanchaq',
        customerProvince: 'Cusco',
      });

      expect(extractClientInfo({ client: { city: 'Los Olivos' } }, [])).toMatchObject({
        customerDistrict: 'Los Olivos',
        customerProvince: null,
      });
    });

    it('persists customerProvince via createOrderWithLines for BSale REDES orders while keeping saveContactFields intact', async () => {
      const attrs = [
        { name: 'DNI', value: '72872591' },
        { name: 'CELULAR', value: '912523375' },
        { name: 'DIRECCION', value: 'Jr. Lima 123' },
        { name: 'CIUDAD', value: 'Abancay, Apurímac' },
        { name: 'AGENCIA', value: 'SHALOM' },
      ];
      const rawDoc = buildRawBsaleDoc({
        id: 95101,
        serialNumber: 'TK05-2101',
        documentType: { id: 45 },
        seller: { id: 10 },
        attributes: attrs,
      });
      mockBsaleErp.readDocumentWithAttributes.mockResolvedValueOnce({
        document: rawDoc,
        rawAttributes: attrs,
      });
      mockRepo.saveContactFields = jest.fn().mockResolvedValueOnce(undefined);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({
        id: 'journal-redes-apurimac',
        salesId: 'BSALE-95101',
        channel: 'REDES',
        state: OrderState.COMPLETED,
      });

      await useCase.execute({ bsaleDocumentId: 95101 });

      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'BSALE',
          channel: 'REDES',
          customerProvince: 'Apurímac',
        }),
      );
      expect(mockRepo.saveContactFields).toHaveBeenCalledWith('journal-redes-apurimac', {
        customerPhone: '912523375',
        customerAddress: 'Jr. Lima 123',
        customerDistrict: 'Abancay, Apurímac',
        customerCarrierHint: 'SHALOM',
      });
    });

    it('persists Lima Provincias for Lima region provinces like Huaura and Barranca', async () => {
      const attrs = [
        { name: 'DIRECCION', value: 'Calle Real 45' },
        { name: 'CIUDAD', value: 'Lima / Huaura / Huaura / Huaura' },
      ];
      const rawDoc = buildRawBsaleDoc({
        id: 95102,
        serialNumber: 'TK05-2102',
        documentType: { id: 45 },
        seller: { id: 10 },
        attributes: attrs,
      });
      mockBsaleErp.readDocumentWithAttributes.mockResolvedValueOnce({
        document: rawDoc,
        rawAttributes: attrs,
      });
      mockRepo.saveContactFields = jest.fn().mockResolvedValueOnce(undefined);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({
        id: 'journal-redes-huaura',
        salesId: 'BSALE-95102',
        channel: 'REDES',
        state: OrderState.COMPLETED,
      });

      await useCase.execute({ bsaleDocumentId: 95102 });

      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({
          customerProvince: 'Lima Provincias',
        }),
      );
      expect(mockRepo.saveContactFields).toHaveBeenCalledWith('journal-redes-huaura', {
        customerPhone: null,
        customerAddress: 'Calle Real 45',
        customerDistrict: 'Lima / Huaura / Huaura / Huaura',
        customerCarrierHint: null,
      });
    });

    it('omits customerProvince from createOrderWithLines when no province can be resolved', async () => {
      const rawDoc = buildRawBsaleDoc({
        id: 95103,
        serialNumber: 'NV01-2103',
        documentType: { id: 51 },
        seller: { id: 7 },
      });
      mockBsaleErp.readDocumentWithAttributes.mockResolvedValueOnce({
        document: rawDoc,
        rawAttributes: [],
      });
      mockRepo.createOrderWithLines.mockResolvedValueOnce({
        id: 'journal-tienda-no-prov',
        salesId: 'BSALE-95103',
        channel: 'TIENDA',
        state: OrderState.COMPLETED,
      });

      await useCase.execute({ bsaleDocumentId: 95103 });

      const createPayload = mockRepo.createOrderWithLines.mock.calls[0][0];
      expect(createPayload).not.toHaveProperty('customerProvince');
    });
  });
});
