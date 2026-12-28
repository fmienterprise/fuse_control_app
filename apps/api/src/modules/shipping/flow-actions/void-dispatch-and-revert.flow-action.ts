import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import { ERP_PORT, IErpPort } from '../../../shared/ports/erp.port';
import { isOperationalPickup } from '../../../shared/utils/bsale-document-type';
import { SALES_FLOW_STATES } from './sales-flow-persistence';
import {
  buildFlowAuditSnapshot,
  loadFullFlowOrder,
  runWithTransactionalAudit,
} from './flow-audit-snapshot';
import { writeTypedState } from '../../sales/application/dual-write-orders.service';

export interface VoidDispatchAndRevertInput {
  reason?: string;
}

export interface VoidDispatchAndRevertResult {
  success: boolean;
  orderNumber: string;
  previousFlowState: string | null;
  previousDispatchSerial: string | null;
  voidedShippingIds: number[];
  alreadyVoidedInBsale: boolean;
  shippingFlowState: null;
}

const ADMIN_ROLES = new Set(['SA', 'SUPER_ADMIN', 'OW', 'OWNER', 'ADMIN']);

const FINAL_FLOW_STATES = new Set<string>([
  SALES_FLOW_STATES.DISPATCHED,
  SALES_FLOW_STATES.DELIVERED_STORE,
]);

/**
 * POST /api/sales/orders/:orderId/void-dispatch-and-revert (ADMIN/OWNER only)
 *
 * Escape hatch when an order was marked DISPATCHED / DELIVERED_STORE by mistake
 * and already generated a BSale DC01 shipping:
 *  1. Strictly enforces ADMIN/OWNER role.
 *  2. Calls `DELETE /v1/shippings/:id.json` in BSale first (returns stock to
 *     the office WITHOUT voiding or touching the sale receipt TK08/TK05/TK09).
 *  3. Fail-closed: if BSale rejects the DELETE, leaves `orders_journal` intact.
 *  4. Inside a single DB transaction, saves a full operational snapshot in
 *     `audit_logs` and reverts the order cleanly to phase 1.
 */
@Injectable()
export class VoidDispatchAndRevertFlowAction {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogWriter,
    @Optional() @Inject(ERP_PORT) private readonly erp?: IErpPort | null,
  ) {}

  async execute(
    orderId: string,
    body: VoidDispatchAndRevertInput,
    user?: AuthUser,
  ): Promise<VoidDispatchAndRevertResult> {
    const role = String(user?.role ?? '').trim().toUpperCase();
    if (!ADMIN_ROLES.has(role)) {
      throw new ForbiddenException(
        'Solo Dirección o Soporte TI pueden anular un despacho DC01 en BSale y retroceder el pedido.',
      );
    }

    const order = await loadFullFlowOrder(this.prisma, orderId);

    const state = String(order.state ?? '').toUpperCase();
    const errorCode = String(order.errorCode ?? '').toUpperCase();
    if (state === 'FAILED' || errorCode === 'BSALE_VOIDED') {
      throw new BadRequestException(
        `${order.orderNumber} está anulado en BSale: usa el flujo de re-emisión en lugar de anular despacho.`,
      );
    }

    const currentFlow = String(order.shipping_flow_state ?? '').trim() || null;
    const dispatchSerial = String(order.shipping_dispatch_serial ?? '').trim() || null;
    if ((!currentFlow || !FINAL_FLOW_STATES.has(currentFlow)) && !dispatchSerial) {
      throw new BadRequestException(
        `${order.orderNumber} aún no está despachado ni tiene DC01: usa el retroceso normal pre-despacho.`,
      );
    }

    const reason = String(body?.reason ?? '').trim();
    if (reason.length < 5) {
      throw new BadRequestException(
        'Indica el motivo para anular el despacho DC01 y retroceder (mínimo 5 caracteres).',
      );
    }

    let voidedShippingIds: number[] = [];
    let alreadyVoidedInBsale = true;

    if (order.bsaleDocumentId) {
      if (typeof this.erp?.voidDocumentShipping !== 'function') {
        throw new BadRequestException(
          'BSALE_SHIPPING_VOID_UNAVAILABLE: el adaptador BSale no tiene habilitada la anulación de despachos.',
        );
      }
      try {
        const res = await this.erp.voidDocumentShipping(
          Number(order.bsaleDocumentId),
          dispatchSerial,
        );
        voidedShippingIds = res.voidedShippingIds;
        alreadyVoidedInBsale = res.alreadyVoided;
      } catch (err: any) {
        throw new BadRequestException(
          `No se pudo anular el despacho en BSale para ${order.orderNumber}: ${String(
            err?.message || err,
          )}. No se modificó el pedido en FUSE Control.`,
        );
      }
    }

    const docType = Number(order.documentTypeId);
    const currentDeliveryMode = String(order.delivery_mode ?? '').trim() || null;
    const nextCarrier = isOperationalPickup(docType, currentDeliveryMode) ? 'recojo' : null;
    const previousSnapshot = buildFlowAuditSnapshot(order);

    await runWithTransactionalAudit(
      this.prisma,
      this.audit,
      {
        user,
        actionCode: 'BSALE_DISPATCH_VOIDED_AND_REVERTED',
        targetRef: order.id,
        payloadDiff: {
          orderNumber: order.orderNumber,
          bsaleSerialNumber: order.bsaleSerialNumber ?? null,
          bsaleDocumentId: order.bsaleDocumentId ?? null,
          previousFlowState: currentFlow,
          previousDispatchSerial: dispatchSerial,
          voidedShippingIds,
          alreadyVoidedInBsale,
          previousSnapshot,
          reason,
          text: `Despacho BSale${dispatchSerial ? ` ${dispatchSerial}` : ''} anulado y pedido retrocedido a fase inicial — Motivo: ${reason}`,
        },
      },
      async (tx) => {
        // Fase 4/contract §4.2: reversión 100% tipada — todas las columnas
        // del SET anterior eran dropeadas; `orders_journal` solo conserva el
        // pisón de keep-list `updatedAt` de siempre.
        await writeTypedState(tx, orderId, {
          groups: [
            'flowState', 'carrier', 'guide', 'codes', 'document', 'emission',
            'dispatch', 'tracking', 'quote', 'prepared',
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
            dispatchSerial: null,
            dispatchRetry: false,
            trackingSnapshot: null,
            // El legado solo limpiaba bulto/zona/tarifa (§4.1): courier,
            // hint y choice* se conservan de la fila viva.
            quote: { bulto: null, zona: null, tariffPen: null },
            preparedBy: null,
            preparedAt: null,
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
      previousDispatchSerial: dispatchSerial,
      voidedShippingIds,
      alreadyVoidedInBsale,
      shippingFlowState: null,
    };
  }
}
