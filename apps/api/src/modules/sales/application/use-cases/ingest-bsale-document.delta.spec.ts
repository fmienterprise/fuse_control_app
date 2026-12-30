import { OrderState } from '@fuse/shared-types';
import { createIngestBsaleHarness } from './ingest-bsale-document.harness';

/**
 * T51 (S1) — `applyVoidTransition`: la entrada del delta de anulaciones
 * (documents state=1 + Notas de Crédito). NO relee el documento en BSale:
 * aplica la transición BSALE_VOIDED conocida por la señal externa a través de
 * la MISMA ruta que `execute` usa hoy (`synchronizeExistingOrder` → CAS
 * winner-only `transitionToBsaleVoided` + auditoría `SALE_DOCUMENT_VOIDED`),
 * con sus invariantes intactas: idempotencia, «active reads never resurrect
 * FAILED» y «solo el ganador audita».
 */
describe('IngestBsaleDocumentUseCase.applyVoidTransition (T51 — delta de anulaciones)', () => {
  let useCase: any;
  let mockRepo: any;
  let mockAudit: any;

  const activeRow = (overrides: Record<string, any> = {}) => ({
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

  beforeEach(() => {
    ({ useCase, mockRepo, mockAudit } = createIngestBsaleHarness());
  });

  it('aplica la transición BSALE_VOIDED por la ruta existente (CAS winner-only + auditoría) y reporta applied', async () => {
    mockRepo.findByBsaleDocumentId.mockResolvedValueOnce(activeRow());
    mockRepo.transitionToBsaleVoided.mockResolvedValueOnce(true);

    const result = await useCase.applyVoidTransition({
      bsaleDocumentId: 18076,
      documentTypeId: 49,
    });

    expect(mockRepo.findByBsaleDocumentId).toHaveBeenCalledWith(18076, 49);
    expect(mockRepo.transitionToBsaleVoided).toHaveBeenCalledWith(
      {
        orderId: 'journal-1730',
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
    expect(result).toEqual({ applied: true, salesId: 'journal-1730' });
    expect(mockAudit.write).toHaveBeenCalledTimes(1);
    expect(mockAudit.write.mock.calls[0][0]).toMatchObject({
      userId: null,
      actorRole: 'Sistema',
      actionCode: 'SALE_DOCUMENT_VOIDED',
      targetRef: 'journal-1730',
      payloadDiff: {
        previousState: OrderState.COMPLETED,
        previousErrorCode: null,
        state: OrderState.FAILED,
        errorCode: 'BSALE_VOIDED',
        bsaleDocumentId: 18076,
        bsaleSerialNumber: 'TK07-1025',
        documentTypeId: 49,
      },
    });
    expect(mockAudit.write.mock.calls[0][0].payloadDiff.text).toContain('anulada');
  });

  it('es idempotente y nunca resurrect: una fila ya FAILED+BSALE_VOIDED no escribe ni audita (applied=false)', async () => {
    mockRepo.findByBsaleDocumentId.mockResolvedValueOnce(
      activeRow({ state: OrderState.FAILED, errorCode: 'BSALE_VOIDED' }),
    );

    const result = await useCase.applyVoidTransition({
      bsaleDocumentId: 18076,
      documentTypeId: 49,
    });

    expect(result).toEqual({ applied: false, salesId: 'journal-1730' });
    expect(mockRepo.transitionToBsaleVoided).not.toHaveBeenCalled();
    expect(mockRepo.saveState).not.toHaveBeenCalled();
    expect(mockRepo.createOrderWithLines).not.toHaveBeenCalled();
    expect(mockAudit.write).not.toHaveBeenCalled();
  });

  it('solo el ganador del CAS audita: carrera perdida → transición intentada, cero auditoría', async () => {
    mockRepo.findByBsaleDocumentId.mockResolvedValueOnce(activeRow());
    mockRepo.transitionToBsaleVoided.mockResolvedValueOnce(false);

    const result = await useCase.applyVoidTransition({
      bsaleDocumentId: 18076,
      documentTypeId: 49,
    });

    expect(mockRepo.transitionToBsaleVoided).toHaveBeenCalledTimes(1);
    expect(mockAudit.write).not.toHaveBeenCalled();
    expect(result).toEqual({ applied: true, salesId: 'journal-1730' });
  });

  it('no-op sin fila en el journal (señal huérfana): applied=false y cero escrituras', async () => {
    mockRepo.findByBsaleDocumentId.mockResolvedValueOnce(null);

    const result = await useCase.applyVoidTransition({
      bsaleDocumentId: 404404,
      documentTypeId: 49,
    });

    expect(result).toEqual({ applied: false, salesId: null });
    expect(mockRepo.transitionToBsaleVoided).not.toHaveBeenCalled();
    expect(mockRepo.saveState).not.toHaveBeenCalled();
    expect(mockRepo.createOrderWithLines).not.toHaveBeenCalled();
    expect(mockAudit.write).not.toHaveBeenCalled();
  });

  it.each([Number.NaN, 0, -1, undefined as any])(
    'rechaza bsaleDocumentId inválido %p sin tocar el journal',
    async (badId) => {
      await expect(
        useCase.applyVoidTransition({ bsaleDocumentId: badId, documentTypeId: 49 }),
      ).rejects.toThrow('INVALID_BSALE_DOCUMENT_ID');
      expect(mockRepo.findByBsaleDocumentId).not.toHaveBeenCalled();
      expect(mockRepo.transitionToBsaleVoided).not.toHaveBeenCalled();
      expect(mockAudit.write).not.toHaveBeenCalled();
    },
  );

  it.each([Number.NaN, 0, null as any])(
    'rechaza documentTypeId inválido %p sin tocar el journal',
    async (badType) => {
      await expect(
        useCase.applyVoidTransition({ bsaleDocumentId: 18076, documentTypeId: badType }),
      ).rejects.toThrow('INVALID_BSALE_DOCUMENT_TYPE_ID');
      expect(mockRepo.findByBsaleDocumentId).not.toHaveBeenCalled();
      expect(mockRepo.transitionToBsaleVoided).not.toHaveBeenCalled();
    },
  );
});
