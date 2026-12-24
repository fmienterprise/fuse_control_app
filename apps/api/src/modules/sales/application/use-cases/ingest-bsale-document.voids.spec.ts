import { OrderState } from '@fuse/shared-types';
import { IngestBsaleDocumentUseCase } from './ingest-bsale-document.use-case';
import { IOrderJournalRepository } from '../../domain/order-journal.repository';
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
});
