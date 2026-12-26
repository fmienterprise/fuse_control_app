import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import {
  isOperationalPickup,
  isOperationalShipping,
} from '../../../shared/utils/bsale-document-type';
import { SALES_FLOW_STATES } from './sales-flow-persistence';
import {
  buildFlowAuditSnapshot,
  loadFullFlowOrder,
  runWithTransactionalAudit,
} from './flow-audit-snapshot';
import { writeTypedState } from '../../sales/application/dual-write-orders.service';

export interface SwitchToPickupInput {
  reason?: string;
}

export interface SwitchToPickupResult {
  success: boolean;
  orderNumber: string;
  deliveryMode: 'store_pickup';
  shippingFlowState: null;
  previousGuideNumber: string | null;
}

const FINAL_FLOW_STATES = new Set<string>([
  SALES_FLOW_STATES.DISPATCHED,
  SALES_FLOW_STATES.DELIVERED_STORE,
]);

/**
 * POST /api/sales/orders/:orderId/switch-to-pickup
 *
 * Operationally switches a pre-dispatch shipping order (document types 45/50)
 * to Store Pickup (`delivery_mode = 'store_pickup'`, `shipping_carrier = 'recojo'`)
 * without modifying or voiding the fiscal BSale document. Preserves a full
 * transactional audit snapshot of all cleared fields.
 */
@Injectable()
export class SwitchToPickupFlowAction {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogWriter,
  ) {}

  async execute(
    orderId: string,
    body: SwitchToPickupInput,
    user?: AuthUser,
  ): Promise<SwitchToPickupResult> {
    const order = await loadFullFlowOrder(this.prisma, orderId);

    const state = String(order.state ?? '').toUpperCase();
    const errorCode = String(order.errorCode ?? '').toUpperCase();
    if (state === 'FAILED' || errorCode === 'BSALE_VOIDED') {
      throw new BadRequestException(
        `${order.orderNumber} está anulado: no se puede cambiar a Recojo en tienda.`,
      );
    }

    const docType = Number(order.documentTypeId);
    const currentDeliveryMode = String(order.delivery_mode ?? '').trim() || null;
    if (isOperationalPickup(docType, currentDeliveryMode)) {
      throw new BadRequestException(
        `${order.orderNumber} ya está configurado como Recojo en tienda.`,
      );
    }

    if (!isOperationalShipping(docType, currentDeliveryMode)) {
      throw new BadRequestException(
        `${order.orderNumber} (documento ${docType}) no es un pedido de envío elegible para Recojo en tienda.`,
      );
    }

    const currentFlow = String(order.shipping_flow_state ?? '').trim() || null;
    const dispatchSerial = String(order.shipping_dispatch_serial ?? '').trim();
    if ((currentFlow && FINAL_FLOW_STATES.has(currentFlow)) || dispatchSerial) {
      throw new BadRequestException(
        `${order.orderNumber} ya fue despachado` +
          (dispatchSerial ? ` (${dispatchSerial})` : '') +
          ': no se puede cambiar a Recojo en tienda porque ya tiene cruce con BSale.',
      );
    }

    const reason = String(body?.reason ?? '').trim();
    if (reason.length < 5) {
      throw new BadRequestException(
        'Indica el motivo del cambio a Recojo en tienda (mínimo 5 caracteres).',
      );
    }

    const previousGuide = String(order.shipping_guide_number ?? '').trim() || null;
    const previousSnapshot = buildFlowAuditSnapshot(order);

    await runWithTransactionalAudit(
      this.prisma,
      this.audit,
      {
        user,
        actionCode: 'DELIVERY_MODE_CHANGED_TO_PICKUP',
        targetRef: order.id,
        payloadDiff: {
          orderNumber: order.orderNumber,
          bsaleSerialNumber: order.bsaleSerialNumber ?? null,
          documentTypeId: docType,
          previousDeliveryMode: currentDeliveryMode,
          previousFlowState: currentFlow,
          previousCarrier: order.shipping_carrier ?? null,
          previousGuideNumber: previousGuide,
          previousResponsibleName: order.responsibleName ?? null,
          previousSnapshot,
          reason,
          text: `Cambiado de Envío a Recojo en tienda${previousGuide ? ` (guía previa ${previousGuide} descartada)` : ''} — Motivo: ${reason}`,
        },
      },
      async (tx) => {
        const updated = await tx.$executeRaw`
          UPDATE orders_journal
             SET delivery_mode = 'store_pickup',
                 delivery_courier = NULL,
                 delivery_branch_id = NULL,
                 delivery_branch_name = NULL,
                 delivery_branch_address = NULL,
                 delivery_branch_department = NULL,
                 shipping_carrier = 'recojo',
                 shipping_flow_state = NULL,
                 shipping_guide_number = NULL,
                 shipping_security_code = NULL,
                 shipping_shalom_clave = NULL,
                 shipping_document_url = NULL,
                 shipping_emitted_at = NULL,
                 shipping_emission_source = NULL,
                 shipping_ose_id = NULL,
                 shipping_tracking_snapshot = NULL,
                 quote_bulto = NULL,
                 quote_zona = NULL,
                 quote_tariff_pen = NULL,
                 "responsibleName" = NULL,
                 "responsibleAt" = NULL,
                 "updatedAt" = NOW()
           WHERE id = ${orderId}::uuid
             AND COALESCE(shipping_flow_state, '') NOT IN ('DISPATCHED', 'DELIVERED_STORE')
             AND COALESCE(shipping_dispatch_serial, '') = ''
        `;

        if (updated === 0) {
          throw new BadRequestException(
            `${order.orderNumber} cambió a un estado final mientras se procesaba el cambio.`,
          );
        }

        // Fase 4: el MISMO cambio en el modelo tipado, dentro del tx.
        await writeTypedState(tx, orderId, {
          groups: [
            'deliveryMode', 'carrier', 'flowState', 'guide', 'codes', 'document',
            'emission', 'tracking', 'quote', 'prepared', 'destination',
          ],
        });
      },
    );

    return {
      success: true,
      orderNumber: order.orderNumber,
      deliveryMode: 'store_pickup',
      shippingFlowState: null,
      previousGuideNumber: previousGuide,
    };
  }
}
