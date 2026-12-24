import * as crypto from 'node:crypto';
import { OlvaExtensionUseCase } from './olva-extension.use-case';
import * as DocumentStorageModule from '../../../shared/ports/document-storage.port';
import {
  DocumentStoragePort,
  isDataUri,
} from '../../../shared/ports/document-storage.port';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const ORDER_NUMBER = '#1750';
const RAW_B64 = 'JVBERi0xLjQK';
const DATA_URI = `data:application/pdf;base64,${RAW_B64}`;
const DECODED = Buffer.from(RAW_B64, 'base64');

/**
 * Doble en memoria del puerto (la capa aplicación no importa infraestructura,
 * G-03): los bytes y el round-trip reales los cubre document-storage.service.spec.
 */
const makeFakeStorage = () => {
  const files = new Map<string, Buffer>();
  const storage: DocumentStoragePort = {
    async savePdf(scope: string, pdf: Buffer) {
      const sha256 = crypto.createHash('sha256').update(pdf).digest('hex');
      const storageKey = `${scope}/${sha256}.pdf`;
      files.set(storageKey, pdf);
      return { storageKey, sha256, sizeBytes: pdf.length };
    },
    async get(key: string) {
      return files.get(key) ?? null;
    },
  };
  return { storage, files };
};

const makeDataPort = (overrides?: Partial<Record<string, jest.Mock>>) => ({
  findOrderWindow: jest.fn().mockResolvedValue({
    order: {
      id: ORDER_ID,
      orderNumber: ORDER_NUMBER,
      customer_phone: '+51949167087',
      customerDniRuc: '71234567',
    },
  }),
  findPhoneCandidateOrders: jest.fn().mockResolvedValue([]),
  stageOlvaLabel: jest.fn().mockResolvedValue(undefined),
  persistGuideRecord: jest.fn().mockResolvedValue(null),
  applyDeliveryBranch: jest.fn().mockResolvedValue(undefined),
  applySecurityCode: jest.fn().mockResolvedValue(undefined),
  applyQuoteTariffIfEmpty: jest.fn().mockResolvedValue(undefined),
  findGuideRow: jest.fn().mockResolvedValue(null),
  saveTrackingSnapshot: jest.fn().mockResolvedValue(undefined),
  ...(overrides ?? {}),
});

