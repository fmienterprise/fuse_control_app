import { Injectable } from '@nestjs/common';
import { ShipmentMapperService } from '../../shipping/infrastructure/shipment-mapper.service';
import { ShippingQueryPort } from '../application/order-observations.service';

/**
 * G-03 — adaptador de consulta de envíos: delega en
 * `ShipmentMapperService.listShipments` con el MISMO argumento y devuelve
 * EXACTAMENTE la misma lista (timeline courier incluido), sin alterar el
 * servicio de shipping.
 */
@Injectable()
export class ShippingQueryAdapter implements ShippingQueryPort {
  constructor(private readonly shipments: ShipmentMapperService) {}

  listShipments(orderNumber?: string) {
    return this.shipments.listShipments(orderNumber);
  }
}
