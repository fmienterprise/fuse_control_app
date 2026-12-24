import { ShippingQueryAdapter } from './shipping-query.adapter';
import { ShipmentMapperService } from '../../shipping/infrastructure/shipment-mapper.service';

/**
 * G-03 — el adaptador delega en `ShipmentMapperService.listShipments` con el
 * MISMO argumento y devuelve EXACTAMENTE la misma lista (timeline courier
 * incluido): el historial fusionado no cambia.
 */
describe('ShippingQueryAdapter (G-03 — puerto de consulta de envíos)', () => {
  let shipments: { listShipments: jest.Mock };
  let adapter: ShippingQueryAdapter;

  const panel = {
    total: 1,
    items: [
      {
        orderNumber: '#1727',
        updatedAt: '2026-11-23T10:00:00.000Z',
        carrier: 'shalom',
        timeline: [{ title: 'Guía emitida', detail: 'S001-1' }],
      },
    ],
  };

  beforeEach(() => {
    shipments = { listShipments: jest.fn().mockResolvedValue(panel) };
    adapter = new ShippingQueryAdapter(shipments as unknown as ShipmentMapperService);
  });

  it('listShipments sin argumento delega la MISMA llamada y devuelve la MISMA lista', async () => {
    const result = await adapter.listShipments();

    expect(shipments.listShipments).toHaveBeenCalledTimes(1);
    expect(shipments.listShipments.mock.calls[0][0]).toBeUndefined();
    expect(result).toBe(panel);
  });

  it('listShipments propaga el orderNumber cuando se pide un pedido concreto', async () => {
    await adapter.listShipments('#1727');

    expect(shipments.listShipments).toHaveBeenCalledWith('#1727');
  });
});
