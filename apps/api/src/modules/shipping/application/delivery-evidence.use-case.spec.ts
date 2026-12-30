import { createHash } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { DeliveryEvidenceUseCase } from './delivery-evidence.use-case';

/**
 * T54 (S1) — regresión de uso para la evidencia de entrega
 * (`upload`/`list`/`download`, S13): caso de uso REAL con los puertos de
 * datos/almacenamiento/auditoría mockeados.
 *
 * Fija las propiedades de seguridad pedidas:
 *  · la descarga valida PERTENENCIA — `findActive(fileId, order.id)` — y un
 *    archivo de OTRO pedido no es descargable (404, storage intacto);
 *  · la clave de almacenamiento es `{orderId}/{sha256}.{ext}`: el fileName
 *    que llega del cliente JAMÁS entra en la clave (sin traversal);
 *  · el orden del contrato: 404 de pedido ANTES de parsear el multipart.
 */
const ORDER_ID = '11111111-2222-3333-4444-555555555555';
const ORDER_NUMBER = '#1725';
const OTHER_ORDER_ID = '99999999-9999-9999-9999-999999999999';

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const PNG_SHA = createHash('sha256').update(PNG).digest('hex');
const PNG_KEY = `${ORDER_ID}/${PNG_SHA}.png`;

const USER = { id: 'u-1', email: 'samir@fuseapprl.com', fullName: 'Samir', role: 'Op' } as any;

const makeData = (order: any = { id: ORDER_ID, orderNumber: ORDER_NUMBER }) => ({
  // Réplica de `findOrderWindow` real: el puerto LANZA 404 si el pedido no
  // está en la ventana (el caso de uso no tiene chequeo propio).
  findOrderWindow: jest.fn().mockImplementation(async () => {
    if (!order) {
      throw new NotFoundException('Orden no encontrada en el journal de pedidos');
    }
    return { order, idx: 0 };
  }),
});

/** Doble en memoria del puerto de bytes (round-trip real de contenido). */
const makeStorage = () => {
  const files = new Map<string, Buffer>();
  return {
    files,
    port: {
      put: jest.fn(async (key: string, data: Buffer, _mime: string) => {
        files.set(key, data);
      }),
      get: jest.fn(async (key: string) => files.get(key) ?? null),
      delete: jest.fn(async (key: string) => {
        files.delete(key);
      }),
    } as any,
  };
};

/**
 * Doble del puerto de datos con la MISMA semántica de pertenencia que
 * `PrismaEvidenceDataAdapter.findActive` (WHERE id + order_id + deletedAt):
 * el pedido se resuelve por `orderNumber` y la fila solo existe para SU
 * pedido. El sabotage (omitir orderId) vuelve visible el pin de propiedad.
 */
const makeEvidence = (seed: any[] = []) => {
  const rows = [...seed];
  return {
    rows,
    port: {
      ensureSchema: jest.fn().mockResolvedValue(undefined),
      countActive: jest.fn(
        async (orderId: string) => rows.filter((r) => r.orderId === orderId).length,
      ),
      create: jest.fn(async (row: any) => {
        const rec = {
          id: `ev-${rows.length + 1}`,
          uploadedAt: new Date('2026-12-02T12:00:00.000Z'),
          ...row,
        };
        rows.push(rec);
        return rec;
      }),
      listActive: jest.fn(async (orderId: string) => rows.filter((r) => r.orderId === orderId)),
      findActive: jest.fn(
        async (fileId: string, orderId?: string) =>
          rows.find((r) => r.id === fileId && (orderId === undefined || r.orderId === orderId)) ??
          null,
      ),
    } as any,
  };
};

const makeAudit = () => ({ write: jest.fn().mockResolvedValue(undefined) });

const build = (data: any, evidence: any, storage: any, audit: any) =>
  new DeliveryEvidenceUseCase(data as any, evidence.port as any, storage.port as any, audit as any);

const makeFile = (over: Record<string, any> = {}) => ({
  fieldName: 'files',
  fileName: 'acta.png',
  contentType: 'image/png',
  data: PNG,
  ...over,
});

