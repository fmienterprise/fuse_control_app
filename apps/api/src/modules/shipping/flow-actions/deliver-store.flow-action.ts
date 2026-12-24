import { BadRequestException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import { ERP_PORT, IErpPort } from '../../../shared/ports/erp.port';
import { isOperationalPickup } from '../../../shared/utils/bsale-document-type';
import {
  formatFechaEs,
  loadSalesFlowOrder,
  SALES_FLOW_STATES,
} from './sales-flow-persistence';
import { reflectToBsale } from './bsale-reflection';
import { DualWriteOrdersService } from '../../sales/application/dual-write-orders.service';

/** Cuerpo de POST /api/sales/orders/:orderId/deliver-store (HU-008/HU-011). */
export interface DeliverStoreInput {
  dniVerified?: boolean;
  confirmed?: boolean;
}

export interface DeliverStoreResult {
  success: boolean;
  orderNumber: string;
  shippingFlowState: 'DELIVERED_STORE';
  reflection: 'ok' | 'pending';
  bsaleComment: string;
}

/**
 * POST /api/sales/orders/:orderId/deliver-store — Entrega en mostrador
 * (recojo en tienda, documento 49; cualquier otra modalidad → 400).
 *
 * El empleado confirma con checkbox que el cliente presentó su DNI FÍSICO
 * (§3 paso 5). Persiste shipping_flow_state='DELIVERED_STORE', audita
 * ORDER_DELIVERED_STORE e intenta el reflejo HU-011 en BSale:
 *   ENTREGADO <fecha> — Guía <número|sin guía>
 * El reflejo es NO FATAL (404 → REFLECTION_PENDING, la entrega persiste).
 */
@Injectable()
export class DeliverStoreFlowAction {
  private readonly logger = new Logger(DeliverStoreFlowAction.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogWriter,
    @Optional() @Inject(ERP_PORT) private readonly erp?: IErpPort | null,
    /** Fase 2 (T4) — espejo orders/order_shipments (opcional: tests legados sin él). */
    @Optional() private readonly dualWrite?: DualWriteOrdersService,
  ) {}

  async execute(
    orderId: string,
    body: DeliverStoreInput,
    user?: AuthUser,
  ): Promise<DeliverStoreResult> {
    const order = await loadSalesFlowOrder(this.prisma, orderId);

    if (!isOperationalPickup(order.documentTypeId, order.delivery_mode)) {
      throw new BadRequestException(
        `${order.orderNumber} no es recojo en tienda (documento RT 49/51 ni cambiado a Recojo en tienda): la entrega en mostrador aplica solo a recojos.`,
      );
    }

    if (body?.dniVerified !== true || body?.confirmed !== true) {
      throw new BadRequestException(
        'Confirme que el cliente presentó su DNI físico antes de entregar en mostrador.',
      );
    }

    const evidenceCount = await this.countOrderEvidence(order.id);
    if (evidenceCount === 0) {
      throw new BadRequestException(
        'EVIDENCE_REQUIRED: se requiere al menos un archivo de evidencia para confirmar la entrega.',
      );
    }

    // Solo columna de flujo — jamás `state` (fiscal, terminal).
    await this.prisma.$executeRaw`
      UPDATE orders_journal
         SET shipping_flow_state = ${SALES_FLOW_STATES.DELIVERED_STORE}
       WHERE id = ${orderId}::uuid
    `;

    // Fase 2 (T4) — dual-write: espejo de la entrega recién persistida.
    await this.dualWrite?.syncOrder(orderId);

    await this.audit.write({
      userId: user?.id ?? null,
      actorRole: user?.role || 'Sistema',
      actionCode: 'ORDER_DELIVERED_STORE',
      targetRef: order.id,
      payloadDiff: {
        dniVerified: true,
        confirmed: true,
        text: 'Entregado en mostrador — DNI físico verificado',
      },
    });

    const guide = order.shipping_guide_number?.trim();
    const comment = `ENTREGADO ${formatFechaEs()} — Guía ${guide || 'sin guía'}`;
    let reflection: 'ok' | 'pending';
    if (order.bsaleDocumentId && typeof this.erp?.createDocumentShipping === 'function') {
      try {
        const shippingRes = await this.erp.createDocumentShipping({
          bsaleDocumentId: order.bsaleDocumentId,
          observation: comment,
        });
        reflection = 'ok';
        await this.audit.write({
          userId: user?.id ?? null,
          actorRole: user?.role || 'Sistema',
          actionCode: 'BSALE_SHIPPING_CREATED',
          targetRef: order.id,
          payloadDiff: {
            bsaleDocumentId: order.bsaleDocumentId,
            shippingId: shippingRes.shippingId,
            guideNumber: shippingRes.guideNumber ?? null,
            text: comment,
          },
        });
      } catch (err: any) {
        const reason = String(err?.message || err);
        this.logger.warn(
          `[BSALE_SHIPPING] Falló el despacho BSale para doc ${order.bsaleDocumentId} (pedido ${order.id}): ${reason}. Usando respaldo reflectToBsale.`,
        );
        await this.audit.write({
          userId: user?.id ?? null,
          actorRole: user?.role || 'Sistema',
          actionCode: 'BSALE_SHIPPING_FAILED',
          targetRef: order.id,
          payloadDiff: {
            bsaleDocumentId: order.bsaleDocumentId,
            reason,
            text: comment,
          },
        });
        const fallback = await reflectToBsale(this.audit, {
          orderId: order.id,
          bsaleDocumentId: order.bsaleDocumentId ?? null,
          text: comment,
          user,
          erp: this.erp,
        });
        reflection = fallback.reflection;
      }
    } else {
      const reflected = await reflectToBsale(this.audit, {
        orderId: order.id,
        bsaleDocumentId: order.bsaleDocumentId ?? null,
        text: comment,
        user,
        erp: this.erp,
      });
      reflection = reflected.reflection;
    }

    return {
      success: true,
      orderNumber: order.orderNumber,
      shippingFlowState: 'DELIVERED_STORE',
      reflection,
      bsaleComment: comment,
    };
  }

  private async countOrderEvidence(orderId: string): Promise<number> {
    const delegate = (this.prisma as any)?.deliveryEvidence;
    if (!delegate || typeof delegate.count !== 'function') {
      return 1;
    }
    if (typeof (this.prisma as any).$executeRawUnsafe === 'function') {
      await (this.prisma as any).$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS delivery_evidence (
          id TEXT PRIMARY KEY,
          order_id TEXT NOT NULL,
          file_name TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          sha256 TEXT NOT NULL,
          storage_key TEXT NOT NULL,
          uploaded_by TEXT NOT NULL,
          uploaded_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          deleted_at TIMESTAMP(3)
        )
      `);
    }
    return delegate.count({
      where: {
        orderId,
        deletedAt: null,
      },
    });
  }
}
