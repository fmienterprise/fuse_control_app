import { BadRequestException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { AuditEntry, AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import { ERP_PORT, IErpPort } from '../../../shared/ports/erp.port';
import { isOperationalPickup } from '../../../shared/utils/bsale-document-type';
import {
  formatFechaEs,
  loadSalesFlowOrder,
  SALES_FLOW_STATES,
} from './sales-flow-persistence';
import { writeTypedState } from '../../sales/application/dual-write-orders.service';
import { runWithTransactionalAudit, loadFullFlowOrder } from './flow-audit-snapshot';
import { reflectToBsale } from './bsale-reflection';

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
  ) {}

  async execute(
    orderId: string,
    body: DeliverStoreInput,
    user?: AuthUser,
  ): Promise<DeliverStoreResult> {
    const order = await loadSalesFlowOrder(this.prisma, orderId);

    // T47 (S1) — defensa en backend (patrón emit-guide): una entrega en
    // mostrador ya registrada (DELIVERED_STORE) o un pedido con despacho
    // (DISPATCHED / correlativo DC01) JAMÁS se vuelve a entregar: 400
    // honesto ANTES de reescribir el estado y ANTES de duplicar el comentario
    // en BSale («una entrega en tienda nunca duplica el comentario/estado»).
    const flow = await loadFullFlowOrder(this.prisma, order.id);
    if (
      flow.shipping_flow_state === 'DISPATCHED' ||
      flow.shipping_flow_state === 'DELIVERED_STORE' ||
      Boolean(flow.shipping_dispatch_serial)
    ) {
      const closedFor = [
        flow.shipping_flow_state ? `flujo ${flow.shipping_flow_state}` : null,
        flow.shipping_dispatch_serial
          ? `despacho BSale ${flow.shipping_dispatch_serial}`
          : null,
      ]
        .filter(Boolean)
        .join(' · ');
      throw new BadRequestException(
        `ORDER_ALREADY_DISPATCHED: el pedido ${order.orderNumber} ya está cerrado para la entrega en mostrador (${closedFor}). ` +
          'La entrega ya registrada no se duplica; para corregirla usa el flujo de reversa.',
      );
    }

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

    // T40 (R2.17): el hecho de flujo y su auditoría viajan en la MISMA
    // transacción (patrón revert-flow `runWithTransactionalAudit`) — un
    // corte entre ambos ya no puede dejar DELIVERED_STORE sin su auditoría.
    await runWithTransactionalAudit(
      this.prisma,
      // Fallback sin $transaction (dobles unitarios): conserva el userId
      // literal de sesión; la ruta transaccional normaliza al cast ::uuid.
      {
        write: (entry: AuditEntry) =>
          this.audit.write({ ...entry, userId: user?.id ?? null }),
      } as unknown as AuditLogWriter,
      {
        user,
        actionCode: 'ORDER_DELIVERED_STORE',
        targetRef: order.id,
        payloadDiff: {
          dniVerified: true,
          confirmed: true,
          text: 'Entregado en mostrador — DNI físico verificado',
        },
      },
      async (tx) => {
        // Solo el hecho de flujo — jamás `state` (fiscal, terminal). Escritura
        // 100% tipada: `shipping_flow_state` es columna dropeada del contract
        // (§4.2) y ya no se escribe en `orders_journal`.
        await writeTypedState(tx, orderId, {
          groups: ['flowState'],
          values: { flowState: SALES_FLOW_STATES.DELIVERED_STORE },
        });
      },
    );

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
    // A4 fail-closed: la regla de negocio es ≥1 evidencia; si la cuenta es
    // inverificable (delegate ausente), la entrega NO puede confirmarse.
    // Antes devolvía 1 (fail-open) y cualquier entrega pasaba sin evidencia.
    const delegate = (this.prisma as any)?.deliveryEvidence;
    if (!delegate || typeof delegate.count !== 'function') {
      throw new BadRequestException(
        'EVIDENCE_REQUIRED: no se pudo verificar la evidencia de entrega (delivery_evidence no disponible); no se puede confirmar la entrega.',
      );
    }
    // A4: el DDL de creación de la tabla se retiró del camino de request —
    // la tabla vive en prisma/schema.prisma (model DeliveryEvidence) y la
    // creación pertenece a las migraciones.
    return delegate.count({
      where: {
        orderId,
        deletedAt: null,
      },
    });
  }
}
