import { BadGatewayException, BadRequestException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import {
  claveUpdateNotConfirmed,
  claveUpdateTransportError,
  guideOrCodeMissingMessage,
  notShalomCarrierMessage,
  shalomClaveFormatError,
  shalomPinRuleError,
} from '../domain/shalom-clave';
import {
  SHALOM_CATALOG_PORT,
  ShalomCatalogPort,
} from './ports/courier-clients.port';
import { SHIPPING_AUDIT_PORT, ShippingAuditPort } from './ports/shipping-audit.port';
import { SHIPPING_DATA_PORT, ShippingDataPort } from './ports/shipping-data.port';
import {
  SHIPPING_SETTINGS_PORT,
  ShippingSettingsPort,
} from './ports/shipping-settings.port';
import { DualWriteOrdersService } from '../../sales/application/dual-write-orders.service';

/**
 * T29 (S25) — Cambiar la clave manual de 4 dígitos en Shalom Y en FUSE.
 * Valida formato de 4 dígitos, verifica orden/courier Shalom/guía/código,
 * llama primero a `shalomPort.updatePickupCode(guideNumber, securityCode, newPin)`
 * y solo si Shalom confirma éxito persiste `shipping_shalom_clave` en `orders_journal`.
 */
@Injectable()
export class UpdateShalomClaveUseCase {
  constructor(
    @Inject(SHIPPING_DATA_PORT) private readonly data: ShippingDataPort,
    @Inject(SHALOM_CATALOG_PORT) private readonly shalomPort: ShalomCatalogPort,
    @Inject(SHIPPING_SETTINGS_PORT) private readonly settings: ShippingSettingsPort,
    @Optional() @Inject(SHIPPING_AUDIT_PORT) private readonly audit?: ShippingAuditPort,
    /** Fase 2 (T4) — espejo orders/order_shipments (opcional: tests legados sin él). */
    @Optional() private readonly dualWrite?: DualWriteOrdersService,
  ) {}

  async execute(orderNumber: string, rawClave: string | undefined, user?: AuthUser) {
    const shalomClave = String(rawClave ?? '').trim();
    const formatError = shalomClaveFormatError(shalomClave);
    if (formatError) {
      throw new BadRequestException(formatError);
    }

    const order = await this.data.findClaveOrder(orderNumber);
    if (!order) {
      throw new NotFoundException(`Orden ${orderNumber} no encontrada`);
    }

    const carrier = String(order.shipping_carrier ?? '').trim().toLowerCase();
    if (carrier !== 'shalom') {
      throw new BadRequestException(notShalomCarrierMessage(order.shipping_carrier));
    }

    const guideNumber = String(order.shipping_guide_number ?? '').trim();
    const securityCode = String(order.shipping_security_code ?? '').trim();
    if (!guideNumber || !securityCode) {
      throw new BadRequestException(guideOrCodeMissingMessage(orderNumber));
    }

    if (typeof this.shalomPort?.updatePickupCode !== 'function') {
      throw new BadGatewayException(
        'SHALOM_PORT_UNAVAILABLE: el adaptador Shalom no soporta actualización de clave.',
      );
    }

    let updated = false;
    try {
      // Contexto de identidad: la courier valida remitente/destinatario,
      // agencias y fecha antes de aceptar la nueva clave (ver flujo real en
      // el adaptador). Lo que no sepamos lo completa el eco del portal.
      const emissionDate = order.shipping_emitted_at
        ? new Date(order.shipping_emitted_at).toISOString().slice(0, 10)
        : null;
      updated = await this.shalomPort.updatePickupCode(guideNumber, securityCode, shalomClave, {
        emissionDate,
        destinatarioDocument: order.customerDniRuc ?? null,
        destinatarioPhone: order.customer_phone ?? null,
        destinationAgencyId: order.delivery_branch_id ?? null,
        remitenteDocument: this.settings.senderDocument(),
        remitentePhone: this.settings.senderPhone(),
      });
    } catch (err: any) {
      throw new BadGatewayException(claveUpdateTransportError(err));
    }

    if (!updated) {
      const pinError = shalomPinRuleError(shalomClave);
      if (pinError) {
        throw new BadRequestException(pinError);
      }
      throw new BadGatewayException(claveUpdateNotConfirmed(guideNumber));
    }

    await this.data.setShalomClave(order.id, shalomClave);

    await this.audit?.write({
      userId: user?.id ?? null,
      actorRole: user?.role || 'Sistema',
      actionCode: 'SHALOM_CLAVE_UPDATED',
      targetRef: order.id,
      payloadDiff: {
        orderNumber,
        guideNumber,
        carrier: 'shalom',
      },
    });

    // Fase 2 (T4) — dual-write: shipping_shalom_clave → order_shipments.pickup_pin.
    await this.dualWrite?.syncOrder(order.id);

    return {
      success: true,
      guideNumber,
      carrier: 'shalom',
      shalomClave,
      message: 'Clave Shalom actualizada exitosamente en Shalom y FUSE',
    };
  }
}
