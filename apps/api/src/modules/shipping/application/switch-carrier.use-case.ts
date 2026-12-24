import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import {
  INVALID_CARRIER_MESSAGE,
  carrierSwitchAuditText,
  carrierSwitchRejection,
  carrierSwitchSuccessMessage,
  parseRequestedCarrier,
} from '../domain/carrier-switch';
import { SHIPPING_AUDIT_PORT, ShippingAuditPort } from './ports/shipping-audit.port';
import { SHIPPING_DATA_PORT, ShippingDataPort } from './ports/shipping-data.port';
import { DualWriteOrdersService } from '../../sales/application/dual-write-orders.service';

/**
 * T28 — cambio de courier ANTES de emitir la guía (solo envíos pendientes).
 *
 * Antes devolvía `{success:true}` SIN escribir nada: el listado seguía con
 * la courier anterior y el panel fabricated un número de guía nuevo — la
 * divergencia que reportó el usuario con #1731. Ahora:
 *   · persiste `shipping_carrier` en orders_journal (fuente única),
 *   · lo deja auditado en el historial de la venta,
 *   · con guía ya emitida / recojo / courier inválido → 400 honesto:
 *     FUSE jamás cambia la courier de una guía que ya existe.
 */
@Injectable()
export class SwitchCarrierUseCase {
  private readonly logger = new Logger(SwitchCarrierUseCase.name);

  constructor(
    @Inject(SHIPPING_DATA_PORT) private readonly data: ShippingDataPort,
    @Optional() @Inject(SHIPPING_AUDIT_PORT) private readonly audit?: ShippingAuditPort,
    /** Fase 2 (T4) — espejo orders/order_shipments (opcional: tests legados sin él). */
    @Optional() private readonly dualWrite?: DualWriteOrdersService,
  ) {}

  async execute(id: string, rawCarrier: string | undefined, user?: AuthUser) {
    const carrier = parseRequestedCarrier(rawCarrier);
    if (!carrier) {
      throw new BadRequestException(INVALID_CARRIER_MESSAGE);
    }

    const order = await this.data.findCarrierSwitchRow(id);
    if (!order) {
      throw new NotFoundException(`${id}: pedido no encontrado.`);
    }

    const rejection = carrierSwitchRejection({
      orderNumber: order.orderNumber,
      documentTypeId: order.documentTypeId,
      delivery_mode: order.delivery_mode,
      shipping_carrier: order.shipping_carrier,
      shipping_guide_number: order.shipping_guide_number,
    });
    if (rejection) {
      throw new BadRequestException(rejection);
    }

    await this.data.setShippingCarrier(order.id, carrier);

    await this.audit?.write({
      userId: user?.id ?? null,
      actorRole: user?.role || 'Sistema',
      actionCode: 'CARRIER_SWITCHED',
      targetRef: order.id,
      payloadDiff: {
        orderNumber: order.orderNumber,
        carrier,
        previousCarrier: order.shipping_carrier ?? null,
        text: carrierSwitchAuditText(carrier),
      },
    });

    // Fase 2 (T4) — dual-write: shipping_carrier → order_shipments.carrier.
    await this.dualWrite?.syncOrder(order.id);

    return {
      success: true,
      id: order.id,
      orderNumber: order.orderNumber,
      carrier,
      message: carrierSwitchSuccessMessage(carrier),
    };
  }
}