describe('OlvaExtensionUseCase — Fase 1: el rótulo PDF va al storage, jamás a una columna DB', () => {
  let fake: ReturnType<typeof makeFakeStorage>;
  let data: ReturnType<typeof makeDataPort>;
  let audit: { write: jest.Mock };
  let dualWrite: { syncOrder: jest.Mock };

  const makeUseCase = (withStorage = true) =>
    new OlvaExtensionUseCase(
      data as any,
      audit as any,
      withStorage ? (fake.storage as any) : (undefined as any),
      dualWrite as any,
    );

  beforeEach(() => {
    fake = makeFakeStorage();
    data = makeDataPort();
    audit = { write: jest.fn().mockResolvedValue(null) };
    dualWrite = {
      syncOrder: jest
        .fn()
        .mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'updated' }),
    };
  });

  it('dual-write (T4): guía/pin/sucursal/tarifa persistidos → syncOrder del espejo', async () => {
    const useCase = makeUseCase();

    await useCase.attachGuide(ORDER_NUMBER, {
      guideNumber: '46001234-26',
      costPen: 7.5,
      pickupPin: '7391',
    });

    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith(ORDER_ID);
  });

  it('dual-write (T4): snapshot de seguimiento persistido → syncOrder del espejo', async () => {
    const useCase = makeUseCase();

    await useCase.saveTrackingSnapshot(ORDER_NUMBER, {
      trackingNumber: '46001234-26',
      status: 'delivered',
      events: [{ at: '2026-12-01T10:00:00.000Z', description: 'Entregado' }],
    });

    expect(data.saveTrackingSnapshot).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith(ORDER_ID);
  });

  it('persists a shipping-docs reference (never a data: URI) when the extension sends a data: PDF', async () => {
    const useCase = makeUseCase();

    const res = await useCase.attachGuide(ORDER_NUMBER, {
      guideNumber: '46001234-26',
      pdfBase64: DATA_URI,
      filename: 'rotulo-46001234.pdf',
    });

    expect(res.hasPdf).toBe(true);
    expect(data.persistGuideRecord).toHaveBeenCalledTimes(1);
    const record = data.persistGuideRecord.mock.calls[0][0];
    expect(record.documentUrl).toMatch(/^shipping-docs\//);
    expect(record.documentUrl).not.toMatch(/^data:/);
    expect(isDataUri(record.documentUrl)).toBe(false);

    // El PDF quedó en el storage con los bytes correctos.
    const key = String(record.documentUrl).replace(/^shipping-docs\//, '');
    const onDisk = fake.files.get(key);
    expect(onDisk).toBeDefined();
    expect(Buffer.compare(onDisk!, DECODED)).toBe(0);
  });

  it('stores raw base64 (sin prefijo data:) also as a storage reference', async () => {
    const useCase = makeUseCase();

    const res = await useCase.attachGuide(ORDER_NUMBER, {
      guideNumber: '46005555-26',
      pdfBase64: RAW_B64,
    });

    expect(res.hasPdf).toBe(true);
    const record = data.persistGuideRecord.mock.calls[0][0];
    expect(record.documentUrl).toMatch(/^shipping-docs\//);
    expect(isDataUri(record.documentUrl)).toBe(false);
    expect(fake.files.size).toBe(1);
  });

  it('stages the label in olva_label_staging with a storage reference, not a data: URI', async () => {
    const useCase = makeUseCase();

    const res = await useCase.attachGuide(ORDER_NUMBER, {
      guideNumber: '46009999-26',
      pdfBase64: DATA_URI,
      receiverPhone: '960967892',
      receiverDocument: '72995895',
      receiverName: 'Patrick Mc Gregor',
    });

    expect(res.staged).toBe(true);
    expect(data.persistGuideRecord).not.toHaveBeenCalled();
    expect(data.stageOlvaLabel).toHaveBeenCalledTimes(1);
    const staged = data.stageOlvaLabel.mock.calls[0][0];
    expect(staged.documentUrl).toMatch(/^shipping-docs\//);
    expect(isDataUri(staged.documentUrl)).toBe(false);

    const key = String(staged.documentUrl).replace(/^shipping-docs\//, '');
    const onDisk = fake.files.get(key);
    expect(onDisk).toBeDefined();
    expect(Buffer.compare(onDisk!, DECODED)).toBe(0);
  });

  it('rejects the PDF with DOCUMENT_STORAGE_UNAVAILABLE (503) when no storage is wired, without persisting anything', async () => {
    const useCase = makeUseCase(false);

    await expect(
      useCase.attachGuide(ORDER_NUMBER, { guideNumber: '46001111-26', pdfBase64: DATA_URI }),
    ).rejects.toThrow(
      expect.objectContaining({
        status: 503,
        message: expect.stringContaining('DOCUMENT_STORAGE_UNAVAILABLE'),
      }),
    );
    expect(data.persistGuideRecord).not.toHaveBeenCalled();
    expect(data.stageOlvaLabel).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('keeps the previous behavior when no PDF arrives: documentUrl null and no storage write', async () => {
    const useCase = makeUseCase();

    const res = await useCase.attachGuide(ORDER_NUMBER, {
      guideNumber: '46002222-26',
      pickupPin: '7391',
    });

    expect(res.hasPdf).toBe(false);
    const record = data.persistGuideRecord.mock.calls[0][0];
    expect(record.documentUrl).toBeNull();
    expect(fake.files.size).toBe(0);
  });

  it('still persists guide metadata, pin and audit exactly as before', async () => {
    const useCase = makeUseCase();

    const res = await useCase.attachGuide(ORDER_NUMBER, {
      guideNumber: '  46001234-26  ',
      costPen: 7.5,
      pdfBase64: DATA_URI,
      pickupPin: ' 7391 ',
    });

    expect(res).toMatchObject({
      success: true,
      carrier: 'olva',
      orderId: ORDER_ID,
      orderNumber: ORDER_NUMBER,
      guideNumber: '46001234-26',
      pickupPin: '7391',
    });
    const record = data.persistGuideRecord.mock.calls[0][0];
    expect(record).toMatchObject({
      orderId: ORDER_ID,
      carrier: 'olva',
      guideNumber: '46001234-26',
      securityCode: '7391',
      source: 'olva_extension',
    });
    expect(data.applySecurityCode).toHaveBeenCalledWith(ORDER_ID, '7391');
    expect(data.applyQuoteTariffIfEmpty).toHaveBeenCalledWith(ORDER_ID, '7.50');
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: 'OLVA_GUIDE_ATTACHED_FROM_EXTENSION' }),
    );
  });
});

describe('OlvaExtensionUseCase — guardia data:-URI (defensa en el sitio de escritura)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('throws a domain error instead of persisting a data: URI if one ever reaches the write site', async () => {
    const fake = makeFakeStorage();
    const data = makeDataPort();
    const audit = { write: jest.fn().mockResolvedValue(null) };
    const useCase = new OlvaExtensionUseCase(data as any, audit as any, fake.storage as any);

    const badRef = 'data:application/pdf;base64,JVBERi0xLjQK';
    const refSpy = jest
      .spyOn(DocumentStorageModule, 'buildShippingDocReference')
      .mockReturnValue(badRef);

    try {
      await expect(
        useCase.attachGuide('#1750', { guideNumber: '46007777-26', pdfBase64: 'JVBERi0xLjQK' }),
      ).rejects.toThrow(
        expect.objectContaining({ message: expect.stringContaining('DATA_URI_PERSIST_FORBIDDEN') }),
      );
      expect(data.persistGuideRecord).not.toHaveBeenCalled();
      expect(data.stageOlvaLabel).not.toHaveBeenCalled();
      expect(audit.write).not.toHaveBeenCalled();
    } finally {
      refSpy.mockRestore();
    }
  });
});
