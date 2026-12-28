import { createIngestHarness, IngestHarness, samplePaidOrder } from './ingest-paid-order.harness';

describe('IngestPaidOrderUseCase (TDD Suite — Ingesta Idempotente / HU-003)', () => {
  let useCase: IngestHarness['useCase'];
  let mockRepo: IngestHarness['mockRepo'];
  let mockObservations: IngestHarness['mockObservations'];

  beforeEach(() => {
    ({ useCase, mockRepo, mockObservations } = createIngestHarness());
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
});
