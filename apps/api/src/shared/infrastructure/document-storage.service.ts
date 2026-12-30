import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { BadRequestException } from '@nestjs/common';
import {
  DocumentStoragePort,
  StoredDocument,
} from '../ports/document-storage.port';

// Contrato de referencia/guardia DB-02 vive en el puerto (la capa aplicación
// lo importa sin romper G-03); se re-exporta aquí por conveniencia.
export {
  ShippingDocReference,
  buildShippingDocReference,
  isDataUri,
  assertNoDataUri,
  DataUriPersistError,
} from '../ports/document-storage.port';

/**
 * Almacenamiento local de rótulos/guías PDF. Espeja las convenciones de
 * `LocalFsEvidenceStorage` (shared path seguro, escritura atómica tmp+rename,
 * claves `{scope}/{sha256}.{ext}`) y agrega sha256 con verificación de
 * round-trip antes de reportar éxito.
 *
 * Directorio: env `SHIPPING_DOCS_DIR`; si no está, `EVIDENCE_DIR` (default
 * `/data/evidence`) + `/shipping-docs` — siempre ABSOLUTO. El default anterior
 * era relativo (`./data/shipping-docs`): en el contenedor (cwd=/app) resolvía
 * a `/app/data/shipping-docs` y el usuario `nestjs` no puede crear `/app/data`
 * → EACCES `DOCUMENT_STORAGE_UNAVAILABLE` (incidente del pedido #1833).
 */
export class DocumentStorageService implements DocumentStoragePort {
  readonly baseDir: string;

  constructor(
    baseDir: string =
      process.env.SHIPPING_DOCS_DIR ||
      path.join(process.env.EVIDENCE_DIR || '/data/evidence', 'shipping-docs'),
  ) {
    this.baseDir = path.resolve(baseDir);
  }

  private resolveSafePath(key: string): string {
    const trimmed = String(key ?? '').trim();
    if (!trimmed || path.isAbsolute(trimmed) || trimmed.includes('\0')) {
      throw new BadRequestException('Invalid storage key.');
    }
    const normalized = path.posix.normalize(trimmed.replace(/\\/g, '/'));
    if (
      !normalized ||
      normalized === '.' ||
      normalized === '..' ||
      normalized.startsWith('../') ||
      normalized.includes('/../')
    ) {
      throw new BadRequestException('Path traversal rejected.');
    }
    const target = path.resolve(this.baseDir, normalized);
    const relative = path.relative(this.baseDir, target);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new BadRequestException('Path traversal rejected.');
    }
    return target;
  }

  private validateScope(scope: string): string {
    const trimmed = String(scope ?? '').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(trimmed)) {
      throw new BadRequestException(
        'Invalid storage scope: use a single path segment (uuid, order number or guide number).',
      );
    }
    return trimmed;
  }

  async savePdf(scope: string, pdf: Buffer): Promise<StoredDocument> {
    if (!Buffer.isBuffer(pdf) || pdf.length === 0) {
      throw new BadRequestException('DOCUMENT_STORAGE_EMPTY_PDF: no hay bytes que guardar.');
    }
    const cleanScope = this.validateScope(scope);
    const sha256 = crypto.createHash('sha256').update(pdf).digest('hex');
    const storageKey = `${cleanScope}/${sha256}.pdf`;
    const target = this.resolveSafePath(storageKey);

    await fs.mkdir(path.dirname(target), { recursive: true });
    const tmpPath = `${target}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      await fs.writeFile(tmpPath, pdf);
      await fs.rename(tmpPath, target);
    } catch (err) {
      await fs.rm(tmpPath, { force: true }).catch(() => undefined);
      throw err;
    }

    // Round-trip: releer y recalcular el hash antes de declarar éxito.
    const reread = await fs.readFile(target);
    const rereadSha = crypto.createHash('sha256').update(reread).digest('hex');
    if (rereadSha !== sha256 || Buffer.compare(reread, pdf) !== 0) {
      throw new Error(
        `DOCUMENT_STORAGE_ROUNDTRIP_MISMATCH: el documento ${storageKey} no coincide tras la escritura.`,
      );
    }

    return { storageKey, sha256, sizeBytes: pdf.length };
  }

  async get(storageKey: string): Promise<Buffer | null> {
    const target = this.resolveSafePath(storageKey);
    try {
      return await fs.readFile(target);
    } catch (err: any) {
      if (err?.code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }
}
