import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  isBase64DataUri,
  runShippingPdfExtraction,
} from './extract-shipping-pdfs';
import { DocumentStorageService } from '../src/shared/infrastructure/document-storage.service';

const sha256Hex = (buf: Buffer): string =>
  crypto.createHash('sha256').update(buf).digest('hex');

const DATA_URI = 'data:application/pdf;base64,JVBERi0xLjQK';
const DECODED = Buffer.from('JVBERi0xLjQK', 'base64');

const DATA_ROW = {
  id: '11111111-1111-4111-8111-111111111111',
  orderNumber: '#1750',
  shipping_document_url: DATA_URI,
};
const LEGACY_ROW = {
  id: '22222222-2222-4222-8222-222222222222',
  orderNumber: '#1751',
  shipping_document_url: '/api/shipping/shipments/T123',
};
const NULL_ROW = {
  id: '33333333-3333-4333-8333-333333333333',
  orderNumber: '#1752',
  shipping_document_url: null,
};

const makePrisma = (rows: any[], executeResult: number | any[] = 1) => ({
  $queryRaw: jest.fn().mockResolvedValue(rows),
  $executeRaw: jest.fn().mockResolvedValue(executeResult),
});

describe('extract-shipping-pdfs — Fase 1: extracción idempotente de PDFs base64', () => {
  let tmpDir: string;
  let storage: DocumentStorageService;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fuse-extract-'));
    storage = new DocumentStorageService(tmpDir);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('classifies base64 data: URIs vs legacy references', () => {
    expect(isBase64DataUri(DATA_URI)).toBe(true);
    expect(isBase64DataUri('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(isBase64DataUri('/api/shipping/shipments/T123')).toBe(false);
    expect(isBase64DataUri('shipping-docs/x/abc.pdf')).toBe(false);
    expect(isBase64DataUri(null)).toBe(false);
    expect(isBase64DataUri('')).toBe(false);
  });

  it('dry-run (default): reports per-row size/sha256/result and writes NOTHING', async () => {
    const prisma = makePrisma([DATA_ROW, LEGACY_ROW, NULL_ROW]);

    const outcome = await runShippingPdfExtraction({ prisma, storage });

    expect(outcome.summary).toEqual({
      mode: 'dry-run',
      scanned: 3,
      dataUriRows: 1,
      extracted: 0,
      conflicts: 0,
      untouched: 1,
      nullSkipped: 1,
      errors: 0,
      totalBytes: DECODED.length,
      sampleSha256s: [sha256Hex(DECODED)],
    });
    expect(outcome.rows).toEqual([
      { orderNumber: '#1750', size: DECODED.length, sha256: sha256Hex(DECODED), result: 'dry-run' },
      { orderNumber: '#1751', size: LEGACY_ROW.shipping_document_url.length, sha256: null, result: 'untouched' },
      { orderNumber: '#1752', size: null, sha256: null, result: 'null-skipped' },
    ]);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(await fs.readdir(tmpDir)).toHaveLength(0);
  });

  it('--apply: writes each PDF to the storage, verifies sha256 and replaces the data: URI with the reference', async () => {
    const prisma = makePrisma([DATA_ROW, LEGACY_ROW, NULL_ROW]);

    const outcome = await runShippingPdfExtraction({ prisma, storage, apply: true });

    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = prisma.$executeRaw.mock.calls[0];
    const sql = Array.isArray(strings) ? strings.join('?') : String(strings);
    expect(sql).toContain('UPDATE orders_journal');
    expect(sql).toContain('shipping_document_url');
    expect(sql).toContain('::uuid');
    const [reference, id, original] = values;
    expect(reference).toMatch(
      new RegExp(`^shipping-docs/${DATA_ROW.id}/[a-f0-9]{64}\\.pdf$`),
    );
    expect(id).toBe(DATA_ROW.id);
    expect(original).toBe(DATA_URI); // CAS: solo reemplaza si nadie lo cambió

    const key = String(reference).replace(/^shipping-docs\//, '');
    const onDisk = await storage.get(key);
    expect(onDisk).not.toBeNull();
    expect(Buffer.compare(onDisk!, DECODED)).toBe(0);
    expect(sha256Hex(onDisk!)).toBe(sha256Hex(DECODED));

    expect(outcome.summary).toMatchObject({ mode: 'apply', dataUriRows: 1, extracted: 1, errors: 0 });
    expect(outcome.rows[0]).toEqual({
      orderNumber: '#1750',
      size: DECODED.length,
      sha256: sha256Hex(DECODED),
      result: 'extracted',
    });
    expect(outcome.rows[1].result).toBe('untouched');
    expect(outcome.rows[2].result).toBe('null-skipped');
  });

  it('is idempotent: a second --apply over extracted rows finds nothing to do', async () => {
    const reference = `shipping-docs/${DATA_ROW.id}/${sha256Hex(DECODED)}.pdf`;
    const alreadyExtracted = { ...DATA_ROW, shipping_document_url: reference };
    const prisma = makePrisma([alreadyExtracted, LEGACY_ROW, NULL_ROW]);

    const outcome = await runShippingPdfExtraction({ prisma, storage, apply: true });

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(outcome.summary).toMatchObject({
      mode: 'apply',
      dataUriRows: 0,
      extracted: 0,
      untouched: 2,
      totalBytes: 0,
      sampleSha256s: [],
    });
    expect(outcome.rows[0]).toEqual({
      orderNumber: '#1750',
      size: reference.length,
      sha256: null,
      result: 'untouched',
    });
  });

  it('reports a conflict when the row changed between read and update (no overwrite)', async () => {
    const prisma = makePrisma([DATA_ROW], 0);

    const outcome = await runShippingPdfExtraction({ prisma, storage, apply: true });

    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(outcome.rows[0].result).toBe('conflict');
    expect(outcome.summary).toMatchObject({ extracted: 0, conflicts: 1, errors: 0 });
  });

  it('reports an error row for an undecodable payload and keeps going with the rest', async () => {
    const broken = { ...DATA_ROW, orderNumber: '#1760', shipping_document_url: 'data:application/pdf;base64,' };
    const prisma = makePrisma([broken, LEGACY_ROW]);

    const outcome = await runShippingPdfExtraction({ prisma, storage, apply: true });

    expect(outcome.rows[0].result).toBe('error');
    expect(outcome.rows[0].error).toBeTruthy();
    expect(outcome.rows[1].result).toBe('untouched');
    expect(outcome.summary).toMatchObject({ errors: 1, extracted: 0, untouched: 1 });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(await fs.readdir(tmpDir)).toHaveLength(0);
  });
});
