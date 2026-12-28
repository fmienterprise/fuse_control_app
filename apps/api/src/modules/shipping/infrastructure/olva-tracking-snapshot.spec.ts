import { OlvaTrackingPort } from './shipping.controller';
import { OlvaWafBlockedError } from '../../../shared/adapters/olva/olva-shipping.adapter';
import {
  makeOlvaSnapshotController,
  makeTrackingControllerWithPrisma,
  makeTypedPrisma,
} from './shipping-tracking.harness';

describe('S35-API — Detección WAF Olva + snapshot desde extensión FUSE × Olva', () => {
  it('devuelve reason:bloqueado_por_waf con trackingUrl cuando Olva responde WAF 202 y no hay snapshot en BD', async () => {
    const prisma = makeTypedPrisma({
      shipping_carrier: 'olva',
      shipping_guide_number: '3287402',
      shipping_ose_id: null,
      shipping_tracking_snapshot: null,
    });
    const olvaPort: OlvaTrackingPort = {
      trackShipment: jest.fn().mockRejectedValue(new OlvaWafBlockedError('HTTP 202 sgcaptcha', 202)),
    };
    const controller = makeTrackingControllerWithPrisma(prisma, olvaPort);

    const shortYear = new Date().getFullYear().toString().slice(-2);
    const res = await controller.trackingForOrder('TK08-1065');

    expect(res.available).toBe(false);
    expect(res.reason).toBe('bloqueado_por_waf');
    expect(res.guideNumber).toBe(`3287402-${shortYear}`);
    expect((res as any).trackingUrl).toBe(
      `https://tracking.olvacourier.com/?q=${encodeURIComponent(`3287402-${shortYear}`)}`,
    );
  });

  it('sirve shipping_tracking_snapshot persistido cuando live tracking falla por WAF 202 o devuelve null', async () => {
    const snapshot = {
      trackingNumber: '3287402-26',
      status: 'Recepcionado',
      statusLabel: 'Recepcionado',
      estimatedDelivery: null,
      events: [{ at: '2026-12-04T19:55:36+00:00', description: 'Recepcionado', location: 'LIMA' }],
      source: 'fuse_x_olva_extension',
      syncedAt: '2026-12-06T00:10:00.000Z',
    };
    const prisma = makeTypedPrisma({
      shipping_carrier: 'olva',
      shipping_guide_number: '3287402-26',
      shipping_ose_id: null,
      shipping_tracking_snapshot: snapshot,
    });
    const olvaWaf: OlvaTrackingPort = {
      trackShipment: jest.fn().mockRejectedValue(new OlvaWafBlockedError()),
    };
    const controllerWaf = makeTrackingControllerWithPrisma(prisma, olvaWaf);

    const resWaf = await controllerWaf.trackingForOrder('TK08-1065');
    expect(resWaf).toMatchObject({
      available: true,
      orderNumber: 'TK08-1065',
      carrier: 'olva',
      guideNumber: '3287402-26',
      trackingUrl: 'https://tracking.olvacourier.com/?q=3287402-26',
      status: 'Recepcionado',
      statusLabel: 'Recepcionado',
      source: 'fuse_x_olva_extension',
      syncedAt: '2026-12-06T00:10:00.000Z',
      events: [{ at: '2026-12-04T19:55:36+00:00', description: 'Recepcionado', location: 'LIMA' }],
    });

    const olvaNull: OlvaTrackingPort = { trackShipment: jest.fn().mockResolvedValue(null) };
    const controllerNull = makeTrackingControllerWithPrisma(prisma, olvaNull);
    const resNull = await controllerNull.trackingForOrder('TK08-1065');
    expect(resNull.available).toBe(true);
    expect((resNull as any).source).toBe('fuse_x_olva_extension');
  });

  it('POST /shipments/:orderNumber/olva-tracking-snapshot normaliza rawPayload real de Olva y persiste shipping_tracking_snapshot en JSONB', async () => {
    const order = { id: 'uuid-1065', orderNumber: 'TK08-1065' };
    const prisma = {
      ...makeTypedPrisma({ shipping_guide_number: '3287402-26', shipping_carrier: 'olva' }),
      orderJournal: {
        findMany: jest.fn().mockResolvedValue([order]),
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: order.id, salesId: 'SALES-1065', orderNumber: 'TK08-1065' }),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    const audit = { write: jest.fn().mockResolvedValue(undefined) };
    const controller = makeOlvaSnapshotController(prisma, audit);

    const res = await (controller as any).saveOlvaTrackingSnapshot(
      'TK08-1065',
      {
        rawPayload: {
          success: true,
          data: {
            tracking: { number: '26-03287402', destinationAddress: 'LINCE, LIMA' },
            currentStatus: { code: 'RECEPCIONADO', name: 'Recepcionado', date: '2026-12-04T19:55:36+00:00' },
            timeline: [
              { code: 'ORIGEN', name: 'Origen', legend: 'En curso', completed: false, macro: { detail: 'LIMA' } },
            ],
          },
        },
      },
      { id: 'u1', email: 'op@fuse.test', role: 'OPERATOR' } as any,
    );

    expect(res).toMatchObject({
      ok: true,
      orderNumber: 'TK08-1065',
      trackingNumber: '3287402-26',
      status: 'Recepcionado',
    });
    expect(res.eventsCount).toBeGreaterThanOrEqual(2);
    expect(typeof res.syncedAt).toBe('string');
    // Contract §4.2: shipping_tracking_snapshot es columna dropeada — el
    // legado solo conserva el pisón de keep-list `updatedAt`; el snapshot
    // vive en order_shipments.tracking_snapshot (JSONB tipado).
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const sql = String(prisma.$executeRaw.mock.calls[0][0].join('?'));
    expect(sql).toContain('"updatedAt"');
    expect(sql).not.toContain('shipping_tracking_snapshot');
    const typedWrites = [
      ...prisma.orderShipment.upsert.mock.calls.map((c: any) => c[0].create),
      ...prisma.orderShipment.update.mock.calls.map((c: any) => c[0].data),
    ];
    expect(typedWrites).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          trackingSnapshot: expect.objectContaining({
            trackingNumber: '3287402-26',
            status: 'Recepcionado',
            source: 'fuse_x_olva_extension',
          }),
        }),
      ]),
    );
  });
});
