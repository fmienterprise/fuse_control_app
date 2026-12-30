import { OrderState } from '@fuse/shared-types';
import {
  SalesBsalePollingScheduler,
  computeNextCronRun,
} from './bsale-polling.scheduler';
import { BsaleErpAdapter, BsaleDocumentSummary } from '../../../shared/adapters/bsale/bsale-erp.adapter';
import { createIngestBsaleHarness } from '../application/use-cases/ingest-bsale-document.harness';

describe('SalesBsalePollingScheduler (T9c — S5 multi-canal)', () => {
  let scheduler: SalesBsalePollingScheduler;
  let mockBsaleErp: { listDocuments: jest.Mock };
  let mockIngestUseCase: { execute: jest.Mock };
  const originalEnv: Record<string, string | undefined> = {
    BSALE_POLL_INTERVAL_MINUTES: process.env.BSALE_POLL_INTERVAL_MINUTES,
    BSALE_POLL_OFFICE_ID: process.env.BSALE_POLL_OFFICE_ID,
    BSALE_POLL_DOCUMENT_TYPE_IDS: process.env.BSALE_POLL_DOCUMENT_TYPE_IDS,
    BSALE_POLL_MIN_DATE: process.env.BSALE_POLL_MIN_DATE,
    BSALE_VOID_SWEEP_BATCH: process.env.BSALE_VOID_SWEEP_BATCH,
  };

  beforeEach(() => {
    delete process.env.BSALE_POLL_INTERVAL_MINUTES;
    delete process.env.BSALE_POLL_OFFICE_ID;
    delete process.env.BSALE_POLL_DOCUMENT_TYPE_IDS;
    delete process.env.BSALE_POLL_MIN_DATE;
    delete process.env.BSALE_VOID_SWEEP_BATCH;

    mockBsaleErp = {
      listDocuments: jest.fn().mockResolvedValue([]),
    };
    mockIngestUseCase = {
      execute: jest.fn(),
    };

    scheduler = new SalesBsalePollingScheduler(
      mockBsaleErp as unknown as BsaleErpAdapter,
      mockIngestUseCase as any,
    );
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('calls listDocuments with Lima Norte officeId=3, relevant documentTypeIds [10, 45, 49, 50, 51], since >= 2026-12-01, and limit=50', async () => {
    await scheduler.pollRecentDocuments();

    expect(mockBsaleErp.listDocuments).toHaveBeenCalledTimes(1);
    const callArg = mockBsaleErp.listDocuments.mock.calls[0][0];
    expect(callArg.officeId).toBe(3);
    expect(callArg.documentTypeIds).toEqual([10, 45, 49, 50, 51]);
    expect(callArg.since).toBeInstanceOf(Date);
    expect(callArg.since.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(callArg.limit).toBe(50);
  });

  it('skips documents from before 2026-12-01 or from other offices', async () => {
    mockBsaleErp.listDocuments.mockResolvedValueOnce([
      {
        id: 103,
        documentTypeId: 45,
        sellerId: 5,
        officeId: 1, // San Borja
        emissionDate: new Date('2026-12-02T14:00:00Z'),
        status: 0,
        total: 305,
        serialNumber: 'TK05-3',
        number: 3,
      },
      {
        id: 18170,
        documentTypeId: 51,
        sellerId: 10,
        officeId: 3,
        emissionDate: new Date('2026-11-29T23:41:00Z'), // before 2026-12-01
        status: 0,
        total: 224.25,
        serialNumber: 'TK09-1091',
        number: 1091,
      },
      {
        id: 18187,
        documentTypeId: 45,
        sellerId: 10,
        officeId: 3,
        emissionDate: new Date('2026-12-01T18:57:44Z'),
        status: 0,
        total: 224.25,
        serialNumber: 'TK05-1977',
        number: 1977,
      },
    ]);
    mockIngestUseCase.execute.mockResolvedValueOnce({
      success: true,
      salesId: 'journal-18187',
      isDuplicate: false,
      channel: 'REDES',
    });

    const summary = await scheduler.pollRecentDocuments();

    expect(mockIngestUseCase.execute).toHaveBeenCalledTimes(1);
    expect(mockIngestUseCase.execute).toHaveBeenCalledWith({ bsaleDocumentId: 18187 });
    expect(summary).toEqual({
      totalFetched: 1,
      created: 1,
      duplicates: 0,
      errors: 0,
    });
  });

  it('ingests new documents and skips/counts duplicates via ingestBsaleDocumentUseCase', async () => {
    const docs: BsaleDocumentSummary[] = [
      {
        id: 95001,
        documentTypeId: 50,
        sellerId: 8,
        officeId: 3,
        emissionDate: new Date('2026-12-02T14:00:00Z'),
        status: 0,
        total: 120.5,
        serialNumber: 'B001-0006235',
        number: 6235,
      },
      {
        id: 95002,
        documentTypeId: 51,
        sellerId: 10,
        officeId: 3,
        emissionDate: new Date('2026-12-02T14:05:00Z'),
        status: 0,
        total: 85.0,
        serialNumber: 'B001-0006236',
        number: 6236,
      },
    ];
    mockBsaleErp.listDocuments.mockResolvedValueOnce(docs);
    mockIngestUseCase.execute
      .mockResolvedValueOnce({
        success: true,
        salesId: 'journal-1',
        isDuplicate: false,
        channel: 'WEB',
      })
      .mockResolvedValueOnce({
        success: true,
        salesId: 'journal-2',
        isDuplicate: true,
        channel: 'REDES',
      });

    const summary = await scheduler.pollRecentDocuments();

    expect(mockIngestUseCase.execute).toHaveBeenCalledTimes(2);
    expect(mockIngestUseCase.execute).toHaveBeenNthCalledWith(1, { bsaleDocumentId: 95001 });
    expect(mockIngestUseCase.execute).toHaveBeenNthCalledWith(2, { bsaleDocumentId: 95002 });
    expect(summary).toEqual({
      totalFetched: 2,
      created: 1,
      duplicates: 1,
      errors: 0,
    });
  });

  it('is fault-tolerant: an error on one document does not halt the rest of the batch', async () => {
    const docs: BsaleDocumentSummary[] = [
      {
        id: 96001,
        documentTypeId: 45,
        sellerId: 10,
        officeId: 3,
        emissionDate: new Date('2026-12-02T15:00:00Z'),
        status: 0,
        total: 50,
        serialNumber: 'B001-0007001',
        number: 7001,
      },
      {
        id: 96002,
        documentTypeId: 51,
        sellerId: 7,
        officeId: 3,
        emissionDate: new Date('2026-12-02T15:02:00Z'),
        status: 0,
        total: 75,
        serialNumber: 'B001-0007002',
        number: 7002,
      },
    ];
    mockBsaleErp.listDocuments.mockResolvedValueOnce(docs);
    mockIngestUseCase.execute
      .mockRejectedValueOnce(new Error('BSALE_READ_FAILED: timeout'))
      .mockResolvedValueOnce({
        success: true,
        salesId: 'journal-7002',
        isDuplicate: false,
        channel: 'TIENDA',
      });

    const summary = await scheduler.pollRecentDocuments();

    expect(mockIngestUseCase.execute).toHaveBeenCalledTimes(2);
    expect(mockIngestUseCase.execute).toHaveBeenNthCalledWith(2, { bsaleDocumentId: 96002 });
    expect(summary).toEqual({
      totalFetched: 2,
      created: 1,
      duplicates: 0,
      errors: 1,
    });
  });

  it('advances lastSync in memory on clean runs and keeps previous lastSync when errors occur', async () => {
    mockBsaleErp.listDocuments.mockResolvedValueOnce([]);

    await scheduler.pollRecentDocuments();
    const firstSince: Date = mockBsaleErp.listDocuments.mock.calls[0][0].since;
    const syncedAt = scheduler.getLastSync();
    expect(syncedAt).toBeInstanceOf(Date);
    expect(syncedAt!.getTime()).toBeGreaterThanOrEqual(firstSince.getTime());

    mockBsaleErp.listDocuments.mockResolvedValueOnce([
      {
        id: 97001,
        documentTypeId: 50,
        sellerId: 8,
        officeId: 3,
        emissionDate: new Date(),
        status: 0,
        total: 100,
        serialNumber: null,
        number: 1,
      },
    ]);
    mockIngestUseCase.execute.mockRejectedValueOnce(new Error('transient error'));

    await scheduler.pollRecentDocuments();
    const secondSince: Date = mockBsaleErp.listDocuments.mock.calls[1][0].since;
    expect(secondSince.getTime()).toBe(syncedAt!.getTime());
    expect(scheduler.getLastSync()?.getTime()).toBe(syncedAt!.getTime());
  });

  it('honors BSALE_POLL_INTERVAL_MINUTES when throttling handleCron ticks', async () => {
    process.env.BSALE_POLL_INTERVAL_MINUTES = '15';
    const customScheduler = new SalesBsalePollingScheduler(
      mockBsaleErp as unknown as BsaleErpAdapter,
      mockIngestUseCase as any,
    );

    await customScheduler.handleCron();
    expect(mockBsaleErp.listDocuments).toHaveBeenCalledTimes(1);

    // Immediate second cron tick before 15 minutes have elapsed should skip polling
    await customScheduler.handleCron();
    expect(mockBsaleErp.listDocuments).toHaveBeenCalledTimes(1);
  });

  describe('BsaleErpAdapter.listDocuments contract', () => {
    it('queries GET /documents.json per documenttypeid with officeid, emissiondaterange, limit, offset, and expand and maps BsaleDocumentSummary[]', async () => {
      const mockHttp = {
        get: jest.fn().mockImplementation(async (path: string) => {
          if (path.includes('documenttypeid=51')) {
            return {
              items: [
                {
                  id: 88001,
                  document_type_id: 51,
                  sellers: [{ id: 10 }],
                  office_id: 3,
                  emission_date: 1796169600,
                  state: 0,
                  total_amount: 149.9,
                  serial_number: 'TK09-0000123',
                  number: 123,
                },
              ],
              count: 1,
            };
          }
          if (path.includes('documenttypeid=49')) {
            return {
              items: [
                {
                  id: 88002,
                  documentType: { id: 49 },
                  seller: { id: 8 },
                  office: { id: 3 },
                  emissionDate: 1796173200,
                  state: 1,
                  totalAmount: '89.50',
                  serialNumber: 'TK07-0000456',
                  number: '456',
                },
              ],
              count: 1,
            };
          }
          return { items: [], count: 0 };
        }),
        post: jest.fn(),
      };

      const adapter = new BsaleErpAdapter(mockHttp);
      const since = new Date('2026-12-01T00:00:00.000Z');
      // La ventana retrocede un día UTC extra: el emissionDate de BSale es
      // medianoche UTC del día de Lima; las ventas 19:00–23:59 PET llevan el
      // emissionDate del día anterior al generationDate (bug TK09-1095).
      const sinceSeconds = Math.floor(since.getTime() / 1000) - 86400;

      const summaries = await adapter.listDocuments({
        officeId: 3,
        documentTypeIds: [10, 45, 49, 50, 51],
        since,
        limit: 50,
      });

      expect(mockHttp.get).toHaveBeenCalledTimes(5);
      const firstUrl: string = mockHttp.get.mock.calls[0][0];
      expect(firstUrl).toContain(`/documents.json?officeid=3&documenttypeid=10&emissiondaterange=[${sinceSeconds},`);
      expect(firstUrl).toContain('&limit=50&offset=0&expand=[details,payments,attributes,client,sellers,office,documentType]');

      expect(summaries).toEqual([
        {
          id: 88002,
          documentTypeId: 49,
          sellerId: 8,
          officeId: 3,
          emissionDate: new Date(1796173200 * 1000),
          status: 1,
          total: 89.5,
          serialNumber: 'TK07-0000456',
          number: 456,
        },
        {
          id: 88001,
          documentTypeId: 51,
          sellerId: 10,
          officeId: 3,
          emissionDate: new Date(1796169600 * 1000),
          status: 0,
          total: 149.9,
          serialNumber: 'TK09-0000123',
          number: 123,
        },
      ]);
    });
  });

  describe('void sweep', () => {
    it('re-ingests open emitted documents so late BSale voids reach FUSE', async () => {
      const prisma = {
        $queryRaw: jest.fn().mockResolvedValue([{ bsaleDocumentId: 18076 }, { bsaleDocumentId: 18077 }]),
      };
      mockIngestUseCase.execute.mockResolvedValue({ success: true, salesId: 'x', isDuplicate: true });
      const sweeper = new SalesBsalePollingScheduler(
        mockBsaleErp as unknown as BsaleErpAdapter,
        mockIngestUseCase as any,
        prisma as any,
      );
      const result = await sweeper.sweepOpenDocumentsForVoids();
      expect(result).toEqual({ checked: 2, errors: 0 });
      expect(mockIngestUseCase.execute).toHaveBeenCalledWith({ bsaleDocumentId: 18076 });
      expect(mockIngestUseCase.execute).toHaveBeenCalledWith({ bsaleDocumentId: 18077 });
    });

    it('does nothing without prisma and counts per-document errors', async () => {
      expect(await scheduler.sweepOpenDocumentsForVoids()).toEqual({ checked: 0, errors: 0 });
      const prisma = { $queryRaw: jest.fn().mockResolvedValue([{ bsaleDocumentId: 1 }, { bsaleDocumentId: 2 }]) };
      mockIngestUseCase.execute.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({ success: true });
      const sweeper = new SalesBsalePollingScheduler(mockBsaleErp as any, mockIngestUseCase as any, prisma as any);
      expect(await sweeper.sweepOpenDocumentsForVoids()).toEqual({ checked: 1, errors: 1 });
    });

    /**
     * R2.15 — paginación keyset del barrido de anulaciones. El set elegible
     * ENCOGECE a mitad de ciclo (una orden que pasa a DISPATCHED sale del
     * NOT EXISTS): con OFFSET una fila que se vuelve excluida hace saltar a
     * las demás y algunos documentos abiertos NUNCA se barren. Con keyset
     * (`WHERE "bsaleDocumentId" > lastId … LIMIT`) cada id elegible se
     * visita exactamente una vez por ciclo y el ciclo reinicia al completarse.
     */
    it('keyset: una fila que se vuelve excluida a mitad de ciclo no hace saltar a las demás (cada id elegible se visita exactamente una vez por ciclo)', async () => {
      process.env.BSALE_VOID_SWEEP_BATCH = '2';
      // Set elegible simulado: al visitar el 12 su orden pasa a DISPATCHED y
      // la fila sale del conjunto (misma dinámica que el NOT EXISTS real).
      const eligible = [11, 12, 13, 14, 15];
      const visited: number[] = [];
      const sweepSql: string[] = [];
      const prisma = {
        $queryRaw: jest.fn(async (strings: TemplateStringsArray, ...values: any[]) => {
          const sql = strings.join('?');
          sweepSql.push(sql);
          const limit = Number(values[values.length - 1]);
          const ids = [...eligible].sort((a, b) => a - b);
          if (sql.includes('OFFSET')) {
            // Semántica OFFSET legada (solo para observar el fallo del RED).
            const offset = Number(values[0]);
            return ids
              .slice(offset, offset + limit)
              .map((bsaleDocumentId) => ({ bsaleDocumentId }));
          }
          // Semántica keyset: ids > lastId, orden ASC, LIMIT batch.
          const lastId = Number(values[0]);
          return ids
            .filter((id) => id > lastId)
            .slice(0, limit)
            .map((bsaleDocumentId) => ({ bsaleDocumentId }));
        }),
      };
      mockIngestUseCase.execute.mockImplementation(async ({ bsaleDocumentId }: any) => {
        visited.push(bsaleDocumentId);
        if (bsaleDocumentId === 12) {
          eligible.splice(eligible.indexOf(12), 1);
        }
        return { success: true, salesId: `j-${bsaleDocumentId}`, isDuplicate: true };
      });
      const sweeper = new SalesBsalePollingScheduler(
        mockBsaleErp as unknown as BsaleErpAdapter,
        mockIngestUseCase as any,
        prisma as any,
      );

      await sweeper.sweepOpenDocumentsForVoids(); // página 1: [11, 12]
      await sweeper.sweepOpenDocumentsForVoids(); // 12 salió del set: keyset → [13, 14]
      await sweeper.sweepOpenDocumentsForVoids(); // [15] → ciclo completo

      // Sin saltos ni duplicados dentro del ciclo: el 13 NO puede perderse
      // porque el 12 desapareció del conjunto a mitad de ciclo.
      expect(visited).toEqual([11, 12, 13, 14, 15]);
      // La consulta pagina con keyset, nunca con OFFSET.
      expect(sweepSql.every((sql) => !sql.includes('OFFSET'))).toBe(true);
      expect(sweepSql[1]).toContain('"bsaleDocumentId" >');

      // Ciclo completado → reinicia desde el inicio del set elegible.
      await sweeper.sweepOpenDocumentsForVoids();
      expect(visited).toEqual([11, 12, 13, 14, 15, 11, 13]);
    });
  });

  describe('T36 (S32-API) — computeNextCronRun & getCronStatus', () => {
    it('computes accurate intervalMs and nextRunAt for minute, second, and 6-field step cron expressions', () => {
      const base = new Date('2026-12-05T14:07:23.450Z');

      expect(computeNextCronRun('*/5 * * * *', base)).toEqual({
        intervalMs: 5 * 60_000,
        nextRunAt: '2026-12-05T14:10:00.000Z',
      });

      expect(computeNextCronRun('0 */10 * * * *', base)).toEqual({
        intervalMs: 10 * 60_000,
        nextRunAt: '2026-12-05T14:10:00.000Z',
      });

      expect(computeNextCronRun('*/15 * * * * *', base)).toEqual({
        intervalMs: 15_000,
        nextRunAt: '2026-12-05T14:07:30.000Z',
      });

      // Exact boundary should advance to the NEXT interval, never now itself
      const exactBoundary = new Date('2026-12-05T14:10:00.000Z');
      expect(computeNextCronRun('*/5 * * * *', exactBoundary)).toEqual({
        intervalMs: 5 * 60_000,
        nextRunAt: '2026-12-05T14:15:00.000Z',
      });
    });

    it('getCronStatus tracks lastRunAt after scheduled poll and returns cronExpression, intervalMs, nextRunAt, serverTime', async () => {
      const fixedNow = new Date('2026-12-05T14:03:10.000Z');
      expect(scheduler.getCronStatus(fixedNow)).toEqual({
        cronExpression: '*/5 * * * *',
        intervalMs: 5 * 60_000,
        lastRunAt: null,
        nextRunAt: '2026-12-05T14:05:00.000Z',
        serverTime: '2026-12-05T14:03:10.000Z',
      });

      await scheduler.handleCron();

      const afterRun = scheduler.getCronStatus(new Date('2026-12-05T14:03:11.000Z'));
      expect(afterRun.lastRunAt).not.toBeNull();
      expect(Number.isNaN(new Date(afterRun.lastRunAt!).getTime())).toBe(false);
      expect(afterRun.cronExpression).toBe('*/5 * * * *');
      expect(afterRun.intervalMs).toBe(300_000);
      expect(afterRun.nextRunAt).toBe('2026-12-05T14:05:00.000Z');
    });
  });

  describe('T51 (S1) — void delta: consulta directa de anulaciones recientes por tick', () => {
    const activeJournalRow = (overrides: Record<string, any> = {}) => ({
      id: 'journal-delta-1',
      orderNumber: '#1900',
      salesId: 'SHOPIFY-1900',
      channel: 'WEB',
      state: OrderState.COMPLETED,
      errorCode: null,
      bsaleDocumentId: 18076,
      bsaleSerialNumber: 'TK07-1025',
      documentTypeId: 49,
      ...overrides,
    });

    /**
     * Hilo completo tick → cruce → ingesta REAL (mismo IngestBsaleDocumentUseCase
     * de producción, con repo/auditoría simulados): el CAS del repo aplica la
     * transición sobre el fixture, de modo que «el void se reflejó» se observa
     * en la fila, no en un conteo de llamadas.
     */
    const wireDelta = (
      journalRow: any,
      bsaleHttp: { listRecentVoidedDocuments: jest.Mock; listRecentReturns: jest.Mock },
    ) => {
      const harness = createIngestBsaleHarness();
      harness.mockRepo.findByBsaleDocumentId.mockImplementation(
        async (docId: number, docTypeId: number) =>
          docId === journalRow.bsaleDocumentId && docTypeId === journalRow.documentTypeId
            ? { ...journalRow }
            : null,
      );
      harness.mockRepo.transitionToBsaleVoided.mockImplementation(async (snapshot, patch) => {
        const matches =
          snapshot.state === journalRow.state &&
          (snapshot.errorCode ?? null) === (journalRow.errorCode ?? null) &&
          snapshot.salesId === journalRow.salesId &&
          snapshot.bsaleDocumentId === journalRow.bsaleDocumentId &&
          snapshot.bsaleSerialNumber === journalRow.bsaleSerialNumber &&
          snapshot.documentTypeId === journalRow.documentTypeId;
        if (!matches) return false;
        Object.assign(journalRow, { state: OrderState.FAILED, errorCode: 'BSALE_VOIDED' }, patch ?? {});
        return true;
      });

      const crossSql: string[] = [];
      const crossIdsSeen: number[] = [];
      const prisma = {
        $queryRaw: jest.fn(async (strings: TemplateStringsArray, ...values: any[]) => {
          const sql = strings.join('?');
          // Barrido (safety net): sin filas elegibles en estos tests.
          if (sql.includes('"bsaleDocumentId" >')) return [];
          // Cruce del delta: siempre devuelve la fila (así la segunda corrida
          // prueba la idempotencia EN la ruta de transición, no en el SQL).
          if (sql.includes('"documentTypeId" IS NOT NULL')) {
            crossSql.push(sql);
            const scope = values.find(
              (v: any) => v && typeof v === 'object' && Array.isArray(v.values),
            );
            if (scope) crossIdsSeen.push(...scope.values.map((v: unknown) => Number(v)));
            return [
              {
                bsaleDocumentId: journalRow.bsaleDocumentId,
                documentTypeId: journalRow.documentTypeId,
              },
            ];
          }
          return [];
        }),
      };

      const scheduler = new SalesBsalePollingScheduler(
        mockBsaleErp as unknown as BsaleErpAdapter,
        harness.useCase as any,
        prisma as any,
        bsaleHttp as any,
      );
      return { scheduler, harness, crossSql, crossIdsSeen };
    };

    it('el tick (handleCron) refleja una anulación state=1 reciente en la MISMA corrida: poll + barrido + delta', async () => {
      const journalRow = activeJournalRow();
      const bsaleHttp = {
        listRecentVoidedDocuments: jest.fn().mockResolvedValue([{ id: 18076 }]),
        listRecentReturns: jest.fn().mockResolvedValue([]),
      };
      const { scheduler, harness, crossSql, crossIdsSeen } = wireDelta(journalRow, bsaleHttp);

      await scheduler.handleCron();

      expect(bsaleHttp.listRecentVoidedDocuments).toHaveBeenCalledTimes(1);
      expect(bsaleHttp.listRecentReturns).toHaveBeenCalledTimes(1);
      expect(crossIdsSeen).toEqual([18076]);
      // La red de seguridad del barrido se conserva en el cruce: mismos
      // predicados de elegibilidad (sin anuladas, sin despachadas).
      expect(crossSql[0]).toContain('"bsaleDocumentId" IN (');
      expect(crossSql[0]).toContain(`NOT (state = 'FAILED' AND "errorCode" = 'BSALE_VOIDED')`);
      expect(crossSql[0]).toContain(`'DISPATCHED'`);
      // RED observado: el tick NO reflejaba la anulación (journal seguía COMPLETED).
      expect(journalRow.state).toBe(OrderState.FAILED);
      expect(journalRow.errorCode).toBe('BSALE_VOIDED');
      expect(harness.mockAudit.write).toHaveBeenCalledTimes(1);
      expect(harness.mockAudit.write.mock.calls[0][0]).toMatchObject({
        actionCode: 'SALE_DOCUMENT_VOIDED',
        targetRef: 'journal-delta-1',
        payloadDiff: { state: OrderState.FAILED, errorCode: 'BSALE_VOIDED' },
      });
    });

    it('el tick refleja una Nota de Crédito reciente cuyo reference_document apunta a una orden activa (el ojo ciego state:0)', async () => {
      const journalRow = activeJournalRow({
        bsaleDocumentId: 18077,
        bsaleSerialNumber: 'TK05-1977',
        documentTypeId: 50,
      });
      const bsaleHttp = {
        listRecentVoidedDocuments: jest.fn().mockResolvedValue([]),
        listRecentReturns: jest.fn().mockResolvedValue([{ referenceDocumentId: 18077 }]),
      };
      const { scheduler, harness, crossIdsSeen } = wireDelta(journalRow, bsaleHttp);

      await scheduler.handleCron();

      expect(bsaleHttp.listRecentReturns).toHaveBeenCalledTimes(1);
      expect(crossIdsSeen).toEqual([18077]);
      // RED observado: la NC deja el documento original en state:0, así que ni
      // el poller ni el barrido lo veían — el journal seguía COMPLETED.
      expect(journalRow.state).toBe(OrderState.FAILED);
      expect(journalRow.errorCode).toBe('BSALE_VOIDED');
      expect(harness.mockAudit.write).toHaveBeenCalledTimes(1);
      expect(harness.mockAudit.write.mock.calls[0][0]).toMatchObject({
        actionCode: 'SALE_DOCUMENT_VOIDED',
        payloadDiff: { state: OrderState.FAILED, errorCode: 'BSALE_VOIDED' },
      });
    });

    it('idempotencia: correr el delta dos veces aplica UNA sola transición y UNA sola auditoría', async () => {
      const journalRow = activeJournalRow();
      const bsaleHttp = {
        listRecentVoidedDocuments: jest.fn().mockResolvedValue([{ id: 18076 }]),
        listRecentReturns: jest.fn().mockResolvedValue([]),
      };
      const { scheduler, harness } = wireDelta(journalRow, bsaleHttp);

      await scheduler.runVoidDelta();
      await scheduler.runVoidDelta();

      expect(bsaleHttp.listRecentVoidedDocuments).toHaveBeenCalledTimes(2);
      // La segunda corrida vuelve a cruzar la misma fila: la ruta de
      // transición existente la descarta (alreadyVoided) sin duplicar nada.
      expect(harness.mockRepo.transitionToBsaleVoided).toHaveBeenCalledTimes(1);
      expect(harness.mockAudit.write).toHaveBeenCalledTimes(1);
      expect(journalRow.state).toBe(OrderState.FAILED);
      expect(journalRow.errorCode).toBe('BSALE_VOIDED');
    });

    it('un fallo leyendo documents no impide procesar las NC del mismo tick (errores contados)', async () => {
      const journalRow = activeJournalRow();
      const bsaleHttp = {
        listRecentVoidedDocuments: jest.fn().mockRejectedValue(new Error('BSALE_HTTP_ERROR: 503')),
        listRecentReturns: jest.fn().mockResolvedValue([{ referenceDocumentId: 18076 }]),
      };
      const { scheduler, harness } = wireDelta(journalRow, bsaleHttp);

      const result = await scheduler.runVoidDelta();

      expect(result).toEqual({ voidedDocuments: 0, voidedReturns: 1, errors: 1 });
      expect(journalRow.state).toBe(OrderState.FAILED);
      expect(harness.mockAudit.write).toHaveBeenCalledTimes(1);
    });

    it('sin prisma no hace llamadas HTTP ni transiciones (mismo patrón que el barrido)', async () => {
      const bsaleHttp = {
        listRecentVoidedDocuments: jest.fn(),
        listRecentReturns: jest.fn(),
      };
      const bare = new SalesBsalePollingScheduler(
        mockBsaleErp as unknown as BsaleErpAdapter,
        mockIngestUseCase as any,
        undefined,
        bsaleHttp as any,
      );

      expect(await bare.runVoidDelta()).toEqual({
        voidedDocuments: 0,
        voidedReturns: 0,
        errors: 0,
      });
      expect(bsaleHttp.listRecentVoidedDocuments).not.toHaveBeenCalled();
      expect(bsaleHttp.listRecentReturns).not.toHaveBeenCalled();
      expect(mockIngestUseCase.execute).not.toHaveBeenCalled();
    });
  });
});
