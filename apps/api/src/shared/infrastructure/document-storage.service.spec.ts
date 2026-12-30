import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DataUriPersistError,
  DocumentStorageService,
  ShippingDocReference,
  assertNoDataUri,
  buildShippingDocReference,
  isDataUri,
} from './document-storage.service';

const sha256Hex = (buf: Buffer): string =>
  crypto.createHash('sha256').update(buf).digest('hex');

const PDF_BYTES = Buffer.from('%PDF-1.4\nfake label content\n', 'utf8');

describe('DocumentStorageService (Fase 1 Expand — PDFs fuera de Postgres)', () => {
  let tmpDir: string;
  let storage: DocumentStorageService;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fuse-shipping-docs-'));
    storage = new DocumentStorageService(tmpDir);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  describe('savePdf / get — write, sha256 and round-trip', () => {
    it('writes the PDF under {scope}/{sha256}.pdf and returns storageKey + sha256 + sizeBytes', async () => {
      const stored = await storage.savePdf('11111111-1111-4111-8111-111111111111', PDF_BYTES);

      expect(stored.sha256).toBe(sha256Hex(PDF_BYTES));
      expect(stored.sizeBytes).toBe(PDF_BYTES.length);
      expect(stored.storageKey).toBe(
        `11111111-1111-4111-8111-111111111111/${stored.sha256}.pdf`,
      );

      const onDisk = await fs.readFile(path.join(tmpDir, stored.storageKey));
      expect(Buffer.compare(onDisk, PDF_BYTES)).toBe(0);
    });

    it('round-trips through get() and the returned sha256 matches the bytes on disk', async () => {
      const stored = await storage.savePdf('TK05-2032', PDF_BYTES);

      const loaded = await storage.get(stored.storageKey);
      expect(loaded).not.toBeNull();
      expect(Buffer.compare(loaded!, PDF_BYTES)).toBe(0);
      expect(sha256Hex(loaded!)).toBe(stored.sha256);
    });

    it('is idempotent: saving the same bytes twice yields the same storageKey', async () => {
      const first = await storage.savePdf('order-1', PDF_BYTES);
      const second = await storage.savePdf('order-1', PDF_BYTES);
      expect(second.storageKey).toBe(first.storageKey);
      expect(second.sha256).toBe(first.sha256);
    });

    it('fails loudly when the round-trip verification cannot confirm the written bytes', async () => {
      const readFileSpy = jest
        .spyOn(fs, 'readFile')
        .mockResolvedValue(Buffer.from('corrupted', 'utf8') as any);

      try {
        await expect(storage.savePdf('order-1', PDF_BYTES)).rejects.toThrow(
          /DOCUMENT_STORAGE_ROUNDTRIP_MISMATCH/,
        );
      } finally {
        readFileSpy.mockRestore();
      }
    });

    it('rejects empty buffers and invalid scopes', async () => {
      await expect(storage.savePdf('order-1', Buffer.alloc(0))).rejects.toThrow();
      await expect(storage.savePdf('../escape', PDF_BYTES)).rejects.toThrow();
      await expect(storage.savePdf('', PDF_BYTES)).rejects.toThrow();
      await expect(storage.savePdf('/absolute', PDF_BYTES)).rejects.toThrow();
    });

    it('returns null from get() for a missing key and rejects path traversal keys', async () => {
      expect(await storage.get('missing/does-not-exist.pdf')).toBeNull();
      await expect(storage.get('../outside.pdf')).rejects.toThrow();
      await expect(storage.get('/etc/passwd')).rejects.toThrow();
    });

    it('defaults the directory to SHIPPING_DOCS_DIR env (fallback absoluto /data/evidence/shipping-docs)', () => {
      const previous = process.env.SHIPPING_DOCS_DIR;
      const previousEvidence = process.env.EVIDENCE_DIR;
      try {
        process.env.SHIPPING_DOCS_DIR = '/tmp/custom-shipping-docs';
        expect(new DocumentStorageService().baseDir).toBe(
          path.resolve('/tmp/custom-shipping-docs'),
        );
        delete process.env.SHIPPING_DOCS_DIR;
        delete process.env.EVIDENCE_DIR;
        expect(new DocumentStorageService().baseDir).toBe(
          '/data/evidence/shipping-docs',
        );
      } finally {
        if (previous === undefined) {
          delete process.env.SHIPPING_DOCS_DIR;
        } else {
          process.env.SHIPPING_DOCS_DIR = previous;
        }
        if (previousEvidence === undefined) {
          delete process.env.EVIDENCE_DIR;
        } else {
          process.env.EVIDENCE_DIR = previousEvidence;
        }
      }
    });
  });

  describe('baseDir default absoluto (T62 — incidente EACCES #1833)', () => {
    let savedShippingDocsDir: string | undefined;
    let savedEvidenceDir: string | undefined;
    let cwdSpy: jest.SpyInstance<string, []> | undefined;

    beforeEach(() => {
      savedShippingDocsDir = process.env.SHIPPING_DOCS_DIR;
      savedEvidenceDir = process.env.EVIDENCE_DIR;
      delete process.env.SHIPPING_DOCS_DIR;
      delete process.env.EVIDENCE_DIR;
    });

    afterEach(() => {
      if (savedShippingDocsDir === undefined) {
        delete process.env.SHIPPING_DOCS_DIR;
      } else {
        process.env.SHIPPING_DOCS_DIR = savedShippingDocsDir;
      }
      if (savedEvidenceDir === undefined) {
        delete process.env.EVIDENCE_DIR;
      } else {
        process.env.EVIDENCE_DIR = savedEvidenceDir;
      }
      cwdSpy?.mockRestore();
      cwdSpy = undefined;
    });

    it('(a) sin SHIPPING_DOCS_DIR ni EVIDENCE_DIR, baseDir es /data/evidence/shipping-docs: absoluto y NO bajo el cwd', () => {
      // cwd=/app reproduce el contenedor de producción (incidente #1833:
      // el default relativo ./data/shipping-docs resolvía a /app/data/shipping-docs
      // y el usuario nestjs no puede mkdir /app/data → EACCES).
      // Nota: jest inyecta una COPIA de `process` en el sandbox (jest-util
      // createProcessObject) y `require('process')` devuelve esa copia, pero el
      // `path.resolve` de los módulos core de Node lee el process REAL; por eso
      // el espía va en el process real obtenido vía Module._load.
      const nativeModule = require('module') as {
        _load(name: string, parent: unknown, isMain: boolean): NodeJS.Process;
      };
      const realProcess = nativeModule._load('process', null, false);
      cwdSpy = jest.spyOn(realProcess, 'cwd').mockReturnValue('/app');

      const service = new DocumentStorageService();

      expect(service.baseDir).toBe('/data/evidence/shipping-docs');
      expect(path.isAbsolute(service.baseDir)).toBe(true);
      expect(service.baseDir.startsWith('/app')).toBe(false);
    });

    it('(b) con EVIDENCE_DIR definido, baseDir es <EVIDENCE_DIR>/shipping-docs', () => {
      process.env.EVIDENCE_DIR = '/var/tmp/evidence';

      expect(new DocumentStorageService().baseDir).toBe(
        '/var/tmp/evidence/shipping-docs',
      );
    });

    it('(c) SHIPPING_DOCS_DIR gana exactamente como antes (byte-idéntico)', () => {
      process.env.SHIPPING_DOCS_DIR = '/tmp/custom-shipping-docs';
      process.env.EVIDENCE_DIR = '/var/tmp/evidence';

      expect(new DocumentStorageService().baseDir).toBe(
        path.resolve('/tmp/custom-shipping-docs'),
      );
    });

    it('(d) write+read round-trip en un tmp dir a través del servicio', async () => {
      const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fuse-t62-roundtrip-'));
      try {
        const service = new DocumentStorageService(tmp);
        const stored = await service.savePdf('1833', PDF_BYTES);

        const loaded = await service.get(stored.storageKey);
        expect(loaded).not.toBeNull();
        expect(Buffer.compare(loaded!, PDF_BYTES)).toBe(0);
        expect(sha256Hex(loaded!)).toBe(stored.sha256);
        expect(stored.storageKey).toBe(`1833/${stored.sha256}.pdf`);
      } finally {
        await fs.rm(tmp, { recursive: true, force: true });
      }
    });
  });

  describe('shipping-docs reference format', () => {
    it('builds references that never look like data: URIs', () => {
      const ref = buildShippingDocReference('order-1/abc.pdf');
      expect(ref).toBe('shipping-docs/order-1/abc.pdf');
      expect(isDataUri(ref)).toBe(false);
      expect(ShippingDocReference.PREFIX).toBe('shipping-docs/');
    });
  });
});

