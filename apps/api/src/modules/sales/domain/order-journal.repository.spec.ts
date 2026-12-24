import { OrderState } from '@fuse/shared-types';
import {
  BsaleVoidSnapshot,
  CreateOrderLineInput,
  CreateOrderWithLinesInput,
  IOrderJournalRepository,
  ORDER_JOURNAL_REPOSITORY,
} from './order-journal.repository';

describe('ORDER_JOURNAL_REPOSITORY (re-exported DI token)', () => {
  it('is re-exported as a dedicated symbol named IOrderJournalRepository', () => {
    expect(typeof ORDER_JOURNAL_REPOSITORY).toBe('symbol');
    expect(ORDER_JOURNAL_REPOSITORY.description).toBe('IOrderJournalRepository');
    expect(ORDER_JOURNAL_REPOSITORY).not.toBe(Symbol.for('IOrderJournalRepository'));
  });
});

describe('IOrderJournalRepository contract', () => {
  /**
   * Conforming fake: the `implements IOrderJournalRepository` clause only
   * compiles while the required method signatures hold, so ts-jest turns any
   * contract drift into a failing test run. Optional methods (saveState,
   * transitionToBsaleVoided, saveContactFields, reclassifyDeliveryModality)
   * are documented by `fullSurface` below.
   */
  class InMemoryOrderJournal implements IOrderJournalRepository {
    private readonly rows = new Map<string, any>();

    async findByShopifyOrderId(shopifyOrderId: string): Promise<any | null> {
      return this.rows.get(`shopify:${shopifyOrderId}`) ?? null;
    }

    async findByBsaleDocumentId(documentId: number, docTypeId: number): Promise<any | null> {
      return this.rows.get(`bsale:${docTypeId}:${documentId}`) ?? null;
    }

    async createOrderWithLines(data: CreateOrderWithLinesInput | any): Promise<any> {
      const row = { ...data, id: `ord-${data.orderNumber}` };
      if (data.shopifyOrderId) this.rows.set(`shopify:${data.shopifyOrderId}`, row);
      if (data.bsaleDocumentId != null) {
        this.rows.set(`bsale:${data.documentTypeId}:${data.bsaleDocumentId}`, row);
      }
      return row;
    }
  }

  it('CreateOrderWithLinesInput requires only orderNumber, salesId, documentTypeId, grossTotalPen and paidAt', () => {
    const minimal: CreateOrderWithLinesInput = {
      orderNumber: 'F-100',
      salesId: 'sales-uuid-1',
      documentTypeId: 3,
      grossTotalPen: '199.90',
      paidAt: new Date('2024-06-01T12:00:00.000Z'),
    };

    expect(minimal.orderNumber).toBe('F-100');
    expect(minimal.grossTotalPen).toBe('199.90');
    // Every other field is optional and may be omitted entirely.
    expect(minimal.lines).toBeUndefined();
    expect(minimal.source).toBeUndefined();
  });

  it('CreateOrderLineInput requires only bsaleVariantId, quantity and unitPricePen', () => {
    const minimalLine: CreateOrderLineInput = {
      bsaleVariantId: 42,
      quantity: 2,
      unitPricePen: '50.00',
    };

    expect(minimalLine.quantity).toBe(2);
    expect(minimalLine.isShippingService).toBeUndefined();
  });

  it('accepts the optional source/channel/state literals from the shared contracts', () => {
    const input: CreateOrderWithLinesInput = {
      orderNumber: 'F-101',
      salesId: 'sales-uuid-1',
      documentTypeId: 3,
      grossTotalPen: '10.00',
      paidAt: new Date('2024-06-01T12:00:00.000Z'),
      source: 'SHOPIFY',
      channel: 'REDES',
      state: OrderState.RECEIVED,
    };

    expect(input.source).toBe('SHOPIFY');
    expect(input.channel).toBe('REDES');
    expect(input.state).toBe(OrderState.RECEIVED);
  });

  it('BsaleVoidSnapshot requires orderId and state', () => {
    const snapshot: BsaleVoidSnapshot = {
      orderId: 'ord-1',
      state: OrderState.COMPLETED,
    };

    expect(snapshot.state).toBe(OrderState.COMPLETED);
    expect(snapshot.errorCode).toBeUndefined();
  });

  it('a typed reference documents the full interface surface, including optional methods', () => {
    const fullSurface: IOrderJournalRepository = {
      findByShopifyOrderId: async () => null,
      findByBsaleDocumentId: async () => null,
      findById: async () => null,
      findBySalesId: async () => null,
      createOrderWithLines: async (data) => data,
      saveState: async () => undefined,
      transitionToBsaleVoided: async () => false,
      saveContactFields: async () => undefined,
      reclassifyDeliveryModality: async () => undefined,
    };

    expect(typeof fullSurface.findByShopifyOrderId).toBe('function');
    expect(typeof fullSurface.saveState).toBe('function');
    expect(typeof fullSurface.reclassifyDeliveryModality).toBe('function');
  });

  it('contract roundtrip: orders created via createOrderWithLines are found again by their lookup keys', async () => {
    const repo: IOrderJournalRepository = new InMemoryOrderJournal();

    await repo.createOrderWithLines({
      orderNumber: 'F-100',
      shopifyOrderId: 'shop-1',
      bsaleDocumentId: 555,
      salesId: 'sales-uuid-1',
      documentTypeId: 3,
      grossTotalPen: '199.90',
      paidAt: new Date('2024-06-01T12:00:00.000Z'),
    });

    await expect(repo.findByShopifyOrderId('shop-1')).resolves.toMatchObject({
      orderNumber: 'F-100',
    });
    await expect(repo.findByBsaleDocumentId(555, 3)).resolves.toMatchObject({
      orderNumber: 'F-100',
    });
    await expect(repo.findByShopifyOrderId('missing-shop')).resolves.toBeNull();
    await expect(repo.findByBsaleDocumentId(999, 3)).resolves.toBeNull();
  });
});
