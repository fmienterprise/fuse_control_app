import { Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import {
  fraudHoldActor,
  fraudHoldAuditText,
  fraudHoldReason,
  fraudHoldResponse,
} from '../domain/fraud-hold';
import { SHIPPING_AUDIT_PORT, ShippingAuditPort } from './ports/shipping-audit.port';
import { SHIPPING_DATA_PORT, ShippingDataPort } from './ports/shipping-data.port';

/**
 * HU-007 CA-5 — RETENCIÓN POR CONTRACARGO persistida (columna añadida con
 * SQL plano `fraud_hold`). Acción de OWNER/SUPER_ADMIN/OPERATOR, auditada con quién
 * y cuándo. Mientras el pedido esté retenido NO se emite guía ni se
 * despacha (guards en emit-guide/register-guide/dispatch/emisión).
 * Devuelve lo PERSISTIDO (nunca el eco del request).
 */
@Injectable()
export class FraudHoldUseCase {
  private readonly logger = new Logger(FraudHoldUseCase.name);

  constructor(
    @Inject(SHIPPING_DATA_PORT) private readonly data: ShippingDataPort,
    @Optional() @Inject(SHIPPING_AUDIT_PORT) private readonly audit?: ShippingAuditPort,
  ) {}

  async execute(
    id: string,
    held: boolean,
    reason: string | undefined,
    user?: AuthUser,
  ) {
    const order = await this.data.findOrderRef(id);
    if (!order) {
      throw new NotFoundException(`${id}: pedido no encontrado.`);
    }

    const actor = fraudHoldActor(user);
    const cleanReason = fraudHoldReason(held, reason);

    await this.data.applyFraudHold(order.id, { held, reason: cleanReason, actor });

    const persisted = await this.data.getFraudHold(order.id);

    await this.audit?.write({
      userId: user?.id ?? null,
      actorRole: user?.role || 'Sistema',
      actionCode: held ? 'ORDER_FRAUD_HELD' : 'ORDER_FRAUD_RELEASED',
      targetRef: order.id,
      payloadDiff: {
        orderNumber: order.orderNumber,
        ...(held
          ? {
              reason: cleanReason,
              text: fraudHoldAuditText(held, cleanReason),
            }
          : { text: fraudHoldAuditText(held, null) }),
      },
    });

    this.logger.log(
      `[ANTIFRAUDE] ${held ? 'RETENCIÓN' : 'LIBERACIÓN'} de contracargo en ${
        order.orderNumber
      } por ${user?.email || 'sistema'}.`,
    );

    return {
      success: true,
      id: order.id,
      orderNumber: order.orderNumber,
      ...fraudHoldResponse(persisted, held),
    };
  }
}
