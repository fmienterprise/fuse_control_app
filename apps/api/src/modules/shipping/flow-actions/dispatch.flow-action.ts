import { BadRequestException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { AuditEntry, AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import { ERP_PORT, IErpPort } from '../../../shared/ports/erp.port';
import { isOperationalShipping } from '../../../shared/utils/bsale-document-type';
import {
  formatFechaEs,
  loadSalesFlowOrder,
  SALES_FLOW_STATES,
} from './sales-flow-persistence';
import { reflectToBsale } from './bsale-reflection';
import { assertNotFraudHeld } from './fraud-hold';
import { writeTypedState, TypedWriteRequest } from '../../sales/application/dual-write-orders.service';
import { runWithTransactionalAudit, loadFullFlowOrder } from './flow-audit-snapshot';
import { CustomerNotificationService, CustomerNotificationResult } from './customer-notification.service';

/** Cuerpo de POST /api/sales/orders/:orderId/dispatch (HU-010/HU-011). */
export interface DispatchInput {
  responsibleName?: string;
}

export interface DispatchResult {
  success: boolean;
  orderNumber: string;
  shippingFlowState: 'DISPATCHED';
  guideNumber: string;
  /** Correlativo del DESPACHO creado en BSale (`DC01-xxxx`); null si no se creó. */
  dispatchSerial: string | null;
  responsibleName: string;
  reflection: 'ok' | 'pending';
  bsaleComment: string;
  /** true cuando falló la creación del despacho BSale (DC01) y quedó marcado para reintento. */
  bsaleDispatchRetry?: boolean;
  /** Alerta legible cuando BSale no generó el DC01 en este intento. */
  bsaleDispatchWarning?: string;
  customerNotification?: CustomerNotificationResult;
}

export interface RetryDispatchResult {
  retried: boolean;
  created: boolean;
  dispatchSerial: string | null;
  reason?: string;
}

/**
 * POST /api/sales/orders/:orderId/dispatch — Despacho de envío
 * (documentos 45 y 50; recojo/tienda → 400).
 *
 * Requiere una guía PERSISTIDA (emit-guide o register-guide): sin guía →
 * 400 con mensaje claro (nunca se despacha con datos inventados). Persiste
 * shipping_flow_state='DISPATCHED' + responsable (HU-010), audita
 * ORDER_DISPATCHED {name, guide} e intenta el reflejo HU-011:
 *   DESPACHADO <fecha> — Guía <número>
 * El reflejo es NO FATAL (404 → REFLECTION_PENDING, el despacho persiste).
 */
@Injectable()
export class DispatchFlowAction {
  private readonly logger = new Logger(DispatchFlowAction.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogWriter,
    @Optional() @Inject(ERP_PORT) private readonly erp?: IErpPort | null,
    @Optional() private readonly customerNotifications?: CustomerNotificationService,
  ) {}

  /**
   * T60 (R2.14) — los call sites `:302/:362/:388` pasaban el cliente RAÍZ en
   * autocommit: el `SELECT … FOR UPDATE` de la relectura de `writeTypedState`
   * se liberaba al terminar el statement y el read-modify-write tipado quedaba
   * sin la protección de lost updates que R2.14 estableció. Ahora corre dentro
   * de UNA `$transaction` (mismo guard que `runWithTransactionalAudit`): el
   * bloqueo por pedido se retiene hasta el commit. Sin `$transaction` (dobles
   * de test) se ejecuta directo — mismo comportamiento y mismos errores.
   */
  private async writeTypedStateTx(orderId: string, req: TypedWriteRequest): Promise<void> {
    const prisma = this.prisma as any;
    if (typeof prisma?.$transaction === 'function') {
      await prisma.$transaction((tx: any) => writeTypedState(tx, orderId, req));
      return;
    }
    await writeTypedState(this.prisma, orderId, req);
  }

  /** Fase 2 (T4): una sola sync por ejecución pública, tras todas las escrituras. */
  async execute(
    orderId: string,
    body: DispatchInput,
    user?: AuthUser,
  ): Promise<DispatchResult> {
    const result = await this.runExecute(orderId, body, user);
    return result;
  }

  private async runExecute(
    orderId: string,
    body: DispatchInput,
    user?: AuthUser,
  ): Promise<DispatchResult> {
    const order = await loadSalesFlowOrder(this.prisma, orderId);

    // HU-007 CA-5 — guard duro: un pedido en retención por contracargo no se
    // despacha (400 con mensaje de negocio, antes de cualquier escritura).
    await assertNotFraudHeld(this.prisma, order.id);

    // T47 (S1) — defensa en backend (patrón emit-guide): un pedido ya
    // despachado (DISPATCHED / DELIVERED_STORE) o con correlativo de despacho
    // BSale (DC01) JAMÁS se vuelve a despachar: 400 honesto ANTES de
    // `erp.createDocumentShipping` — «un mismo pedido nunca se despacha/emite
    // dos veces» (sin segundo DC01 real en BSale). Si el estado es DISPATCHED
    // pero falta el DC01, el reintento legítimo es `retryPendingDispatch` (T22).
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
        `ORDER_ALREADY_DISPATCHED: el pedido ${order.orderNumber} ya está cerrado para el despacho (${closedFor}). ` +
          'Un pedido jamás se despacha dos veces: si falta el correlativo DC01 usa el reintento de despacho (T22); para corregir el envío usa el flujo de reversa.',
      );
    }

    // Doc 50 (VENTA WEB ENVIO), doc 45 (VENTA ENVIO) y recojos 49/51 cambiados
    // operativamente a envío (delivery_mode = shipping_override/home_delivery/courier_branch).
    if (!isOperationalShipping(order.documentTypeId, order.delivery_mode)) {
      throw new BadRequestException(
        `${order.orderNumber} no es un envío con courier (documento 45/50 ni cambiado a Envío): el despacho aplica solo a envíos.`,
      );
    }

    const name = String(body?.responsibleName ?? '').trim();
    if (!name) {
      throw new BadRequestException(
        'El nombre del responsable del despacho es obligatorio (HU-010).',
      );
    }

    const guide = order.shipping_guide_number?.trim();
    if (!guide) {
      throw new BadRequestException(
        `${order.orderNumber} no tiene guía de courier registrada: emite la guía (emit-guide) o regístrala (register-guide) antes de despachar.`,
      );
    }

    // Solo hechos de flujo — jamás `state` (fiscal, terminal). Escritura 100%
    // tipada: `shipping_flow_state`/`"responsibleName"`/`"responsibleAt"` son
    // columnas dropeadas del contract (§4.2). T40 (R2.10): el hecho y su
    // auditoría ORDER_DISPATCHED corren en la MISMA transacción (patrón
    // revert-flow `runWithTransactionalAudit`) — un corte entre ambos ya no
    // puede dejar DISPATCHED sin su auditoría.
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
        actionCode: 'ORDER_DISPATCHED',
        targetRef: order.id,
        payloadDiff: {
          name,
          guide,
          text: `Despachado — guía ${guide} · responsable: ${name}`,
        },
      },
      async (tx) => {
        await writeTypedState(tx, orderId, {
          groups: ['flowState', 'prepared'],
          values: {
            flowState: SALES_FLOW_STATES.DISPATCHED,
            preparedBy: name,
            // COALESCE("responsibleAt", NOW()) de antes: se conserva la fecha
            // real de alistado si existe; si no, el instante del despacho.
            preparedAt: order.responsibleAt ? new Date(order.responsibleAt) : new Date(),
          },
        });
      },
    );

    const comment = `DESPACHADO ${formatFechaEs()} — Guía ${guide}`;
    let reflection: 'ok' | 'pending';
    let dispatchSerial: string | null = null;
    let bsaleDispatchRetry = false;
    let bsaleDispatchWarning: string | undefined;

    if (order.bsaleDocumentId && typeof this.erp?.createDocumentShipping === 'function') {
      const outcome = await this.tryCreateBsaleShipping({
        orderId: order.id,
        bsaleDocumentId: order.bsaleDocumentId,
        comment,
        user,
        retried: false,
      });
      if (outcome.created === true) {
        reflection = 'ok';
        dispatchSerial = outcome.dispatchSerial;
      } else {
        const failureReason = 'reason' in outcome ? outcome.reason : 'Error desconocido';
        bsaleDispatchRetry = true;
        bsaleDispatchWarning = `Despacho marcado localmente sin DC01 en BSale (${failureReason}). Quedó en cola de reintento automático.`;
        await this.ensureObservation(
          order.id,
          `Alerta: despacho sin DC01 en BSale (${failureReason}). Marcado para reintento automático.`,
        );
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

    const carrier = String(order.shipping_carrier ?? '').trim().toLowerCase();
    const customerNotification = await this.customerNotifications?.notifyDispatched(order, {
      carrier: carrier === 'olva' ? 'Olva Courier' : carrier === 'shalom' ? 'Shalom' : carrier || 'Courier',
      guideNumber: guide,
      ...(carrier === 'olva'
        ? { trackingUrl: `https://tracking.olvacourier.com/?q=${encodeURIComponent(guide)}` }
        : {}),
    });

    return {
      success: true,
      orderNumber: order.orderNumber,
      shippingFlowState: 'DISPATCHED',
      guideNumber: guide,
      dispatchSerial,
      responsibleName: name,
      reflection,
      bsaleComment: comment,
      ...(bsaleDispatchRetry ? { bsaleDispatchRetry: true, bsaleDispatchWarning } : {}),
      ...(customerNotification ? { customerNotification } : {}),
    };
  }

  /**
   * T22 — Reintento manual o programado de creación de despacho BSale (DC01)
   * para un pedido ya marcado en DISPATCHED sin `shipping_dispatch_serial`.
   * Fase 2 (T4): la sync del espejo ocurre tras TODOS los intentos de escritura.
   */
  async retryPendingDispatch(
    orderId: string,
    user?: AuthUser,
  ): Promise<RetryDispatchResult> {
    const result = await this.runPendingDispatchRetry(orderId, user);
    return result;
  }

  private async runPendingDispatchRetry(
    orderId: string,
    user?: AuthUser,
  ): Promise<RetryDispatchResult> {
    const order = await loadSalesFlowOrder(this.prisma, orderId);
    await assertNotFraudHeld(this.prisma, order.id);

    if (!isOperationalShipping(order.documentTypeId, order.delivery_mode)) {
      throw new BadRequestException(
        `${order.orderNumber} no es un envío con courier (documento 45/50 ni cambiado a Envío): no aplica despacho BSale.`,
      );
    }
    if (order.shipping_flow_state !== SALES_FLOW_STATES.DISPATCHED) {
      throw new BadRequestException(
        `${order.orderNumber} no está en estado DISPATCHED (actual: ${order.shipping_flow_state ?? 'sin flujo'}).`,
      );
    }
    if (!order.bsaleDocumentId || typeof this.erp?.createDocumentShipping !== 'function') {
      return {
        retried: false,
        created: false,
        dispatchSerial: null,
        reason: 'SIN_DOCUMENTO_O_PUERTO_ERP',
      };
    }

    // Fase 3 (T5/S2): serial de despacho y reintento viven en el satélite
    // tipado `order_shipments` (cruzado por `salesId`); esta lectura corre
    // ANTES de cualquier escritura del reintento, con el espejo sincronizado.
    const serialJournal = await this.prisma.orderJournal.findFirst({
      where: { id: orderId },
      select: { salesId: true },
    });
    const serialTyped = serialJournal
      ? await this.prisma.order.findUnique({
          where: { salesId: serialJournal.salesId },
          select: { shipment: { select: { dispatchSerial: true, dispatchRetry: true } } },
        })
      : null;
    const serialShipment = serialTyped?.shipment ?? null;
    const existingSerial = String(serialShipment?.dispatchSerial ?? '').trim() || null;
    if (existingSerial) {
      if (serialShipment?.dispatchRetry === true) {
        // Escritura 100% tipada: `shipping_dispatch_retry` es columna
        // dropeada (§4.2); el serial tipado no se toca.
        await this.writeTypedStateTx(orderId, {
          groups: ['dispatch'],
          values: { dispatchSerial: existingSerial, dispatchRetry: false },
        });
      }
      return { retried: false, created: false, dispatchSerial: existingSerial };
    }

    const guide = order.shipping_guide_number?.trim() || 'sin guía';
    const comment = `DESPACHADO ${formatFechaEs()} — Guía ${guide}`;
    const outcome = await this.tryCreateBsaleShipping({
      orderId: order.id,
      bsaleDocumentId: order.bsaleDocumentId,
      comment,
      user,
      retried: true,
    });
    if (outcome.created === true) {
      if (outcome.dispatchSerial) {
        await this.ensureObservation(
          order.id,
          `Despacho BSale ${outcome.dispatchSerial} creado en reintento.`,
        );
      }
      return {
        retried: true,
        created: true,
        dispatchSerial: outcome.dispatchSerial,
      };
    }
    return {
      retried: true,
      created: false,
      dispatchSerial: null,
      reason: 'reason' in outcome ? outcome.reason : undefined,
    };
  }

  private async tryCreateBsaleShipping(opts: {
    orderId: string;
    bsaleDocumentId: number;
    comment: string;
    user?: AuthUser;
    retried: boolean;
  }): Promise<{ created: true; dispatchSerial: string | null } | { created: false; reason: string }> {
    const { orderId, bsaleDocumentId, comment, user, retried } = opts;
    try {
      const shippingRes = await this.erp!.createDocumentShipping!({
        bsaleDocumentId,
        observation: comment,
      });
      // El DESPACHO real de BSale (doc 47) tiene su propio correlativo
      // (DC01-xxxx). Se persiste aparte de la guía de la courier para que
      // «N° Despacho» muestre el correlativo BSale y no la guía courier.
      const dispatchSerial = String(shippingRes.guideSerial ?? '').trim() || null;
      if (dispatchSerial) {
        // Escritura 100% tipada (§4.2): el COALESCE del legado
        // (`serial existente → conservarlo`) se resuelve contra la fila
        // TIPADA viva, que es la verdad del modelo desde la Fase 4.
        const current = await this.loadTypedDispatchSerial(orderId);
        await this.writeTypedStateTx(orderId, {
          groups: ['dispatch'],
          values: { dispatchSerial: current || dispatchSerial, dispatchRetry: false },
        });
      }
      await this.audit.write({
        userId: user?.id ?? null,
        actorRole: user?.role || 'Sistema',
        actionCode: 'BSALE_SHIPPING_CREATED',
        targetRef: orderId,
        payloadDiff: {
          bsaleDocumentId,
          shippingId: shippingRes.shippingId,
          guideNumber: shippingRes.guideNumber ?? null,
          dispatchSerial,
          text: comment,
          ...(retried ? { retried: true } : {}),
        },
      });
      return { created: true, dispatchSerial };
    } catch (err: any) {
      const reason = String(err?.message || err);
      this.logger.warn(
        `[BSALE_SHIPPING] Falló el despacho BSale para doc ${bsaleDocumentId} (pedido ${orderId}): ${reason}. Marcando para reintento.`,
      );
      // Escritura 100% tipada: solo el bit de reintento (columna dropeada §4.2).
      await this.writeTypedStateTx(orderId, {
        groups: ['dispatch'],
        values: { dispatchRetry: true },
      });
      await this.audit.write({
        userId: user?.id ?? null,
        actorRole: user?.role || 'Sistema',
        actionCode: 'BSALE_SHIPPING_FAILED',
        targetRef: orderId,
        payloadDiff: {
          bsaleDocumentId,
          reason,
          text: comment,
          dispatchRetry: true,
          ...(retried ? { retried: true } : {}),
        },
      });
      return { created: false, reason };
    }
  }

  /** Serial de despacho tipado actual (puente legado → `orders` por salesId). */
  private async loadTypedDispatchSerial(orderId: string): Promise<string | null> {
    try {
      const journal = await this.prisma.orderJournal.findFirst({
        where: { id: orderId },
        select: { salesId: true },
      });
      if (!journal) return null;
      const typed = await this.prisma.order.findUnique({
        where: { salesId: journal.salesId },
        select: { shipment: { select: { dispatchSerial: true } } },
      });
      return String(typed?.shipment?.dispatchSerial ?? '').trim() || null;
    } catch {
      return null;
    }
  }

  private async ensureObservation(orderId: string, text: string): Promise<void> {
    const repo = (this.prisma as any)?.orderObservation;
    if (typeof repo?.findFirst !== 'function' || typeof repo?.create !== 'function') return;
    const existing = await repo.findFirst({
      where: { orderId, text },
      select: { id: true },
    });
    if (existing) return;
    await repo.create({
      data: {
        orderId,
        authorName: 'FUSE Despacho',
        authorRole: 'Sistema',
        kind: 'OTRO',
        text,
      },
    });
  }
}
