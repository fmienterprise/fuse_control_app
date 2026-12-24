import {
  ReconcileAmbiguousOrderUseCase,
  IReconciliationErpPort,
  IReconciliationJournalRepository,
} from './reconcile-ambiguous-order.use-case';
import { OrderState } from '@fuse/shared-types';

describe('ReconcileAmbiguousOrderUseCase (TDD Suite — Conciliación Anti-Duplicados / RES-003)', () => {
  let useCase: ReconcileAmbiguousOrderUseCase;
  let mockErpPort: jest.Mocked<IReconciliationErpPort>;
  let mockJournalRepo: jest.Mocked<IReconciliationJournalRepository>;
  let mockDualWrite: { syncOrder: jest.Mock };

  beforeEach(() => {
    mockErpPort = {
      searchDocuments: jest.fn(),
    };
    mockJournalRepo = {
      findOrderForReconciliation: jest.fn(),
      updateStateToCompleted: jest.fn(),
      updateStateToReviewRequired: jest.fn(),
      updateStateToValidated: jest.fn(),
    };
    // Fase 2 (T4) — espejo orders/order_shipments tras cada transición.
    mockDualWrite = {
      syncOrder: jest
        .fn()
        .mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'unchanged' }),
    };
    useCase = new ReconcileAmbiguousOrderUseCase(
      mockErpPort,
      mockJournalRepo,
      mockDualWrite as any,
    );
  });

  const sampleOrder = {
    id: 'journal-uuid-1',
    shopifyOrderId: '6190482190',
    salesId: 'SHOPIFY-6190482190',
    state: OrderState.RECONCILING,
    customerDniRuc: '72849102',
    grossTotalPen: '171.00',
    paidAt: new Date('2026-11-08T11:43:00Z'),
  };

  it('debe recuperar el documento y marcar COMPLETED si encuentra el salesId exacto en BSale', async () => {
    mockJournalRepo.findOrderForReconciliation.mockResolvedValueOnce(sampleOrder as any);

    // BSale sí emitió el documento con el salesId exacto antes de cortarse la red
    mockErpPort.searchDocuments.mockResolvedValueOnce([
      {
        id: 89412,
        salesId: 'SHOPIFY-6190482190',
        totalAmount: 171.0,
        client: { code: '72849102' },
        generationDate: 1731066180,
      },
    ]);

    const result = await useCase.execute('6190482190');

    expect(result.outcome).toBe('FOUND_BY_SALES_ID');
    expect(result.bsaleDocumentId).toBe(89412);
    expect(mockJournalRepo.updateStateToCompleted).toHaveBeenCalledWith(
      'journal-uuid-1',
      89412,
    );
  });

  it('debe derivar a REVIEW_REQUIRED si detecta un candidato por huella económica (mismo DNI y monto) sin salesId', async () => {
    mockJournalRepo.findOrderForReconciliation.mockResolvedValueOnce(sampleOrder as any);

    // En BSale no está el salesId, pero hay un documento con el mismo DNI y monto emitido hoy
    mockErpPort.searchDocuments.mockResolvedValueOnce([
      {
        id: 89400,
        salesId: null, // Emitido manual por operador sin salesId
        totalAmount: 171.0,
        client: { code: '72849102' },
        generationDate: Math.floor(sampleOrder.paidAt.getTime() / 1000),
      },
    ]);

    const result = await useCase.execute('6190482190');

    expect(result.outcome).toBe('ECONOMIC_MATCH_REQUIRES_REVIEW');
    expect(result.candidateDocId).toBe(89400);
    expect(mockJournalRepo.updateStateToReviewRequired).toHaveBeenCalledWith(
      'journal-uuid-1',
      'ECONOMIC_CANDIDATE_FOUND',
      expect.objectContaining({ candidateDocId: 89400 }),
    );
  });

  it('debe certificar ausencia verificada y transicionar a VALIDATED si no existe rastro en BSale', async () => {
    mockJournalRepo.findOrderForReconciliation.mockResolvedValueOnce(sampleOrder as any);

    // Ni salesId ni coincidencia económica
    mockErpPort.searchDocuments.mockResolvedValueOnce([]);

    const result = await useCase.execute('6190482190');

    expect(result.outcome).toBe('CONFIRMED_ABSENT_READY_TO_RETRY');
    expect(mockJournalRepo.updateStateToValidated).toHaveBeenCalledWith(
      'journal-uuid-1',
      true, // absenceVerified
    );
  });

  it('el caso de uso de conciliacion no devuelve la orden a VALIDATED cuando la lectura de documentos falla', async () => {
    mockJournalRepo.findOrderForReconciliation.mockResolvedValueOnce(sampleOrder as any);
    mockErpPort.searchDocuments.mockRejectedValueOnce(
      new Error(
        'BSALE_READ_FAILED: GET /documents.json?state=0&limit=50&offset=0 -> BSALE_HTTP_ERROR: 503 Service Unavailable',
      ),
    );

    await expect(useCase.execute('6190482190')).rejects.toThrow('BSALE_READ_FAILED');

    expect(mockJournalRepo.updateStateToValidated).not.toHaveBeenCalled();
    expect(mockJournalRepo.updateStateToCompleted).not.toHaveBeenCalled();
    expect(mockJournalRepo.updateStateToReviewRequired).toHaveBeenCalledWith(
      'journal-uuid-1',
      'BSALE_READ_FAILED',
      expect.objectContaining({
        error: expect.stringContaining('BSALE_READ_FAILED'),
      }),
    );
  });

  it('el caso de uso de conciliacion deriva a REVIEW_REQUIRED y propaga BSALE_SEARCH_TRUNCATED sin habilitar reintento cuando la busqueda se trunca', async () => {
    mockJournalRepo.findOrderForReconciliation.mockResolvedValueOnce(sampleOrder as any);
    mockErpPort.searchDocuments.mockRejectedValueOnce(
      new Error(
        'BSALE_SEARCH_TRUNCATED: GET /documents.json?state=0 alcanzo el tope de 400 paginas sin agotar count',
      ),
    );

    await expect(useCase.execute('6190482190')).rejects.toThrow('BSALE_SEARCH_TRUNCATED');

    expect(mockJournalRepo.updateStateToValidated).not.toHaveBeenCalled();
    expect(mockJournalRepo.updateStateToCompleted).not.toHaveBeenCalled();
    expect(mockJournalRepo.updateStateToReviewRequired).toHaveBeenCalledWith(
      'journal-uuid-1',
      'BSALE_SEARCH_TRUNCATED',
      expect.objectContaining({
        error: expect.stringContaining('BSALE_SEARCH_TRUNCATED'),
      }),
    );
  });

  it('no-regresion SHOPIFY: usa salesId por defecto SHOPIFY-{id} cuando la orden no trae salesId explicito', async () => {
    mockJournalRepo.findOrderForReconciliation.mockResolvedValueOnce({
      ...sampleOrder,
      salesId: null,
    } as any);
    mockErpPort.searchDocuments.mockResolvedValueOnce([
      {
        id: 95001,
        salesId: 'SHOPIFY-6190482190',
        totalAmount: 171.0,
        client: { code: '72849102' },
      },
    ]);

    const result = await useCase.execute('6190482190');

    expect(result.outcome).toBe('FOUND_BY_SALES_ID');
    expect(result.bsaleDocumentId).toBe(95001);
    expect(mockJournalRepo.updateStateToCompleted).toHaveBeenCalledWith('journal-uuid-1', 95001);
    expect(mockJournalRepo.updateStateToValidated).not.toHaveBeenCalled();
  });

  it('persiste bsaleSerialNumber cuando el documento encontrado por salesId incluye serialNumber', async () => {
    mockJournalRepo.findOrderForReconciliation.mockResolvedValueOnce(sampleOrder as any);
    mockErpPort.searchDocuments.mockResolvedValueOnce([
      {
        id: 18205,
        salesId: 'SHOPIFY-6190482190',
        serialNumber: 'TK08-1066',
        totalAmount: 171.0,
        client: { code: '72849102' },
      },
    ]);

    const result = await useCase.execute('6190482190');

    expect(result.outcome).toBe('FOUND_BY_SALES_ID');
    expect(result.bsaleDocumentId).toBe(18205);
    expect(mockJournalRepo.updateStateToCompleted).toHaveBeenCalledWith(
      'journal-uuid-1',
      18205,
      'TK08-1066',
    );
  });

  it('no-regresion SHOPIFY: lanza NotFoundException cuando la orden no existe en el journal sin consultar BSale', async () => {
    mockJournalRepo.findOrderForReconciliation.mockResolvedValueOnce(null);

    await expect(useCase.execute('9999999999')).rejects.toThrow('no encontrada en el journal');
    expect(mockErpPort.searchDocuments).not.toHaveBeenCalled();
    expect(mockJournalRepo.updateStateToValidated).not.toHaveBeenCalled();
    expect(mockDualWrite.syncOrder).not.toHaveBeenCalled();
  });

  it('dual-write: cada transición de estado persistida espeja orders_journal → orders/order_shipments (Fase 2)', async () => {
    mockJournalRepo.findOrderForReconciliation.mockResolvedValue(sampleOrder as any);
    mockErpPort.searchDocuments.mockResolvedValueOnce([
      {
        id: 89412,
        salesId: 'SHOPIFY-6190482190',
        totalAmount: 171.0,
        client: { code: '72849102' },
      },
    ]);

    await useCase.execute('6190482190');

    expect(mockJournalRepo.updateStateToCompleted).toHaveBeenCalledWith(
      'journal-uuid-1',
      89412,
    );
    expect(mockDualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(mockDualWrite.syncOrder).toHaveBeenCalledWith('journal-uuid-1');
  });

  it('dual-write: la derivación a REVIEW_REQUIRED también espeja antes de propagar el error', async () => {
    mockJournalRepo.findOrderForReconciliation.mockResolvedValue(sampleOrder as any);
    mockErpPort.searchDocuments.mockRejectedValueOnce(new Error('BSALE_READ_FAILED: 503'));

    await expect(useCase.execute('6190482190')).rejects.toThrow('BSALE_READ_FAILED');

    expect(mockJournalRepo.updateStateToReviewRequired).toHaveBeenCalled();
    expect(mockDualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(mockDualWrite.syncOrder).toHaveBeenCalledWith('journal-uuid-1');
  });

  it('dual-write: la ausencia verificada que vuelve a VALIDATED también espeja', async () => {
    mockJournalRepo.findOrderForReconciliation.mockResolvedValue(sampleOrder as any);
    mockErpPort.searchDocuments.mockResolvedValueOnce([]);

    await useCase.execute('6190482190');

    expect(mockJournalRepo.updateStateToValidated).toHaveBeenCalledWith('journal-uuid-1', true);
    expect(mockDualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(mockDualWrite.syncOrder).toHaveBeenCalledWith('journal-uuid-1');
  });
});