describe('DeliveryEvidenceUseCase — carga/descarga con pertenencia (S13)', () => {
  it('upload happy path: bytes en {orderId}/{sha256}.png, fila de metadata y auditoría', async () => {
    const data = makeData();
    const evidence = makeEvidence();
    const storage = makeStorage();
    const audit = makeAudit();
    const useCase = build(data, evidence, storage, audit);
    const parseFiles = jest.fn().mockResolvedValue([makeFile()]);

    const res = await useCase.upload(ORDER_NUMBER, parseFiles, USER);

    // Orden del contrato: el 404 de pedido ocurre ANTES de leer el body.
    expect(data.findOrderWindow.mock.invocationCallOrder[0]).toBeLessThan(
      parseFiles.mock.invocationCallOrder[0],
    );

    expect(storage.port.put).toHaveBeenCalledTimes(1);
    expect(storage.port.put).toHaveBeenCalledWith(PNG_KEY, PNG, 'image/png');
    expect(storage.files.get(PNG_KEY)).toBe(PNG);

    expect(evidence.port.create).toHaveBeenCalledTimes(1);
    expect(evidence.port.create).toHaveBeenCalledWith({
      orderId: ORDER_ID,
      fileName: 'acta.png',
      mimeType: 'image/png',
      sizeBytes: PNG.length,
      sha256: PNG_SHA,
      storageKey: PNG_KEY,
      uploadedBy: 'u-1',
    });

    expect(audit.write).toHaveBeenCalledWith({
      userId: 'u-1',
      actorRole: 'Op',
      actionCode: 'DELIVERY_EVIDENCE_UPLOADED',
      targetRef: ORDER_ID,
      payloadDiff: {
        orderNumber: ORDER_NUMBER,
        files: [{ fileId: 'ev-1', fileName: 'acta.png', size: PNG.length }],
      },
    });

    expect(res).toEqual({ uploaded: [{ fileId: 'ev-1', fileName: 'acta.png', size: PNG.length }] });
  });

  it('download happy path: bytes exactos + contentType/filename de la fila', async () => {
    const evidence = makeEvidence([
      {
        id: 'ev-1',
        orderId: ORDER_ID,
        fileName: 'acta.png',
        mimeType: 'image/png',
        sizeBytes: PNG.length,
        storageKey: PNG_KEY,
        uploadedAt: new Date('2026-12-02T12:00:00.000Z'),
        uploadedBy: 'u-1',
      },
    ]);
    const storage = makeStorage();
    storage.files.set(PNG_KEY, PNG);
    const useCase = build(makeData(), evidence, storage, makeAudit());

    const res = await useCase.download(ORDER_NUMBER, 'ev-1');

    // El filtro de pertenencia recibe el id del pedido RESUELTO.
    expect(evidence.port.findActive).toHaveBeenCalledWith('ev-1', ORDER_ID);
    expect(storage.port.get).toHaveBeenCalledWith(PNG_KEY);
    expect(res).toEqual({ body: PNG, contentType: 'image/png', filename: 'acta.png' });
  });

  it('PROPIEDAD: la evidencia de OTRO pedido NO es descargable (404, storage jamás consultado)', async () => {
    const evidence = makeEvidence([
      {
        id: 'ev-1',
        orderId: ORDER_ID,
        fileName: 'acta.png',
        mimeType: 'image/png',
        sizeBytes: PNG.length,
        storageKey: PNG_KEY,
        uploadedAt: new Date('2026-12-02T12:00:00.000Z'),
        uploadedBy: 'u-1',
      },
    ]);
    const storage = makeStorage();
    storage.files.set(PNG_KEY, PNG);
    // El front pide el fileId contra OTRO pedido.
    const data = makeData({ id: OTHER_ORDER_ID, orderNumber: '#9999' });
    const useCase = build(data, evidence, storage, makeAudit());

    await expect(useCase.download('#9999', 'ev-1')).rejects.toThrow(
      'Evidencia no encontrada para este pedido.',
    );

    // La consulta de pertenencia se hizo contra el OTRO pedido (y falló);
    // los bytes nunca se tocaron.
    expect(evidence.port.findActive).toHaveBeenCalledWith('ev-1', OTHER_ORDER_ID);
    expect(storage.port.get).not.toHaveBeenCalled();
  });

  it('traversal-safe: el fileName del cliente JAMÁS entra en la clave de almacenamiento', async () => {
    const data = makeData();
    const evidence = makeEvidence();
    const storage = makeStorage();
    const audit = makeAudit();
    const useCase = build(data, evidence, storage, audit);
    const evilName = '../../../etc/passwd';
    const PNG2 = Buffer.concat([PNG, Buffer.from([0x00, 0x00, 0x00, 0x00])]);
    const parseFiles = jest.fn().mockResolvedValue([
      makeFile({ fileName: evilName }),
      makeFile({ fileName: 'firma.png', data: PNG2 }),
    ]);

    const res = await useCase.upload(ORDER_NUMBER, parseFiles, USER);

    // Claves SOLO {uuid}/{sha256}.{ext}: sin '..', sin fileName, sin rutas.
    expect(storage.files.size).toBe(2);
    for (const key of storage.files.keys()) {
      expect(key).toMatch(/^[0-9a-f-]{36}\/[0-9a-f]{64}\.png$/);
      expect(key).not.toContain('..');
      expect(key).not.toContain('passwd');
    }
    expect(res.uploaded).toHaveLength(2);
    const createdKeys = evidence.port.create.mock.calls.map((c: any) => c[0].storageKey);
    for (const key of createdKeys) {
      expect(key).toMatch(/^[0-9a-f-]{36}\/[0-9a-f]{64}\.png$/);
    }
    // El fileName hostil solo queda como metadata (no como ruta).
    expect(evidence.port.create.mock.calls[0][0].fileName).toBe(evilName);
    expect(evidence.port.create.mock.calls[0][0].storageKey).toBe(PNG_KEY);
  });

  it('contenido que no es imagen real: rechaza ANTES de escribir en storage o en metadata', async () => {
    const data = makeData();
    const evidence = makeEvidence();
    const storage = makeStorage();
    const audit = makeAudit();
    const useCase = build(data, evidence, storage, audit);
    const parseFiles = jest
      .fn()
      .mockResolvedValue([makeFile({ data: Buffer.from('not-an-image-at-all') })]);

    await expect(useCase.upload(ORDER_NUMBER, parseFiles, USER)).rejects.toThrow(
      /no corresponde a una imagen válida/,
    );

    expect(storage.port.put).not.toHaveBeenCalled();
    expect(evidence.port.create).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('pedido inexistente: 404 SIN parsear el body (el multipart jamás se lee)', async () => {
    const data = makeData(null);
    const evidence = makeEvidence();
    const storage = makeStorage();
    const useCase = build(data, evidence, storage, makeAudit());
    const parseFiles = jest.fn().mockResolvedValue([makeFile()]);

    await expect(useCase.upload('#9999', parseFiles, USER)).rejects.toThrow(NotFoundException);

    expect(parseFiles).not.toHaveBeenCalled();
    expect(storage.port.put).not.toHaveBeenCalled();
    expect(evidence.port.create).not.toHaveBeenCalled();
  });
});
