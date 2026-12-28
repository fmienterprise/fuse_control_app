import { BadRequestException, HttpException, NotFoundException } from '@nestjs/common';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ShippingController,
  CourierDocumentStatusResponse,
} from './shipping.controller';
import { CourierDocumentUseCase } from '../application/courier-document.use-case';
import { PrismaShippingDataAdapter } from './prisma-shipping-data.adapter';
import {
  DocumentStorageService,
  buildShippingDocReference,
} from '../../../shared/infrastructure/document-storage.service';

/**
 * S11 — GET /api/shipping/shipments/:orderNumber/courier-document/status
 *
 * Read-only status endpoint that reports whether the courier document is
 * available and, if not, why, reusing the exact same resolution logic as the
 * bytes endpoint without downloading label bytes.
 */
describe('ShippingController — courier document status (S11)', () => {
  const ORDER = '#1731';
  const GUIDE = '46003746-26';

  const make = (
    row: Record<string, unknown> | null,
    opts: {
      orders?: any[];
      portal?: Record<string, jest.Mock>;
      http?: Record<string, jest.Mock>;
      storage?: DocumentStorageService;
    } = {},
  ) => {
    const orders = opts.orders ?? [{ id: 'order-1', orderNumber: ORDER }];
    const prisma = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue(orders),
        // Fase 4/contract §4.2: puente legado → satélite tipado (findShippingDocumentRow
        // lee carrier/guía/OSE del modelo tipado).
        findFirst: jest.fn().mockImplementation((args: any) => {
          const match = orders.find(
            (order: any) =>
              (args?.where?.id !== undefined && order?.id === args.where.id) ||
              (args?.where?.orderNumber !== undefined &&
                order?.orderNumber === args.where.orderNumber),
          );
          return Promise.resolve(match ? { ...match, salesId: 'SALES-DOC-1' } : null);
        }),
      },
      order: {
        findUnique: jest.fn().mockImplementation(async () =>
          row
            ? {
                id: 'typed-doc-1',
                salesId: 'SALES-DOC-1',
                shipment: {
                  carrier: (row as any).shipping_carrier ?? null,
                  guideNumber: (row as any).shipping_guide_number ?? null,
                  courierOseId: (row as any).shipping_ose_id ?? null,
                  // La referencia documental vive en el tipado cuando es
                  // `shipping-docs/…`; el resto sale del respaldo legado (DB-02).
                  documentStorageKey:
                    typeof (row as any).shipping_document_url === 'string' &&
                    (row as any).shipping_document_url.startsWith('shipping-docs/')
                      ? (row as any).shipping_document_url
                      : null,
                },
              }
            : null,
        ),
      },
      $queryRaw: jest.fn().mockResolvedValue(row ? [row] : []),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    const portal = opts.portal ?? { findOseIdByGuide: jest.fn().mockResolvedValue(null) };
    const http = opts.http ?? { post: jest.fn(), getBinary: jest.fn() };
    const controller = new ShippingController(
      {
        courierDocument: new CourierDocumentUseCase(
          new PrismaShippingDataAdapter(prisma),
          portal as any,
          http as any,
          opts.storage as any,
        ),
      } as any,
      {} as any,
      {} as any,
    );
    return { controller, http, portal, prisma };
  };

  it('sin_guia: returns available:false with reason sin_guia when no guide is issued', async () => {
    const { controller } = make({ shipping_carrier: 'olva', shipping_guide_number: null });
    const res: CourierDocumentStatusResponse = await controller.courierDocumentStatus(ORDER);
    expect(res).toMatchObject({
      orderNumber: ORDER,
      carrier: 'olva',
      guideNumber: null,
      available: false,
      reason: 'sin_guia',
    });

    await expect(controller.courierDocument(ORDER, {} as any)).rejects.toThrow(
      new BadRequestException(
        `${ORDER} no tiene guía emitida todavía: no hay documento de courier que descargar.`,
      ),
    );
  });

  it('pedido_no_encontrado: returns available:false with reason pedido_no_encontrado when order does not exist', async () => {
    const { controller } = make(null, { orders: [] });
    const res: CourierDocumentStatusResponse = await controller.courierDocumentStatus(ORDER);
    expect(res).toMatchObject({
      orderNumber: ORDER,
      carrier: null,
      guideNumber: null,
      available: false,
      reason: 'pedido_no_encontrado',
    });

    await expect(controller.courierDocument(ORDER, {} as any)).rejects.toThrow(NotFoundException);
  });

  it('OLVA with persisted data: document is available with reason ok', async () => {
    const { controller } = make({
      shipping_carrier: 'olva',
      shipping_guide_number: GUIDE,
      shipping_document_url: 'data:application/pdf;base64,JVBERi0=',
    });
    const res: CourierDocumentStatusResponse = await controller.courierDocumentStatus(ORDER);
    expect(res).toEqual({
      orderNumber: ORDER,
      carrier: 'olva',
      guideNumber: GUIDE,
      available: true,
      reason: 'ok',
    });
  });

  it('OLVA with persisted https URL is available with reason ok without downloading bytes', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch' as any);
    const { controller } = make({
      shipping_carrier: 'olva',
      shipping_guide_number: GUIDE,
      shipping_document_url: 'https://courier.example.test/doc.pdf',
    });
    const res: CourierDocumentStatusResponse = await controller.courierDocumentStatus(ORDER);
    expect(res).toEqual({
      orderNumber: ORDER,
      carrier: 'olva',
      guideNumber: GUIDE,
      available: true,
      reason: 'ok',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('OLVA with shipping-docs reference: status ok y bytes servidos desde el storage como application/pdf (Fase 1)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fuse-courier-doc-'));
    try {
      const storage = new DocumentStorageService(tmpDir);
      const stored = await storage.savePdf(
        'order-1',
        Buffer.from('%PDF-1.4 stored label', 'utf8'),
      );
      const { controller } = make(
        {
          shipping_carrier: 'olva',
          shipping_guide_number: GUIDE,
          shipping_document_url: buildShippingDocReference(stored.storageKey),
        },
        { storage },
      );

      const status: CourierDocumentStatusResponse = await controller.courierDocumentStatus(ORDER);
      expect(status).toEqual({
        orderNumber: ORDER,
        carrier: 'olva',
        guideNumber: GUIDE,
        available: true,
        reason: 'ok',
      });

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
      await controller.courierDocument(ORDER, resMock);

      expect(statusCode).toBe(200);
      expect(headers['content-type']).toBe('application/pdf');
      expect(headers['content-disposition']).toContain(`olva-${GUIDE}.pdf`);
      expect(bodyBuf).not.toBeNull();
      expect(Buffer.compare(bodyBuf!, Buffer.from('%PDF-1.4 stored label', 'utf8'))).toBe(0);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('OLVA with shipping-docs reference pero archivo ausente: documento_no_disponible y 404 exacto', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fuse-courier-doc-'));
    try {
      const storage = new DocumentStorageService(tmpDir);
      const { controller } = make(
        {
          shipping_carrier: 'olva',
          shipping_guide_number: GUIDE,
          shipping_document_url: buildShippingDocReference('order-1/deadbeef.pdf'),
        },
        { storage },
      );

      const status: CourierDocumentStatusResponse = await controller.courierDocumentStatus(ORDER);
      expect(status).toMatchObject({
        orderNumber: ORDER,
        carrier: 'olva',
        guideNumber: GUIDE,
        available: false,
        reason: 'documento_no_disponible',
      });

      await expect(controller.courierDocument(ORDER, {} as any)).rejects.toThrow(
        new NotFoundException(
          `OLVA_DOCUMENT_UNAVAILABLE: la guía ${GUIDE} no tiene documento persistido de la courier.`,
        ),
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('OLVA without persisted document (#1731): returns documento_no_disponible and bytes endpoint preserves exact 404', async () => {
    const { controller } = make({
      shipping_carrier: 'olva',
      shipping_guide_number: GUIDE,
      shipping_document_url: null,
    });
    const res: CourierDocumentStatusResponse = await controller.courierDocumentStatus(ORDER);
    expect(res).toMatchObject({
      orderNumber: ORDER,
      carrier: 'olva',
      guideNumber: GUIDE,
      available: false,
      reason: 'documento_no_disponible',
    });

    await expect(controller.courierDocument(ORDER, {} as any)).rejects.toThrow(
      new NotFoundException(
        `OLVA_DOCUMENT_UNAVAILABLE: la guía ${GUIDE} no tiene documento persistido de la courier.`,
      ),
    );
  });

  it('Shalom with OSE and token is available with reason ok without downloading label bytes or leaking token', async () => {
    const http = {
      post: jest.fn().mockResolvedValue({ data: { token: 'signed-secret-token' } }),
      getBinary: jest.fn(),
    };
    const { controller } = make(
      { shipping_carrier: 'shalom', shipping_guide_number: '105008301', shipping_ose_id: '777' },
      { http },
    );
    const res: CourierDocumentStatusResponse = await controller.courierDocumentStatus(ORDER);
    expect(res).toEqual({
      orderNumber: ORDER,
      carrier: 'shalom',
      guideNumber: '105008301',
      available: true,
      reason: 'ok',
    });
    expect(http.post).toHaveBeenCalledWith('/rotulo/token', { ose_id: 777 });
    expect(http.getBinary).not.toHaveBeenCalled();
    expect(JSON.stringify(res)).not.toContain('signed-secret-token');
  });


  it('Shalom without resolvable OSE returns documento_no_disponible and preserves exact 404 on bytes endpoint', async () => {
    const { controller, http } = make({
      shipping_carrier: 'shalom',
      shipping_guide_number: '105008301',
      shipping_ose_id: null,
    });
    const res: CourierDocumentStatusResponse = await controller.courierDocumentStatus(ORDER);
    expect(res).toMatchObject({
      orderNumber: ORDER,
      carrier: 'shalom',
      guideNumber: '105008301',
      available: false,
      reason: 'documento_no_disponible',
    });
    expect(http.post).not.toHaveBeenCalled();

    await expect(controller.courierDocument(ORDER, {} as any)).rejects.toThrow(
      new NotFoundException(
        'SHALOM_OSE_ID_UNAVAILABLE: la guía 105008301 no aparece en los listados del portal ' +
          '(voucher/tracking/history/account/orders) y no tiene OSE id persistido: no se pide ' +
          'un rótulo con un id inventado.',
      ),
    );
  });

  it('Shalom without token returns documento_no_disponible', async () => {
    const http = {
      post: jest.fn().mockResolvedValue({ data: {} }),
      getBinary: jest.fn(),
    };
    const { controller } = make(
      { shipping_carrier: 'shalom', shipping_guide_number: '105008301', shipping_ose_id: '777' },
      { http },
    );
    const res: CourierDocumentStatusResponse = await controller.courierDocumentStatus(ORDER);
    expect(res).toMatchObject({
      orderNumber: ORDER,
      carrier: 'shalom',
      guideNumber: '105008301',
      available: false,
      reason: 'documento_no_disponible',
    });
    expect(http.getBinary).not.toHaveBeenCalled();
  });

  it('explicit expiry message from portal returns documento_expirado without leaking courier payload', async () => {
    const http = {
      post: jest.fn().mockResolvedValue({
        status: 200,
        message: 'El enlace del rótulo ha expirado para la sesión interna',
        data: {},
      }),
      getBinary: jest.fn(),
    };
    const { controller } = make(
      { shipping_carrier: 'shalom', shipping_guide_number: '105008301', shipping_ose_id: '777' },
      { http },
    );
    const res: CourierDocumentStatusResponse = await controller.courierDocumentStatus(ORDER);
    expect(res).toMatchObject({
      orderNumber: ORDER,
      carrier: 'shalom',
      guideNumber: '105008301',
      available: false,
      reason: 'documento_expirado',
    });
    expect(res.message).toBeTruthy();
    expect(res.message).not.toContain('sesión interna');
  });

  it('explicit HTTP 410 from portal returns documento_expirado', async () => {
    const http = {
      post: jest.fn().mockRejectedValue(new HttpException('Document expired', 410)),
      getBinary: jest.fn(),
    };
    const { controller } = make(
      { shipping_carrier: 'shalom', shipping_guide_number: '105008301', shipping_ose_id: '777' },
      { http },
    );
    const res: CourierDocumentStatusResponse = await controller.courierDocumentStatus(ORDER);
    expect(res).toMatchObject({
      orderNumber: ORDER,
      carrier: 'shalom',
      guideNumber: '105008301',
      available: false,
      reason: 'documento_expirado',
    });
  });
});
