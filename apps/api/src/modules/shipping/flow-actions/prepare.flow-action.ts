import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import { isOperationalPickup } from '../../../shared/utils/bsale-document-type';
import { loadSalesFlowOrder, SALES_FLOW_STATES } from './sales-flow-persistence';
import { writeTypedState } from '../../sales/application/dual-write-orders.service';
import { CustomerNotificationService, CustomerNotificationResult } from './customer-notification.service';

/** Cuerpo de POST /api/sales/orders/:orderId/prepare (HU-010, T15). */
export interface PrepareInput {
  preparedByName?: string;
}

export interface PrepareResult {
  success: boolean;
  orderNumber: string;
  shippingFlowState: 'PREPARED';
  responsibleName: string;
  responsibleAt: string;
  customerNotification?: CustomerNotificationResult;
}

/**
 * POST /api/sales/orders/:orderId/prepare — HU-010 Responsable de alistado.
 *
 * Regla de negocio (flujos-envios-recojos-tarifas.md §6): el trabajador
 * registra SU NOMBRE + fecha/hora exacta; SIN responsable NO avanza el
 * pedido. Las columnas responsibleName/responsibleAt YA existían en
 * orders_journal (escritura con SQL plano) y ahora también queda
 * shipping_flow_state='PREPARED'. Auditado ORDER_PREPARED {name, at}.
 */
@Injectable()
export class PrepareFlowAction {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogWriter,
    @Optional() private readonly customerNotifications?: CustomerNotificationService,
  ) {}

  async execute(
    orderId: string,
    body: PrepareInput,
    user?: AuthUser,
  ): Promise<PrepareResult> {
    const order = await loadSalesFlowOrder(this.prisma, orderId);

    const name = String(body?.preparedByName ?? '').trim();
    if (!name) {
      throw new BadRequestException(
        'El nombre del responsable del alistado es obligatorio (HU-010): sin responsable no avanza.',
      );
    }

    // Solo hechos de flujo — jamás `state` (fiscal, terminal). La escritura
    // es 100% tipada: las columnas `responsibleName`/`responsibleAt`/
    // `shipping_flow_state` son de la lista dropeada del contract (§4.2) y ya
    // no se escriben en `orders_journal`.
    const preparedAt = new Date();
    await writeTypedState(this.prisma, orderId, {
      groups: ['prepared', 'flowState'],
      values: {
        preparedBy: name,
        preparedAt,
        flowState: SALES_FLOW_STATES.PREPARED,
      },
    });

    // Lectura de vuelta: la fecha/hora REAL persistida (no el eco del request)
    // desde el modelo tipado (misma fuente que la escritura de arriba).
    const saved = await this.readPersistedPrepared(orderId);
    const responsibleAt = new Date(saved.responsibleAt ?? Date.now()).toISOString();

    await this.audit.write({
      userId: user?.id ?? null,
      actorRole: user?.role || 'Sistema',
      actionCode: 'ORDER_PREPARED',
      targetRef: order.id,
      payloadDiff: {
        name,
        at: responsibleAt,
        text: `Pedido alistado — responsable: ${name}`,
      },
    });

    // Recojo listo: Shopify envía el correo «Ready For Pickup» al email real
    // del checkout. La notificación nunca revierte el alistado ya persistido.
    const customerNotification = isOperationalPickup(order.documentTypeId, order.delivery_mode)
      ? await this.customerNotifications?.notifyReadyForPickup(order)
      : undefined;

    return {
      success: true,
      orderNumber: order.orderNumber,
      shippingFlowState: 'PREPARED',
      responsibleName: String(saved.responsibleName ?? name),
      responsibleAt,
      ...(customerNotification ? { customerNotification } : {}),
    };
  }

  /** Read-back tipado: nombre/fecha/hora REALES persistidos en
   * `order_shipments` (premisa HU-010: nunca el eco del request). */
  private async readPersistedPrepared(
    orderId: string,
  ): Promise<{ responsibleName: string | null; responsibleAt: Date | string | null }> {
    try {
      const journal = await this.prisma.orderJournal.findFirst({
        where: { id: orderId },
        select: { salesId: true },
      });
      if (!journal) return { responsibleName: null, responsibleAt: null };
      const typed = await this.prisma.order.findUnique({
        where: { salesId: journal.salesId },
        select: { shipment: { select: { preparedBy: true, preparedAt: true } } },
      });
      return {
        responsibleName: typed?.shipment?.preparedBy ?? null,
        responsibleAt: typed?.shipment?.preparedAt ?? null,
      };
    } catch {
      return { responsibleName: null, responsibleAt: null };
    }
  }
}
