/**
 * Fase 1 (Expand) del rediseño de `orders_journal` — extracción de PDFs
 * `data:*;base64,...` desde `orders_journal.shipping_document_url` hacia el
 * storage de documentos (`SHIPPING_DOCS_DIR`, default ./data/shipping-docs).
 *
 * · Idempotente: solo toca filas cuyo valor sigue siendo un data: URI base64;
 *   una fila ya referenciada o una URL legada `/api/shipping/...` queda intacta.
 * · `--dry-run` (default): reporta por fila (orderNumber, size, sha256, result)
 *   y totales SIN escribir archivos ni tocar la base.
 * · `--apply`: escribe cada PDF, verifica sha256 round-trip por fila y
 *   reemplaza el data: URI por `shipping-docs/{storageKey}` con UPDATE
 *   compare-and-swap (solo si el valor leído sigue igual).
 *
 * Uso:
 *   pnpm exec ts-node scripts/extract-shipping-pdfs.ts           # dry-run
 *   pnpm exec ts-node scripts/extract-shipping-pdfs.ts --apply   # aplica
 */
import * as crypto from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { DocumentStoragePort } from '../src/shared/ports/document-storage.port';
import {
  DocumentStorageService,
  assertNoDataUri,
  buildShippingDocReference,
} from '../src/shared/infrastructure/document-storage.service';

export type ExtractionResult =
  | 'dry-run'
  | 'extracted'
  | 'conflict'
  | 'untouched'
  | 'null-skipped'
  | 'error';

export interface ExtractionRowReport {
  orderNumber: string;
  size: number | null;
  sha256: string | null;
  result: ExtractionResult;
  error?: string;
}

export interface ExtractionSummary {
  mode: 'dry-run' | 'apply';
  scanned: number;
  dataUriRows: number;
  extracted: number;
  conflicts: number;
  untouched: number;
  nullSkipped: number;
  errors: number;
  totalBytes: number;
  sampleSha256s: string[];
}

export interface ExtractionOutcome {
  rows: ExtractionRowReport[];
  summary: ExtractionSummary;
}

export interface ExtractionDeps {
  prisma: {
    $queryRaw: any;
    $executeRaw: any;
  };
  storage: DocumentStoragePort;
  apply?: boolean;
  sampleLimit?: number;
}

const DATA_URI_BASE64_RE = /^data:[^;]+;base64,/;

export function isBase64DataUri(value: unknown): boolean {
  return typeof value === 'string' && DATA_URI_BASE64_RE.test(value.trim());
}

interface LegacyRow {
  id: string;
  orderNumber: string | null;
  shipping_document_url: string | null;
}

export async function runShippingPdfExtraction(
  deps: ExtractionDeps,
): Promise<ExtractionOutcome> {
  const { prisma, storage } = deps;
  const apply = deps.apply === true;
  const sampleLimit = deps.sampleLimit ?? 5;

  const rows: LegacyRow[] = await prisma.$queryRaw`
    SELECT id, "orderNumber", shipping_document_url
      FROM orders_journal
     WHERE shipping_document_url IS NOT NULL
  `;

  const report: ExtractionRowReport[] = [];
  const summary: ExtractionSummary = {
    mode: apply ? 'apply' : 'dry-run',
    scanned: rows.length,
    dataUriRows: 0,
    extracted: 0,
    conflicts: 0,
    untouched: 0,
    nullSkipped: 0,
    errors: 0,
    totalBytes: 0,
    sampleSha256s: [],
  };

  for (const row of rows) {
    const orderNumber = String(row.orderNumber ?? row.id);
    const value = row.shipping_document_url;

    if (value === null || value === undefined || String(value).trim() === '') {
      summary.nullSkipped += 1;
      report.push({ orderNumber, size: null, sha256: null, result: 'null-skipped' });
      continue;
    }

    if (!isBase64DataUri(value)) {
      // URL legada (/api/shipping/...) o referencia storage ya extraída.
      summary.untouched += 1;
      report.push({
        orderNumber,
        size: Buffer.byteLength(value, 'utf8'),
        sha256: null,
        result: 'untouched',
      });
      continue;
    }

    summary.dataUriRows += 1;
    try {
      const payload = value.slice(value.indexOf(',') + 1);
      const pdf = Buffer.from(payload, 'base64');
      if (pdf.length === 0) {
        throw new Error('payload base64 vacío o inválido');
      }
      const sha256 = crypto.createHash('sha256').update(pdf).digest('hex');
      summary.totalBytes += pdf.length;
      if (summary.sampleSha256s.length < sampleLimit) {
        summary.sampleSha256s.push(sha256);
      }

      if (!apply) {
        report.push({ orderNumber, size: pdf.length, sha256, result: 'dry-run' });
        continue;
      }

      const stored = await storage.savePdf(row.id, pdf);
      if (stored.sha256 !== sha256) {
        throw new Error(
          `sha256 round-trip mismatch: esperado ${sha256}, storage devolvió ${stored.sha256}`,
        );
      }
      const reference = buildShippingDocReference(stored.storageKey);
      assertNoDataUri(reference, 'shipping_document_url');

      const updated = await prisma.$executeRaw`
        UPDATE orders_journal
           SET shipping_document_url = ${reference}
         WHERE id = ${row.id}::uuid
           AND shipping_document_url = ${value}
      `;
      if (Number(updated) === 0) {
        summary.conflicts += 1;
        report.push({ orderNumber, size: pdf.length, sha256, result: 'conflict' });
      } else {
        summary.extracted += 1;
        report.push({ orderNumber, size: pdf.length, sha256, result: 'extracted' });
      }
    } catch (err: any) {
      summary.errors += 1;
      report.push({
        orderNumber,
        size: null,
        sha256: null,
        result: 'error',
        error: String(err?.message ?? err),
      });
    }
  }

  return { rows: report, summary };
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const prisma = new PrismaClient();
  const storage = new DocumentStorageService();

  try {
    const outcome = await runShippingPdfExtraction({ prisma, storage, apply });
    for (const row of outcome.rows) {
      console.log(JSON.stringify(row));
    }
    console.log(JSON.stringify({ totals: outcome.summary }));
    if (outcome.summary.errors > 0) {
      process.exitCode = 1;
    }
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
