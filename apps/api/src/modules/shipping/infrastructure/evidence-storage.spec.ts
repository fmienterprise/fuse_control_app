import * as fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BadRequestException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { ShippingController } from './shipping.controller';
import { DeliveryEvidenceUseCase } from '../application/delivery-evidence.use-case';
import { PrismaShippingDataAdapter } from './prisma-shipping-data.adapter';
import { PrismaEvidenceDataAdapter } from './prisma-evidence-data.adapter';
import { DeliverStoreFlowAction } from '../flow-actions/deliver-store.flow-action';
import {
  EvidenceStorage,
  LocalFsEvidenceStorage,
} from './evidence-storage';

const PNG_MAGIC = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const WEBP_MAGIC = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

function buildMultipart(
  boundary: string,
  parts: Array<{ fieldName: string; fileName?: string; contentType?: string; data: Buffer }>,
): Buffer {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    const disposition = part.fileName !== undefined
      ? `Content-Disposition: form-data; name="${part.fieldName}"; filename="${part.fileName}"`
      : `Content-Disposition: form-data; name="${part.fieldName}"`;
    const ct = part.contentType ? `\r\nContent-Type: ${part.contentType}` : '';
    chunks.push(Buffer.from(`--${boundary}\r\n${disposition}${ct}\r\n\r\n`, 'utf8'));
    chunks.push(part.data);
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return Buffer.concat(chunks);
}

function makeMultipartRequest(
  parts: Array<{ fieldName: string; fileName?: string; contentType?: string; data: Buffer }>,
): any {
  const boundary = '----FuseEvidenceBoundary12345';
  const body = buildMultipart(boundary, parts);
  const { Readable } = require('node:stream');
  const req = Readable.from([body]) as any;
  req.headers = {
    'content-type': `multipart/form-data; boundary=${boundary}`,
    'content-length': String(body.length),
  };
  return req;
}

describe('LocalFsEvidenceStorage', () => {
  let tmpDir: string;
  let storage: LocalFsEvidenceStorage;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fuse-evidence-test-'));
    storage = new LocalFsEvidenceStorage(tmpDir);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('put/get/delete roundtrip inside baseDir', async () => {
    const key = 'order-uuid-1/abc123.png';
    await storage.put(key, PNG_MAGIC, 'image/png');

    const loaded = await storage.get(key);
    expect(loaded).not.toBeNull();
    expect(Buffer.compare(loaded!, PNG_MAGIC)).toBe(0);

    await storage.delete(key);
    expect(await storage.get(key)).toBeNull();
  });

  it('returns null when getting a missing key and ignores missing delete', async () => {
    expect(await storage.get('order-uuid-1/missing.png')).toBeNull();
    await expect(storage.delete('order-uuid-1/missing.png')).resolves.toBeUndefined();
  });

  it('rejects path traversal keys on put, get, and delete', async () => {
    const badKeys = ['../outside.png', 'order/../../etc/passwd', '/etc/passwd', ''];
    for (const badKey of badKeys) {
      await expect(storage.put(badKey, PNG_MAGIC, 'image/png')).rejects.toThrow();
      await expect(storage.get(badKey)).rejects.toThrow();
      await expect(storage.delete(badKey)).rejects.toThrow();
    }
  });
});

