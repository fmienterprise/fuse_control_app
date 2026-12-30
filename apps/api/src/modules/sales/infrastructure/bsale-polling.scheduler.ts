import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { BsaleErpAdapter } from '../../../shared/adapters/bsale/bsale-erp.adapter';
import {
  BsaleVoidDeltaClient,
  DefaultBsaleHttpClient,
} from '../../../shared/adapters/bsale/bsale-http.client';
import { ERP_PORT } from '../../../shared/ports/erp.port';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';

export const BSALE_DOCUMENT_INGESTION_USE_CASE = Symbol('BSALE_DOCUMENT_INGESTION_USE_CASE');

export interface IBsaleDocumentIngestionUseCase {
  execute(payload: { bsaleDocumentId: number }): Promise<{
    success: boolean;
    salesId: string;
    isDuplicate: boolean;
    channel?: 'WEB' | 'REDES' | 'TIENDA';
  }>;
  /**
   * T51 — delta de anulaciones: aplica la transición BSALE_VOIDED ya
   * conocida por una señal externa (documents state=1 / Nota de Crédito)
   * sin re-leer el documento en BSale.
   */
  applyVoidTransition(payload: {
    bsaleDocumentId: number;
    documentTypeId: number;
  }): Promise<{ applied: boolean; salesId: string | null }>;
}

export interface BsalePollingRunSummary {
  totalFetched: number;
  created: number;
  duplicates: number;
  errors: number;
}

const DEFAULT_OFFICE_ID = 3; // Lima Norte
const DEFAULT_DOCUMENT_TYPE_IDS = [10, 45, 49, 50, 51];
const DEFAULT_POLL_LIMIT = 50;
const DEFAULT_VOID_SWEEP_BATCH = 25;
const DEFAULT_POLL_INTERVAL_MINUTES = 5;
const DEFAULT_MIN_POLL_DATE = '2026-12-01T00:00:00.000Z';
/** T51 — ventana (horas) y límite de página de la consulta directa de
 * anulaciones por tick (2 HTTP: documents state=1 + returns.json). */
const VOID_DELTA_WINDOW_HOURS = 48;
const VOID_DELTA_PAGE_LIMIT = 100;

