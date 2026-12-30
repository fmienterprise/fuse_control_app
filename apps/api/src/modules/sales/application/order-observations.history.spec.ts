import { NotFoundException } from '@nestjs/common';
import { OrderObservationsService } from './order-observations.service';

/**
 * T41 (S1) — Rendimiento API / BURRADA #1: `history(orderId)`
 * (GET /api/sales/orders/:id/history, llamado en CADA carga de /sales/view)
 * debe acotar la lectura de envíos al pedido consultado: pasa el
 * `orderNumber` que YA resuelve al puerto `ShippingQueryPort.listShipments`
 * para que el pipeline de envíos procese UN solo pedido en lugar de la
 * tabla completa (4 full-table scans por historial).
 */
describe('OrderObservationsService.history — lectura de envíos acotada al pedido (T41)', () => {
  let service: OrderObservationsService;
  let journal: any;
  let audit: { write: jest.Mock };
  let shipments: { listShipments: jest.Mock };

  const order = {
    id: 'order-uuid-1',
    orderNumber: '#1727',
    createdAt: new Date('2026-11-21T10:00:00.000Z'),
  };

  beforeEach(() => {
    journal = {
      findOrderById: jest.fn().mockResolvedValue(order),
      listObservations: jest.fn().mockResolvedValue([]),
      listAuditTrail: jest.fn().mockResolvedValue([]),
    };
    audit = { write: jest.fn() };
    shipments = {
      listShipments: jest.fn().mockResolvedValue({ total: 0, items: [] }),
    };
    service = new OrderObservationsService(journal, audit as any, shipments as any);
  });

  it('pasa el orderNumber del pedido a listShipments (lectura acotada, sin tabla completa)', async () => {
    const events = await service.history('order-uuid-1');

    expect(shipments.listShipments).toHaveBeenCalledTimes(1);
    expect(shipments.listShipments).toHaveBeenCalledWith('#1727');
    // El historial sigue fusionando los eventos del pedido (contrato intacto).
    expect(events).toEqual([
      {
        when: '2026-11-21T10:00:00.000Z',
        what: 'Orden registrada en FUSE',
        who: 'Sistema',
        source: 'Sistema',
      },
    ]);
  });

  it('pedido sin orderNumber → conserva el llamado sin alcance (comportamiento completo previo)', async () => {
    journal.findOrderById.mockResolvedValue({ ...order, orderNumber: null });

    await service.history('order-uuid-1');

    expect(shipments.listShipments).toHaveBeenCalledWith(undefined);
  });

  it('pedido inexistente → 404 sin tocar el puerto de envíos', async () => {
    journal.findOrderById.mockResolvedValue(null);

    await expect(service.history('nope')).rejects.toBeInstanceOf(NotFoundException);
    expect(shipments.listShipments).not.toHaveBeenCalled();
  });
});
