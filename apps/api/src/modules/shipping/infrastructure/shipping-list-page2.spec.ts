import { OlvaTrackingPort } from './shipping.controller';
import {
  makeListShipmentsController,
  makeTrackingControllerWithPrisma,
  makeTypedPrisma,
} from './shipping-tracking.harness';

describe('S33 — Órdenes en página 2+ (ej. TK08-1065) en listShipments(?orderNumber=) y trackingForOrder', () => {
  it('GET /shipping/shipments?orderNumber=TK08-1065 pasa el filtro al mapper y devuelve el envío mapeado', async () => {
    const mappedItem = {
      id: 'ord-tk08-1065',
      orderNumber: 'TK08-1065',
      carrier: 'olva',
      guideNumber: '3287402-26',
    };
    const mapper = {
      listShipments: jest.fn().mockResolvedValue({ total: 1, items: [mappedItem] }),
    };
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([]) };
    const controller = makeListShipmentsController(
      mapper,
      { tierLabel: jest.fn().mockReturnValue(null), defaultPackage: jest.fn() },
      prisma,
    );

    const res = await (controller as any).listShipments('TK08-1065');

    expect(mapper.listShipments).toHaveBeenCalledWith('TK08-1065');
    expect(res.total).toBe(1);
    expect(res.items[0]).toMatchObject({
      orderNumber: 'TK08-1065',
      carrier: 'olva',
      guideNumber: '3287402-26',
    });
  });

  it('trackingForOrder encuentra TK08-1065 por orderNumber o bsaleSerialNumber y devuelve eventos Olva', async () => {
    // Fase 3: la lectura de tracking es tipada (orders + order_shipments);
    // el doble expone el par tipado con la MISMA data legada.
    const prisma = makeTypedPrisma({
      shipping_carrier: 'olva',
      shipping_guide_number: '3287402-26',
      shipping_ose_id: null,
    });
    const olvaPort: OlvaTrackingPort = {
      trackShipment: jest.fn().mockResolvedValue({
        carrier: 'olva',
        tracking_number: '3287402-26',
        remito: '3287402',
        anio: '26',
        status: 'Recepcionado',
        status_raw: 'RECEPCIONADO',
        estimated_delivery: null,
        events: [
          {
            timestamp: '2026-12-04T19:55:36+00:00',
            description: 'Recepcionado',
            location: 'LIMA',
          },
        ],
      }),
    };
    const controller = makeTrackingControllerWithPrisma(prisma, olvaPort);

    const res = await controller.trackingForOrder('TK08-1065');

    // Misma garantía que el SQL crudo anterior: la fila se resuelve también
    // por `bsaleSerialNumber` (no solo por número de pedido).
    const findFirstArgs = prisma.orderJournal.findFirst.mock.calls[0][0];
    expect(findFirstArgs.where.OR).toContainEqual({ bsaleSerialNumber: 'TK08-1065' });
    expect(olvaPort.trackShipment).toHaveBeenCalledWith('3287402-26');
    expect(res.available).toBe(true);
    expect(res.guideNumber).toBe('3287402-26');
    expect(res.events).toHaveLength(1);
  });
});