describe('data:-URI guard — ninguna columna DB acepta data:*;base64', () => {
  it('classifies values correctly', () => {
    expect(isDataUri('data:application/pdf;base64,JVBERi0xLjQK')).toBe(true);
    expect(isDataUri('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(isDataUri('data:text/plain; charset=utf-8,hello')).toBe(false);
    expect(isDataUri(null)).toBe(false);
    expect(isDataUri(undefined)).toBe(false);
    expect(isDataUri('')).toBe(false);
    expect(isDataUri('/api/shipping/shipments/T1')).toBe(false);
    expect(isDataUri('shipping-docs/order-1/abc.pdf')).toBe(false);
    expect(isDataUri('https://cdn.example.com/label.pdf')).toBe(false);
  });

  it('throws a domain error when a data: URI would be persisted', () => {
    expect(() => assertNoDataUri('data:application/pdf;base64,JVBERi0xLjQK', 'shipping_document_url')).toThrow(
      DataUriPersistError,
    );
    expect(() => assertNoDataUri('data:image/png;base64,iVBORw0KGgo=', 'document_bytes')).toThrow(
      DataUriPersistError,
    );

    try {
      assertNoDataUri('data:application/pdf;base64,JVBERi0xLjQK', 'shipping_document_url');
      fail('expected DataUriPersistError');
    } catch (err: any) {
      expect(err.message).toContain('DATA_URI_PERSIST_FORBIDDEN');
      expect(err.message).toContain('shipping_document_url');
      expect(err.message).not.toContain('JVBERi0xLjQK');
    }
  });

  it('allows everything that is not a base64 data: URI (null, rutas legadas, referencias storage)', () => {
    expect(() => assertNoDataUri(null, 'shipping_document_url')).not.toThrow();
    expect(() => assertNoDataUri(undefined, 'shipping_document_url')).not.toThrow();
    expect(() => assertNoDataUri('', 'shipping_document_url')).not.toThrow();
    expect(() => assertNoDataUri('/api/shipping/shipments/T1', 'shipping_document_url')).not.toThrow();
    expect(() => assertNoDataUri('shipping-docs/order-1/abc.pdf', 'shipping_document_url')).not.toThrow();
    expect(() => assertNoDataUri('https://cdn.example.com/label.pdf', 'shipping_document_url')).not.toThrow();
  });
});
