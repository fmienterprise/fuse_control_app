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
  assertFlowReversible,
  buildFlowAuditSnapshot,
  loadFullFlowOrder,
  runWithTransactionalAudit,
} from './flow-audit-snapshot';
import { writeTypedState } from '../../sales/application/dual-write-orders.service';

export interface RevertFlowInput {
  reason?: string;
  /**
   * When true and a shipping order (45/50) was operationally switched to
   * `store_pickup`, clears `delivery_mode` back to shipping.
   */
  restoreShipping?: boolean;
  /**
   * When true and a pickup order (49/51) was operationally switched to
   * shipping, clears `delivery_mode` back to native store pickup.
   */
  restorePickup?: boolean;
}

export interface RevertFlowResult {
  success: boolean;
  orderNumber: string;
  previousFlowState: string | null;
  previousGuideNumber: string | null;
  shippingFlowState: null;
  deliveryMode: string | null;
}

const REVERTABLE_FLOW_STATES = new Set<string>([
  SALES_FLOW_STATES.QUOTE_CONFIRMED,
  'GUIDE_EMITTED',
  SALES_FLOW_STATES.PREPARED,
]);

const FINAL_FLOW_STATES = new Set<string>([
  SALES_FLOW_STATES.DISPATCHED,
  SALES_FLOW_STATES.DELIVERED_STORE,
]);

/**
 * POST /api/sales/orders/:orderId/revert-flow
 *
 * Reverts an order back to its initial operational phase (pre-quote for
 * shipping; pre-prepare for pickup) strictly BEFORE dispatch/delivery (no
 * BSale DC01 cross yet). Saves a full, immutable operational snapshot inside
 * the same DB transaction so zero data is ever lost for audit.
 */
@Injectable()
export class RevertFlowAction {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogWriter,
  ) {}

  async execute(
    orderId: string,
    body: RevertFlowInput,
    user?: AuthUser,
  ): Promise<RevertFlowResult> {
    const order = await loadFullFlowOrder(this.prisma, orderId);

    const state = String(order.state ?? '').toUpperCase();
    const errorCode = String(order.errorCode ?? '').toUpperCase();
    if (state === 'FAILED' || errorCode === 'BSALE_VOIDED') {
      throw new BadRequestException(
        `${order.orderNumber} está anulado: no se puede retroceder su flujo operativo.`,
      );
    }

    const currentFlow = String(order.shipping_flow_state ?? '').trim() || null;
    const dispatchSerial = String(order.shipping_dispatch_serial ?? '').trim();
    if ((currentFlow && FINAL_FLOW_STATES.has(currentFlow)) || dispatchSerial) {
      throw new BadRequestException(
        `${order.orderNumber} ya fue despachado o entregado en mostrador` +
          (dispatchSerial ? ` (${dispatchSerial})` : '') +
          ': no se puede retroceder porque ya tiene cruce con BSale.',
      );
    }

    const docType = Number(order.documentTypeId);
    const currentDeliveryMode = String(order.delivery_mode ?? '').trim() || null;
    const restoreShipping =
      body?.restoreShipping === true &&
      currentDeliveryMode === 'store_pickup' &&
      !isPickupDocumentType(docType);
    const restorePickup =
      body?.restorePickup === true &&
      isPickupDocumentType(docType) &&
      !isOperationalPickup(docType, currentDeliveryMode);

    if (!currentFlow && !restoreShipping && !restorePickup) {
      throw new BadRequestException(
        `${order.orderNumber} ya está en la fase inicial: no hay pasos por retroceder.`,
      );
    }

    if (currentFlow && !REVERTABLE_FLOW_STATES.has(currentFlow)) {
      throw new BadRequestException(
        `No se puede retroceder ${order.orderNumber} desde el estado ${currentFlow}.`,
      );
    }

    const reason = String(body?.reason ?? '').trim();
    if (reason.length < 5) {
      throw new BadRequestException(
        'Indica el motivo del retroceso (mínimo 5 caracteres).',
      );
    }

    const nextDeliveryMode =
      restoreShipping || restorePickup ? null : currentDeliveryMode;
    const nextIsPickup = isOperationalPickup(docType, nextDeliveryMode);
    const nextCarrier = nextIsPickup ? 'recojo' : null;
    const previousGuide = String(order.shipping_guide_number ?? '').trim() || null;
    const previousSnapshot = buildFlowAuditSnapshot(order);

    const actionText = restoreShipping
      ? `Pedido devuelto a flujo de envío (fase inicial) — Motivo: ${reason}`
      : restorePickup
        ? `Pedido devuelto a Recojo en tienda (fase inicial) — Motivo: ${reason}`
        : `Flujo retrocedido a fase inicial${previousGuide ? ` (guía previa ${previousGuide})` : ''} — Motivo: ${reason}`;

    await runWithTransactionalAudit(
      this.prisma,
      this.audit,
      {
        user,
        actionCode: 'SHIPPING_FLOW_REVERTED',
        targetRef: order.id,
        payloadDiff: {
          orderNumber: order.orderNumber,
          bsaleSerialNumber: order.bsaleSerialNumber ?? null,
          previousFlowState: currentFlow,
          previousCarrier: order.shipping_carrier ?? null,
          previousGuideNumber: previousGuide,
          previousSecurityCode: order.shipping_security_code ?? null,
          previousResponsibleName: order.responsibleName ?? null,
          previousDeliveryMode: currentDeliveryMode,
          nextDeliveryMode,
          restoreShipping,
          restorePickup,
          previousSnapshot,
          reason,
          text: actionText,
        },
      },
      async (tx) => {
        // CAS tipado (reemplaza al WHERE del UPDATE legado retirado): el
        // pedido no puede haber pasado a estado final mientras se procesaba.
        await assertFlowReversible(
          tx,
          orderId,
          `${order.orderNumber} cambió a un estado final mientras se procesaba el retroceso.`,
        );

        // Fase 4/contract §4.2: la limpieza es 100% tipada — todas las
        // columnas del SET anterior eran dropeadas; `orders_journal` solo
        // conserva el pisón de keep-list `updatedAt` de siempre.
        await writeTypedState(tx, orderId, {
          groups: [
            'flowState', 'carrier', 'guide', 'codes', 'document', 'emission',
            'tracking', 'quote', 'prepared', 'deliveryMode',
          ],
          values: {
            flowState: null,
            carrier: nextCarrier,
            guideNumber: null,
            courierVerificationCode: null,
            pickupPin: null,
            documentStorageKey: null,
            documentSha256: null,
            courierOseId: null,
            emissionSource: null,
            emittedAt: null,
            trackingSnapshot: null,
            // El legado solo limpiaba bulto/zona/tarifa (§4.1): courier,
            // hint y choice* se conservan de la fila viva.
            quote: { bulto: null, zona: null, tariffPen: null },
            preparedBy: null,
            preparedAt: null,
            deliveryMode: nextDeliveryMode,
          },
        });
        await tx.$executeRaw`
          UPDATE orders_journal
             SET "updatedAt" = NOW()
           WHERE id = ${orderId}::uuid
        `;
      },
    );

    return {
      success: true,
      orderNumber: order.orderNumber,
      previousFlowState: currentFlow,
      previousGuideNumber: previousGuide,
      shippingFlowState: null,
      deliveryMode: nextDeliveryMode,
    };
  }
}
