import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { BadRequestException } from '@nestjs/common';

export const EVIDENCE_STORAGE = Symbol('EVIDENCE_STORAGE');

export const EVIDENCE_MAX_FILES = 3;
export const EVIDENCE_MAX_BYTES = 5 * 1024 * 1024; // 5 MB

export interface EvidenceStorage {
  put(key: string, data: Buffer, mime: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
}

export class LocalFsEvidenceStorage implements EvidenceStorage {
  private readonly resolvedBase: string;

  constructor(private readonly baseDir: string = process.env.EVIDENCE_DIR || '/data/evidence') {
    this.resolvedBase = path.resolve(this.baseDir);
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
    const target = path.resolve(this.resolvedBase, normalized);
    const relative = path.relative(this.resolvedBase, target);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new BadRequestException('Path traversal rejected.');
    }
    return target;
  }

  async put(key: string, data: Buffer, _mime: string): Promise<void> {
    const target = this.resolveSafePath(key);
    const dir = path.dirname(target);
    await fs.mkdir(dir, { recursive: true });
    const tmpPath = `${target}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      await fs.writeFile(tmpPath, data);
      await fs.rename(tmpPath, target);
    } catch (err) {
      await fs.rm(tmpPath, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  async get(key: string): Promise<Buffer | null> {
    const target = this.resolveSafePath(key);
    try {
      return await fs.readFile(target);
    } catch (err: any) {
      if (err?.code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    const target = this.resolveSafePath(key);
    try {
      await fs.unlink(target);
    } catch (err: any) {
      if (err?.code === 'ENOENT') {
        return;
      }
      throw err;
    }
  }
}

export interface DetectedImageType {
  mimeType: string;
  ext: string;
}

/**
 * Validates image magic bytes and returns canonical MIME + extension.
 * Returns null if the bytes do not match a supported image format.
 */
export function detectImageMagicBytes(buf: Buffer): DetectedImageType | null {
  if (!buf || buf.length < 4) return null;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { mimeType: 'image/png', ext: 'png' };
  }

  // WEBP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return { mimeType: 'image/webp', ext: 'webp' };
  }

  // GIF: GIF87a / GIF89a
  if (
    buf.length >= 6 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return { mimeType: 'image/gif', ext: 'gif' };
  }

  return null;
}

export interface ParsedMultipartFile {
  fieldName: string;
  fileName: string;
  contentType: string;
  data: Buffer;
}

/**
 * Parses a multipart/form-data HTTP request stream with strict byte/file limits
 * so oversized payloads cannot exhaust container memory.
 */
export async function parseMultipartFiles(
  req: AsyncIterable<Buffer | string> & { headers?: Record<string, string | string[] | undefined> },
  maxTotalBytes: number = EVIDENCE_MAX_FILES * EVIDENCE_MAX_BYTES + 256 * 1024,
): Promise<ParsedMultipartFile[]> {
  const rawContentType = req.headers?.['content-type'];
  const contentTypeHeader = Array.isArray(rawContentType) ? rawContentType[0] : rawContentType;
  if (!contentTypeHeader || !/multipart\/form-data/i.test(contentTypeHeader)) {
    throw new BadRequestException('Se requiere multipart/form-data para subir evidencia.');
  }

  const boundaryMatch = contentTypeHeader.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  const boundary = boundaryMatch?.[1] || boundaryMatch?.[2];
  if (!boundary) {
    throw new BadRequestException('Falta boundary en multipart/form-data.');
  }

  const chunks: Buffer[] = [];
  let totalRead = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalRead += buf.length;
    if (totalRead > maxTotalBytes) {
      throw new BadRequestException(
        `El tamaño total de los archivos supera el límite permitido (máx ${EVIDENCE_MAX_FILES} archivos de 5 MB).`,
      );
    }
    chunks.push(buf);
  }

  const rawBody = Buffer.concat(chunks);
  const delimiter = Buffer.from(`--${boundary}`, 'latin1');
  const headerEndMarker = Buffer.from('\r\n\r\n', 'latin1');

  const files: ParsedMultipartFile[] = [];
  let cursor = rawBody.indexOf(delimiter);
  if (cursor === -1) {
    throw new BadRequestException('Cuerpo multipart inválido.');
  }

  while (cursor !== -1) {
    cursor += delimiter.length;
    if (rawBody.subarray(cursor, cursor + 2).toString('latin1') === '--') {
      break;
    }
    if (rawBody.subarray(cursor, cursor + 2).toString('latin1') === '\r\n') {
      cursor += 2;
    }

    const nextDelimiter = rawBody.indexOf(delimiter, cursor);
    if (nextDelimiter === -1) break;

    // Trim trailing \r\n before next boundary
    let partEnd = nextDelimiter;
    if (partEnd >= 2 && rawBody[partEnd - 2] === 0x0d && rawBody[partEnd - 1] === 0x0a) {
      partEnd -= 2;
    }

    const partBuf = rawBody.subarray(cursor, partEnd);
    const headerEnd = partBuf.indexOf(headerEndMarker);
    if (headerEnd !== -1) {
      const headerText = partBuf.subarray(0, headerEnd).toString('utf8');
      const data = Buffer.from(partBuf.subarray(headerEnd + 4));

      const dispMatch = headerText.match(/content-disposition:[^\r\n]*/i);
      if (dispMatch) {
        const disp = dispMatch[0];
        const nameMatch = disp.match(/\bname="([^"]*)"/i);
        const fileMatch = disp.match(/\bfilename="([^"]*)"/i);
        if (fileMatch) {
          const ctMatch = headerText.match(/content-type:\s*([^\r\n;]+)/i);
          files.push({
            fieldName: nameMatch?.[1] || '',
            fileName: sanitizeEvidenceFileName(fileMatch[1]),
            contentType: (ctMatch?.[1] || 'application/octet-stream').trim().toLowerCase(),
            data,
          });
        }
      }
    }

    cursor = nextDelimiter;
  }

  return files;
}

export function sanitizeEvidenceFileName(raw: string): string {
  const base = path.posix.basename(String(raw || 'evidence').replace(/\\/g, '/'));
  const cleaned = base.replace(/[^\w.\- ()]/g, '_').trim();
  return cleaned.slice(0, 120) || 'evidence';
}

export function computeSha256Hex(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}