describe('ShippingController — evidence upload & download + DeliverStoreFlowAction (T8)', () => {
  const ORDER_ID = '11111111-2222-3333-4444-555555555555';
  const ORDER_NUMBER = '#1725';
  const USER = {
    id: 'user-uuid-9',
    email: 'samir@fuseapprl.com',
    fullName: 'Samir',
    role: 'Ow',
  } as any;

  let tmpDir: string;
  let storage: EvidenceStorage;
  let evidenceRows: any[];
  let prisma: any;
  let audit: any;
  let erp: any;
  let controller: ShippingController;

  const makeController = (customStorage?: EvidenceStorage) => {
    const c = new ShippingController(
      {
        deliveryEvidence: new DeliveryEvidenceUseCase(
          new PrismaShippingDataAdapter(prisma),
          new PrismaEvidenceDataAdapter(prisma),
          customStorage ?? storage,
          audit,
        ),
      } as any,
      {} as any,
      {} as any,
    );
    return c;
  };

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fuse-ctrl-evidence-'));
    storage = new LocalFsEvidenceStorage(tmpDir);
    evidenceRows = [];

    prisma = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue([
          { id: ORDER_ID, orderNumber: ORDER_NUMBER, documentTypeId: 49, bsaleDocumentId: 65930 },
        ]),
        // Fase 3 (T5): carga de flujo del deliver-store es tipada.
        findFirst: jest.fn().mockResolvedValue({
          id: ORDER_ID,
          orderNumber: ORDER_NUMBER,
          documentTypeId: 49,
          bsaleDocumentId: 65930,
          shopifyOrderId: null,
          salesId: 'SALES-EVIDENCE',
        }),
      },
      order: {
        findUnique: jest.fn().mockResolvedValue({
          salesId: 'SALES-EVIDENCE',
          isFraudHeld: false,
          fraudHoldMeta: null,
          shipment: {
            flowState: 'PREPARED',
            carrier: 'recojo',
            guideNumber: null,
            preparedBy: null,
            preparedAt: null,
            deliveryMode: null,
            destination: null,
            quote: null,
          },
        }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      orderShipment: { findMany: jest.fn().mockResolvedValue([]) },
      deliveryEvidence: {
        count: jest.fn().mockImplementation(async ({ where }: any) => {
          return evidenceRows.filter(
            (r) => r.orderId === where.orderId && (where.deletedAt === null ? r.deletedAt === null : true),
          ).length;
        }),
        create: jest.fn().mockImplementation(async ({ data }: any) => {
          const row = {
            id: `ev-${evidenceRows.length + 1}`,
            uploadedAt: new Date('2026-12-02T12:00:00.000Z'),
            deletedAt: null,
            ...data,
          };
          evidenceRows.push(row);
          return row;
        }),
        findFirst: jest.fn().mockImplementation(async ({ where }: any) => {
          return (
            evidenceRows.find(
              (r) =>
                r.id === where.id &&
                r.orderId === where.orderId &&
                (where.deletedAt === null ? r.deletedAt === null : true),
            ) ?? null
          );
        }),
      },
      $queryRaw: jest.fn().mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        if (sql.includes('SELECT id')) {
          return [
            {
              id: ORDER_ID,
              orderNumber: ORDER_NUMBER,
              documentTypeId: 49,
              bsaleDocumentId: 65930,
              shipping_flow_state: 'PREPARED',
              shipping_carrier: 'recojo',
              shipping_guide_number: null,
            },
          ];
        }
        return [];
      }),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };

    audit = { write: jest.fn().mockResolvedValue({}) };
    erp = { addDocumentComment: jest.fn().mockResolvedValue(undefined) };
    controller = makeController();
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('uploads valid PNG/JPEG/WEBP files, stores bytes at {orderId}/{sha256}.ext, and creates DeliveryEvidence rows', async () => {
    const req = makeMultipartRequest([
      { fieldName: 'files', fileName: 'acta.png', contentType: 'image/png', data: PNG_MAGIC },
      { fieldName: 'files', fileName: 'dni.jpg', contentType: 'image/jpeg', data: JPEG_MAGIC },
      { fieldName: 'files', fileName: 'firma.webp', contentType: 'image/webp', data: WEBP_MAGIC },
    ]);

    const res = await controller.uploadEvidence(ORDER_NUMBER, req, USER);
    expect(res.uploaded).toHaveLength(3);
    expect(res.uploaded[0]).toMatchObject({
      fileId: 'ev-1',
      fileName: 'acta.png',
      size: PNG_MAGIC.length,
    });
    expect(evidenceRows).toHaveLength(3);
    expect(evidenceRows[0].storageKey).toMatch(new RegExp(`^${ORDER_ID}/[a-f0-9]{64}\\.png$`));
    expect(evidenceRows[1].storageKey).toMatch(new RegExp(`^${ORDER_ID}/[a-f0-9]{64}\\.jpg$`));
    expect(evidenceRows[2].storageKey).toMatch(new RegExp(`^${ORDER_ID}/[a-f0-9]{64}\\.webp$`));

    const storedBytes = await storage.get(evidenceRows[0].storageKey);
    expect(storedBytes).not.toBeNull();
    expect(Buffer.compare(storedBytes!, PNG_MAGIC)).toBe(0);
  });

  it('rejects non-image MIME or invalid magic bytes with 400 BadRequestException', async () => {
    const reqBadMime = makeMultipartRequest([
      { fieldName: 'files', fileName: 'doc.pdf', contentType: 'application/pdf', data: Buffer.from('%PDF-1.4') },
    ]);
    await expect(controller.uploadEvidence(ORDER_NUMBER, reqBadMime, USER)).rejects.toThrow(
      BadRequestException,
    );

    const reqSpoofed = makeMultipartRequest([
      { fieldName: 'files', fileName: 'fake.png', contentType: 'image/png', data: Buffer.from('not-an-image-at-all') },
    ]);
    await expect(controller.uploadEvidence(ORDER_NUMBER, reqSpoofed, USER)).rejects.toThrow(
      BadRequestException,
    );
    expect(evidenceRows).toHaveLength(0);
  });

  it('rejects files larger than 5 MB with 400 BadRequestException', async () => {
    const big = Buffer.alloc(5 * 1024 * 1024 + 1, 0);
    PNG_MAGIC.copy(big, 0);
    const req = makeMultipartRequest([
      { fieldName: 'files', fileName: 'huge.png', contentType: 'image/png', data: big },
    ]);

    await expect(controller.uploadEvidence(ORDER_NUMBER, req, USER)).rejects.toThrow(
      BadRequestException,
    );
    expect(evidenceRows).toHaveLength(0);
  });

  it('rejects more than 3 files in a single upload or across existing order evidence', async () => {
    const reqFour = makeMultipartRequest([
      { fieldName: 'files', fileName: '1.png', contentType: 'image/png', data: PNG_MAGIC },
      { fieldName: 'files', fileName: '2.png', contentType: 'image/png', data: PNG_MAGIC },
      { fieldName: 'files', fileName: '3.png', contentType: 'image/png', data: PNG_MAGIC },
      { fieldName: 'files', fileName: '4.png', contentType: 'image/png', data: PNG_MAGIC },
    ]);
    await expect(controller.uploadEvidence(ORDER_NUMBER, reqFour, USER)).rejects.toThrow(
      BadRequestException,
    );

    // Upload 3 valid files first, then try a 4th in a second request
    const reqThree = makeMultipartRequest([
      { fieldName: 'files', fileName: '1.png', contentType: 'image/png', data: PNG_MAGIC },
      { fieldName: 'files', fileName: '2.png', contentType: 'image/png', data: JPEG_MAGIC },
      { fieldName: 'files', fileName: '3.png', contentType: 'image/png', data: WEBP_MAGIC },
    ]);
    await controller.uploadEvidence(ORDER_NUMBER, reqThree, USER);
    expect(evidenceRows).toHaveLength(3);

    const reqExtra = makeMultipartRequest([
      { fieldName: 'files', fileName: '4.png', contentType: 'image/png', data: PNG_MAGIC },
    ]);
    await expect(controller.uploadEvidence(ORDER_NUMBER, reqExtra, USER)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('returns 503 EVIDENCE_STORAGE_UNAVAILABLE when storage fails and creates no DB row', async () => {
    const brokenStorage: EvidenceStorage = {
      put: jest.fn().mockRejectedValue(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })),
      get: jest.fn().mockResolvedValue(null),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    const brokenController = makeController(brokenStorage);

    const req = makeMultipartRequest([
      { fieldName: 'files', fileName: 'acta.png', contentType: 'image/png', data: PNG_MAGIC },
    ]);

    await expect(brokenController.uploadEvidence(ORDER_NUMBER, req, USER)).rejects.toThrow(
      expect.objectContaining({
        status: 503,
        message: expect.stringContaining('EVIDENCE_STORAGE_UNAVAILABLE'),
      }),
    );
    expect(evidenceRows).toHaveLength(0);
  });

  it('streams authenticated evidence download and enforces order ownership', async () => {
    const req = makeMultipartRequest([
      { fieldName: 'files', fileName: 'acta.png', contentType: 'image/png', data: PNG_MAGIC },
    ]);
    const uploaded = await controller.uploadEvidence(ORDER_NUMBER, req, USER);
    const fileId = uploaded.uploaded[0].fileId;

    const headers: Record<string, string> = {};
    let statusCode = 0;
    let bodyBuf: Buffer | null = null;
    const resMock: any = {
      status: (c: number) => {
        statusCode = c;
        return resMock;
      },
      setHeader: (k: string, v: string) => {
        headers[k.toLowerCase()] = v;
      },
      end: (b: Buffer) => {
        bodyBuf = b;
      },
    };

    await controller.downloadEvidence(ORDER_NUMBER, fileId, resMock);
    expect(statusCode).toBe(200);
    expect(headers['content-type']).toBe('image/png');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.compare(bodyBuf!, PNG_MAGIC)).toBe(0);

    // Different order should not access this fileId -> 404
    prisma.orderJournal.findMany.mockResolvedValueOnce([
      { id: '99999999-9999-9999-9999-999999999999', orderNumber: '#9999' },
    ]);
    await expect(controller.downloadEvidence('#9999', fileId, resMock)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('deliver-store without uploaded evidence throws 400 EVIDENCE_REQUIRED', async () => {
    const deliverAction = new DeliverStoreFlowAction(prisma, audit, erp);
    await expect(
      deliverAction.execute(ORDER_ID, { dniVerified: true, confirmed: true }, USER),
    ).rejects.toThrow(
      new BadRequestException(
        'EVIDENCE_REQUIRED: se requiere al menos un archivo de evidencia para confirmar la entrega.',
      ),
    );
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(erp.addDocumentComment).not.toHaveBeenCalled();
  });

  it('A4 fail-closed: sin delegate de delivery_evidence la evidencia NO se puede contar → 400 EVIDENCE_REQUIRED (nunca fail-open)', async () => {
    // Delegate ausente = cuenta inverificable: la regla es ≥1 evidencia, lo
    // inverificable jamás pasa (antes devolvía 1 y la entrega seguía).
    delete (prisma as any).deliveryEvidence;
    const deliverAction = new DeliverStoreFlowAction(prisma, audit, erp);

    const err = await deliverAction
      .execute(ORDER_ID, { dniVerified: true, confirmed: true }, USER)
      .catch((e) => e);

    expect(err).toBeInstanceOf(BadRequestException);
    expect(String(err.message)).toContain('EVIDENCE_REQUIRED');
    // Ni la escritura de flujo ni la auditoría se ejecutan sin evidencia verificable
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
    expect(erp.addDocumentComment).not.toHaveBeenCalled();
  });

  it('A4: deliver-store no ejecuta DDL en el request path (CREATE TABLE / $executeRawUnsafe retirados)', () => {
    // Pin estructural (patrón de prisma-inventory-snapshot.writer.spec):
    // la tabla vive en prisma/schema.prisma (model DeliveryEvidence); la
    // creación pertenece a las migraciones, jamás al camino de request.
    const source = readFileSync(
      path.join(__dirname, '../flow-actions/deliver-store.flow-action.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/CREATE\s+TABLE/i);
    expect(source).not.toContain('$executeRawUnsafe');
  });

  it('deliver-store after uploading evidence succeeds, writes audit and BSale comment', async () => {
    const req = makeMultipartRequest([
      { fieldName: 'files', fileName: 'acta.png', contentType: 'image/png', data: PNG_MAGIC },
    ]);
    await controller.uploadEvidence(ORDER_NUMBER, req, USER);
    expect(evidenceRows).toHaveLength(1);

    const deliverAction = new DeliverStoreFlowAction(prisma, audit, erp);
    const result = await deliverAction.execute(
      ORDER_ID,
      { dniVerified: true, confirmed: true },
      USER,
    );

    expect(result.success).toBe(true);
    expect(result.shippingFlowState).toBe('DELIVERED_STORE');
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'ORDER_DELIVERED_STORE',
        targetRef: ORDER_ID,
      }),
    );
    expect(erp.addDocumentComment).toHaveBeenCalledTimes(1);
  });
});