function resolveMinPollDate(): Date {
  const raw = process.env.BSALE_POLL_MIN_DATE?.trim();
  if (raw) {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return new Date(DEFAULT_MIN_POLL_DATE);
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseDocumentTypeIds(raw: string | undefined): number[] {
  if (!raw || !raw.trim()) return [...DEFAULT_DOCUMENT_TYPE_IDS];
  const parsed = raw
    .split(',')
    .map((part) => Number.parseInt(part.trim(), 10))
    .filter((id) => Number.isFinite(id) && id > 0);
  return parsed.length > 0 ? parsed : [...DEFAULT_DOCUMENT_TYPE_IDS];
}

export function resolveBsaleCronExpressionFromEnv(): string {
  const minutes = parsePositiveInt(
    process.env.BSALE_POLL_INTERVAL_MINUTES,
    DEFAULT_POLL_INTERVAL_MINUTES,
  );
  if (minutes >= 60) {
    return '0 * * * *';
  }
  return `*/${minutes} * * * *`;
}

/**
 * T36 (S32-API) — Pure helper computing intervalMs and the next scheduled
 * run timestamp for standard minute/second step cron expressions.
 */
export function computeNextCronRun(
  cronExpression: string,
  now: Date = new Date(),
): { intervalMs: number; nextRunAt: string } {
  const parts = String(cronExpression ?? '').trim().split(/\s+/);
  const nowMs = now.getTime();

  const nextAlignedMinute = (step: number): string => {
    if (step >= 60) {
      const next = new Date(nowMs);
      next.setMinutes(0, 0, 0);
      if (next.getTime() <= nowMs) next.setHours(next.getHours() + 1);
      return next.toISOString();
    }
    let t = Math.floor(nowMs / 60_000) * 60_000 + 60_000;
    for (let i = 0; i < 60; i += 1) {
      if (new Date(t).getMinutes() % step === 0) {
        return new Date(t).toISOString();
      }
      t += 60_000;
    }
    return new Date(Math.floor(nowMs / 60_000) * 60_000 + step * 60_000).toISOString();
  };

  if (parts.length === 6) {
    const [secExpr, minExpr, hourExpr] = parts;
    const secStepMatch = /^\*\/(\d+)$/.exec(secExpr);
    if (secStepMatch) {
      const step = Math.max(1, Number.parseInt(secStepMatch[1], 10));
      const intervalMs = step * 1_000;
      let t = Math.floor(nowMs / 1_000) * 1_000 + 1_000;
      for (let i = 0; i < 60; i += 1) {
        if (new Date(t).getSeconds() % step === 0) {
          return { intervalMs, nextRunAt: new Date(t).toISOString() };
        }
        t += 1_000;
      }
      return { intervalMs, nextRunAt: new Date(t).toISOString() };
    }
    const minStepMatch = /^\*\/(\d+)$/.exec(minExpr);
    if (secExpr === '0' && minStepMatch) {
      const step = Math.max(1, Number.parseInt(minStepMatch[1], 10));
      const intervalMs = step >= 60 ? 3_600_000 : step * 60_000;
      return { intervalMs, nextRunAt: nextAlignedMinute(step) };
    }
    if (secExpr === '0' && minExpr === '0' && hourExpr === '*') {
      return { intervalMs: 3_600_000, nextRunAt: nextAlignedMinute(60) };
    }
  } else if (parts.length === 5) {
    const [minExpr, hourExpr] = parts;
    const minStepMatch = /^\*\/(\d+)$/.exec(minExpr);
    if (minStepMatch) {
      const step = Math.max(1, Number.parseInt(minStepMatch[1], 10));
      const intervalMs = step >= 60 ? 3_600_000 : step * 60_000;
      return { intervalMs, nextRunAt: nextAlignedMinute(step) };
    }
    if (minExpr === '0' && hourExpr === '*') {
      return { intervalMs: 3_600_000, nextRunAt: nextAlignedMinute(60) };
    }
  }

  const fallbackIntervalMs = DEFAULT_POLL_INTERVAL_MINUTES * 60_000;
  return {
    intervalMs: fallbackIntervalMs,
    nextRunAt: nextAlignedMinute(DEFAULT_POLL_INTERVAL_MINUTES),
  };
}

/**
 * T9c — Scheduler de polling multi-canal contra BSale (S5).
 * Consulta periódicamente documentos emitidos/actualizados en la sucursal Lima Norte
 * (officeId=3) para los tipos relevantes y delega su ingesta idempotente en
 * `IngestBsaleDocumentUseCase`.
 */
@Injectable()
export class SalesBsalePollingScheduler {
  private readonly logger = new Logger(SalesBsalePollingScheduler.name);
  private readonly bsaleErp: BsaleErpAdapter;
  private readonly bsaleHttp: BsaleVoidDeltaClient;
  private isPolling = false;
  private lastSync: Date | null = null;
  private lastRunAt: Date | null = null;
  private lastCronTriggeredAt = 0;
  private isSweeping = false;
  /** R2.15 — keyset del ciclo de barrido: último `bsaleDocumentId` visitado
   * en el ciclo actual; 0 = ciclo nuevo (sin OFFSET: el set elegible
   * se encoge a mitad de ciclo y OFFSET saltaba filas nunca visitadas). */
  private sweepLastId = 0;

  constructor(
    @Optional()
    @Inject(ERP_PORT)
    bsaleErp?: BsaleErpAdapter,
    @Optional()
    @Inject(BSALE_DOCUMENT_INGESTION_USE_CASE)
    private readonly ingestBsaleDocumentUseCase?: IBsaleDocumentIngestionUseCase | null,
    @Optional()
    private readonly prisma?: PrismaService | null,
    /** T51 — cliente HTTP del delta de anulaciones (documents state=1 + returns). */
    @Optional()
    bsaleHttp?: DefaultBsaleHttpClient | null,
  ) {
    this.bsaleErp = bsaleErp ?? new BsaleErpAdapter(new DefaultBsaleHttpClient());
    this.bsaleHttp = bsaleHttp ?? new DefaultBsaleHttpClient();
  }

  getLastSync(): Date | null {
    return this.lastSync;
  }

  getCronStatus(now: Date = new Date()): {
    cronExpression: string;
    intervalMs: number;
    lastRunAt: string | null;
    nextRunAt: string;
    serverTime: string;
  } {
    const cronExpression = resolveBsaleCronExpressionFromEnv();
    const { intervalMs, nextRunAt } = computeNextCronRun(cronExpression, now);
    return {
      cronExpression,
      intervalMs,
      lastRunAt: this.lastRunAt ? this.lastRunAt.toISOString() : null,
      nextRunAt,
      serverTime: now.toISOString(),
    };
  }

  private resolveIntervalMs(): number {
    const minutes = parsePositiveInt(
      process.env.BSALE_POLL_INTERVAL_MINUTES,
      DEFAULT_POLL_INTERVAL_MINUTES,
    );
    return minutes * 60 * 1000;
  }

  @Cron(resolveBsaleCronExpressionFromEnv())
  async handleCron(): Promise<void> {
    const now = Date.now();
    const intervalMs = this.resolveIntervalMs();
    // Margen de 5s para jitter de cron: un tick de */10 que llegue 1ms antes no debe saltarse el ciclo.
    const jitterGraceMs = Math.min(5_000, Math.floor(intervalMs / 2));
    if (
      this.lastCronTriggeredAt > 0 &&
      now - this.lastCronTriggeredAt < intervalMs - jitterGraceMs
    ) {
      return;
    }
    this.lastCronTriggeredAt = now;
    this.lastRunAt = new Date(now);
    await this.pollRecentDocuments();
    await this.sweepOpenDocumentsForVoids();
    await this.runVoidDelta();
  }

  /**
   * The recent-documents poll only sees documents emitted since the last sync,
   * so a document voided in BSale weeks after emission is never re-read. This
   * sweep re-ingests (idempotent, void-aware) open emitted orders in rotating
   * batches so a void always reaches FUSE.
   */
  async sweepOpenDocumentsForVoids(): Promise<{ checked: number; errors: number }> {
    if (this.isSweeping || !this.prisma || !this.ingestBsaleDocumentUseCase) {
      return { checked: 0, errors: 0 };
    }
    this.isSweeping = true;
    const batch = parsePositiveInt(process.env.BSALE_VOID_SWEEP_BATCH, DEFAULT_VOID_SWEEP_BATCH);
    let checked = 0;
    let errors = 0;
    try {
      const rows = await this.prisma.$queryRaw<Array<{ bsaleDocumentId: number }>>`
        SELECT "bsaleDocumentId"
          FROM orders_journal
         WHERE "bsaleDocumentId" IS NOT NULL
           AND "bsaleDocumentId" > ${this.sweepLastId}
           AND NOT (state = 'FAILED' AND "errorCode" = 'BSALE_VOIDED')
           AND NOT EXISTS (
             SELECT 1
               FROM orders o
               JOIN order_shipments s ON s.order_id = o.id
              WHERE o.sales_id = orders_journal."salesId"
                AND s.flow_state IN ('DISPATCHED', 'DELIVERED_STORE')
           )
         ORDER BY "bsaleDocumentId" ASC
         LIMIT ${batch}
      `;
      // Página corta ⇒ ciclo completo → reinicia desde el inicio; página llena
      // ⇒ avanza el keyset al último id visitado (la siguiente llamada retoma
      // exactamente donde esta terminó, sin saltar filas aunque el set se
      // haya encogido).
      this.sweepLastId =
        rows.length < batch ? 0 : Number(rows[rows.length - 1].bsaleDocumentId);
      for (const row of rows) {
        try {
          await this.ingestBsaleDocumentUseCase.execute({
            bsaleDocumentId: Number(row.bsaleDocumentId),
          });
          checked += 1;
        } catch (err: any) {
          errors += 1;
          this.logger.error(
            `[BSALE VOID SWEEP] Error revisando documento #${row.bsaleDocumentId}: ${String(err?.message || err)}`,
          );
        }
      }
      this.logger.log(`[BSALE VOID SWEEP] revisados=${checked} errores=${errors}`);
    } catch (err: any) {
      errors += 1;
      this.logger.error(`[BSALE VOID SWEEP] ${String(err?.message || err)}`);
    } finally {
      this.isSweeping = false;
    }
    return { checked, errors };
  }

  /**
   * T51 — Paso delta de anulaciones por tick (consulta directa, ~2 HTTP):
   * (a) documentos BSale en `state=1` de la ventana reciente → cruce con
   *     órdenes activas del journal → MISMA transición BSALE_VOIDED que el
   *     barrido;
   * (b) devoluciones/Notas de Crédito recientes → `reference_document` →
   *     cruce: la NC deja el documento original en `state:0` (ojo ciego de
   *     `mapBsaleStateToInternal`), así que la NC ES la señal de anulación.
   *
   * Idempotencia: el cruce solo devuelve filas aún activas y la ruta de
   * transición existente es CAS winner-only con «active reads never resurrect
   * FAILED», así que una segunda corrida no duplica nada. La red de seguridad
   * del barrido (`sweepOpenDocumentsForVoids`) queda intacta y sigue
   * cubriendo lo que el delta no ve (p. ej. anulaciones de documentos cuya
   * emisión cae fuera de la ventana).
   */
  async runVoidDelta(): Promise<{ voidedDocuments: number; voidedReturns: number; errors: number }> {
    const ingest = this.ingestBsaleDocumentUseCase;
    const http = this.bsaleHttp;
    if (!this.prisma || !ingest || !http) {
      return { voidedDocuments: 0, voidedReturns: 0, errors: 0 };
    }

    let voidedDocuments = 0;
    let voidedReturns = 0;
    let errors = 0;

    const applyMatches = async (
      documentIds: number[],
      target: 'voidedDocuments' | 'voidedReturns',
    ): Promise<void> => {
      const matches = await this.crossActiveJournalRows(documentIds);
      for (const match of matches) {
        try {
          const result = await ingest.applyVoidTransition({
            bsaleDocumentId: match.bsaleDocumentId,
            documentTypeId: match.documentTypeId,
          });
          if (result.applied) {
            if (target === 'voidedDocuments') voidedDocuments += 1;
            else voidedReturns += 1;
          }
        } catch (err: any) {
          errors += 1;
          this.logger.error(
            `[BSALE VOID DELTA] Error aplicando anulación al documento #${match.bsaleDocumentId}: ${String(err?.message || err)}`,
          );
        }
      }
    };

    try {
      const voidedDocs = await http.listRecentVoidedDocuments({
        windowHours: VOID_DELTA_WINDOW_HOURS,
        limit: VOID_DELTA_PAGE_LIMIT,
      });
      if (voidedDocs.length > 0) {
        await applyMatches(
          voidedDocs.map((doc) => doc.id),
          'voidedDocuments',
        );
      }
    } catch (err: any) {
      errors += 1;
      this.logger.error(
        `[BSALE VOID DELTA] Error listando documentos anulados: ${String(err?.message || err)}`,
      );
    }

    try {
      const recentReturns = await http.listRecentReturns({
        windowHours: VOID_DELTA_WINDOW_HOURS,
        limit: VOID_DELTA_PAGE_LIMIT,
      });
      const referenceIds = recentReturns
        .map((ret) => ret.referenceDocumentId)
        .filter((id) => Number.isFinite(id) && id > 0);
      if (referenceIds.length > 0) {
        await applyMatches(referenceIds, 'voidedReturns');
      }
    } catch (err: any) {
      errors += 1;
      this.logger.error(
        `[BSALE VOID DELTA] Error listando devoluciones: ${String(err?.message || err)}`,
      );
    }

    this.logger.log(
      `[BSALE VOID DELTA] anuladosDocs=${voidedDocuments} anuladosNC=${voidedReturns} errores=${errors}`,
    );
    return { voidedDocuments, voidedReturns, errors };
  }

  /**
   * Cruce acotado del delta: las filas del journal todavía ACTIVAS (sin
   * anular) cuyo `bsaleDocumentId` está en la lista consultada. Mismo
   * predicado de elegibilidad que el barrido (sin FAILED+BSALE_VOIDED y sin
   * órdenes despachadas/entregadas) para que el delta nunca haga algo que el
   * barrido deliberadamente no hace. Una sola consulta por lista (los ids
   * vienen ya limitados por el cliente: ventana + página).
   */
  private async crossActiveJournalRows(
    documentIds: number[],
  ): Promise<Array<{ bsaleDocumentId: number; documentTypeId: number }>> {
    const ids = [...new Set(documentIds.map(Number).filter((id) => Number.isFinite(id) && id > 0))];
    if (!ids.length || !this.prisma) return [];
    const rows = await this.prisma.$queryRaw<Array<{ bsaleDocumentId: number; documentTypeId: number }>>`
      SELECT "bsaleDocumentId", "documentTypeId"
        FROM orders_journal
       WHERE "bsaleDocumentId" IN (${Prisma.join(ids)})
         AND "documentTypeId" IS NOT NULL
         AND NOT (state = 'FAILED' AND "errorCode" = 'BSALE_VOIDED')
         AND NOT EXISTS (
           SELECT 1
             FROM orders o
             JOIN order_shipments s ON s.order_id = o.id
            WHERE o.sales_id = orders_journal."salesId"
              AND s.flow_state IN ('DISPATCHED', 'DELIVERED_STORE')
         )
    `;
    return (rows ?? []).map((row) => ({
      bsaleDocumentId: Number(row.bsaleDocumentId),
      documentTypeId: Number(row.documentTypeId),
    }));
  }

  async pollRecentDocuments(): Promise<BsalePollingRunSummary> {
    if (this.isPolling) {
      return { totalFetched: 0, created: 0, duplicates: 0, errors: 0 };
    }

    if (!this.ingestBsaleDocumentUseCase) {
      this.logger.warn(
        '[BSALE POLLER] IngestBsaleDocumentUseCase no disponible aún; omitiendo ciclo.',
      );
      return { totalFetched: 0, created: 0, duplicates: 0, errors: 0 };
    }

    this.isPolling = true;
    const cycleStartedAt = new Date();
    this.lastRunAt = cycleStartedAt;
    const minDate = resolveMinPollDate();
    const since =
      this.lastSync && this.lastSync.getTime() > minDate.getTime()
        ? this.lastSync
        : minDate;
    const officeId = parsePositiveInt(process.env.BSALE_POLL_OFFICE_ID, DEFAULT_OFFICE_ID);
    const documentTypeIds = parseDocumentTypeIds(process.env.BSALE_POLL_DOCUMENT_TYPE_IDS);
    const limit = parsePositiveInt(process.env.BSALE_POLL_LIMIT, DEFAULT_POLL_LIMIT);

    let totalFetched = 0;
    let created = 0;
    let duplicates = 0;
    let errors = 0;

    try {
      const documents = await this.bsaleErp.listDocuments({
        officeId,
        documentTypeIds,
        since,
        limit,
      });

      const eligibleDocs = documents.filter((doc) => {
        if (doc.officeId !== null && doc.officeId !== officeId) return false;
        if (doc.emissionDate && doc.emissionDate.getTime() < minDate.getTime()) return false;
        return true;
      });

      totalFetched = eligibleDocs.length;

      for (const doc of eligibleDocs) {
        try {
          const result = await this.ingestBsaleDocumentUseCase.execute({
            bsaleDocumentId: doc.id,
          });
          if (result.isDuplicate) {
            duplicates += 1;
          } else if (result.success) {
            created += 1;
          }
        } catch (docErr: any) {
          errors += 1;
          const detail =
            (docErr && typeof docErr.message === 'string' && docErr.message.trim()) ||
            String(docErr);
          this.logger.error(
            `[BSALE POLLER] Error ingiriendo documento BSale #${doc.id}: ${detail}`,
          );
        }
      }

      if (errors === 0) {
        this.lastSync = cycleStartedAt;
      }

      this.logger.log(
        `[BSALE POLLER] Ciclo completado (officeId=${officeId}, fetched=${totalFetched}): ` +
          `creados=${created} | duplicados=${duplicates} | errores=${errors}`,
      );
    } catch (err: any) {
      errors += 1;
      const detail =
        (err && typeof err.message === 'string' && err.message.trim()) || String(err);
      this.logger.error(`[BSALE POLLER] Error en ciclo de polling BSale: ${detail}`);
    } finally {
      this.isPolling = false;
    }

    return { totalFetched, created, duplicates, errors };
  }
}
