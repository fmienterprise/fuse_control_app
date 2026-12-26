import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import {
  isOperationalPickup,
  isPickupDocumentType,
} from '../../../shared/utils/bsale-document-type';
import { SALES_FLOW_STATES } from './sales-flow-persistence';
import {
  buildFlowAuditSnapshot,
  loadFullFlowOrder,
  runWithTransactionalAudit,
} from './flow-audit-snapshot';
import { writeTypedState } from '../../sales/application/dual-write-orders.service';

export interface SwitchToShippingInput {
  reason?: string;
  customerAddress?: string;
  customerDistrict?: string;
  customerProvince?: string;
}

export interface SwitchToShippingResult {
  success: boolean;
  orderNumber: string;
  deliveryMode: 'shipping_override';
  shippingFlowState: null;
}

const FINAL_FLOW_STATES = new Set<string>([
  SALES_FLOW_STATES.DISPATCHED,
  SALES_FLOW_STATES.DELIVERED_STORE,
]);

/**
 * POST /api/sales/orders/:orderId/switch-to-shipping
 *
 * Operationally switches ANY pre-delivery Store Pickup order (doc 49 Shopify
 * Web RT OR doc 51 BSale Redes RT LN, e.g. TK09-1110) to Courier Shipping
 * (`delivery_mode = 'shipping_override'`) without voiding or altering the
 * fiscal BSale document. Preserves or updates customer address/district and
 * writes a full transactional audit snapshot.
 */
@Injectable()
export class SwitchToShippingFlowAction {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogWriter,
  ) {}

  async execute(
    orderId: string,
    body: SwitchToShippingInput,
    user?: AuthUser,
  ): Promise<SwitchToShippingResult> {
    const order = await loadFullFlowOrder(this.prisma, orderId);

    const state = String(order.state ?? '').toUpperCase();
    const errorCode = String(order.errorCode ?? '').toUpperCase();
    if (state === 'FAILED' || errorCode === 'BSALE_VOIDED') {
      throw new BadRequestException(
        `${order.orderNumber} está anulado: no se puede cambiar a Envío.`,
      );
    }

    const docType = Number(order.documentTypeId);
    const currentDeliveryMode = String(order.delivery_mode ?? '').trim() || null;
    if (!isOperationalPickup(docType, currentDeliveryMode)) {
      throw new BadRequestException(
        `${order.orderNumber} ya está configurado como Envío.`,
      );
    }

    if (!isPickupDocumentType(docType) && ![45, 50].includes(docType)) {
      throw new BadRequestException(
        `${order.orderNumber} (documento ${docType}) no es elegible para flujo de Envío.`,
      );
    }

    const currentFlow = String(order.shipping_flow_state ?? '').trim() || null;
    const dispatchSerial = String(order.shipping_dispatch_serial ?? '').trim();
    if ((currentFlow && FINAL_FLOW_STATES.has(currentFlow)) || dispatchSerial) {
      throw new BadRequestException(
        `${order.orderNumber} ya fue entregado en mostrador` +
          (dispatchSerial ? ` (${dispatchSerial})` : '') +
          ': no se puede cambiar a Envío porque ya tiene cruce con BSale.',
      );
    }

    const reason = String(body?.reason ?? '').trim();
    if (reason.length < 5) {
      throw new BadRequestException(
        'Indica el motivo del cambio a Envío (mínimo 5 caracteres).',
      );
    }

    const nextAddress =
      String(body?.customerAddress ?? '').trim() ||
      String(order.customer_address ?? '').trim();
    const nextDistrict =
      String(body?.customerDistrict ?? '').trim() ||
      String(order.customer_district ?? '').trim() ||
      null;
    const nextProvince =
      String(body?.customerProvince ?? '').trim() ||
      String(order.customer_province ?? '').trim() ||
      null;

    if (!nextAddress) {
      throw new BadRequestException(
        'Indica la dirección de envío del cliente antes de cambiar a Envío.',
      );
    }

    // If this order was originally a shipping doc (45/50) switched to store_pickup,
    // clear delivery_mode back to null; if born as RT (49/51), set shipping_override.
    const targetDeliveryMode = isPickupDocumentType(docType)
      ? 'shipping_override'
      : null;
    const previousSnapshot = buildFlowAuditSnapshot(order);

    await runWithTransactionalAudit(
      this.prisma,
      this.audit,
      {
        user,
        actionCode: 'DELIVERY_MODE_CHANGED_TO_SHIPPING',
        targetRef: order.id,
        payloadDiff: {
          orderNumber: order.orderNumber,
          bsaleSerialNumber: order.bsaleSerialNumber ?? null,
          documentTypeId: docType,
          previousDeliveryMode: currentDeliveryMode,
          nextDeliveryMode: targetDeliveryMode,
          previousFlowState: currentFlow,
          customerAddress: nextAddress,
          customerDistrict: nextDistrict,
          customerProvince: nextProvince,
          previousSnapshot,
          reason,
          text: `Cambiado de Recojo en tienda a Envío (${nextAddress}${nextDistrict ? ` · ${nextDistrict}` : ''}) — Motivo: ${reason}`,
        },
      },
      async (tx) => {
        const updated = await tx.$executeRaw`
          UPDATE orders_journal
             SET delivery_mode = ${targetDeliveryMode},
                 delivery_courier = NULL,
                 delivery_branch_id = NULL,
                 delivery_branch_name = NULL,
                 delivery_branch_address = NULL,
                 delivery_branch_department = NULL,
                 shipping_carrier = NULL,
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
                 customer_address = ${nextAddress},
                 customer_district = COALESCE(${nextDistrict}, customer_district),
                 customer_province = COALESCE(${nextProvince}, customer_province),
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

        // Fase 4: el MISMO cambio (incluida la dirección) en el modelo tipado.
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
      deliveryMode: 'shipping_override',
      shippingFlowState: null,
    };
  }
}
