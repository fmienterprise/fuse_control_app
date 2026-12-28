import { Test } from '@nestjs/testing';
import { OrderState } from '@fuse/shared-types';
import {
  IngestBsaleDocumentUseCase,
  resolveChannel,
} from './ingest-bsale-document.use-case';
import {
  IOrderJournalRepository,
  ORDER_JOURNAL_REPOSITORY,
} from '../../domain/order-journal.repository';
import { BsaleErpAdapter } from '../../../../shared/adapters/bsale/bsale-erp.adapter';
import { ERP_PORT } from '../../../../shared/ports/erp.port';
import { AUDIT_LOG_PORT } from '../ports/audit-log.port';
import {
  buildRawBsaleDoc,
  createIngestBsaleHarness,
} from './ingest-bsale-document.harness';

describe('IngestBsaleDocumentUseCase (T9b — S5 multi-canal)', () => {
  let useCase: IngestBsaleDocumentUseCase;
  let mockRepo: jest.Mocked<IOrderJournalRepository>;
  let mockBsaleErp: { readDocumentWithAttributes: jest.Mock };
  let mockAudit: { write: jest.Mock };

  beforeEach(() => {
    ({ useCase, mockRepo, mockBsaleErp, mockAudit } = createIngestBsaleHarness());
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
        { provide: AUDIT_LOG_PORT, useValue: mockAudit },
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
});
