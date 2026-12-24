import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { AuthUser, OrderState } from '@fuse/shared-types';
import { SALES_DATA_PORT, SalesDataPort } from '../../ports/sales-data.port';
import { DualWriteOrdersService } from '../../dual-write-orders.service';
import { bsaleDocRef } from '../../../domain/bsale-doc-ref';
import { rotateSalesId } from '../../../domain/sales-id-rotation';
import { pickupConversionRejection } from '../../../domain/order-conversion.rules';
import {
  removeShippingFromGross,
  sumShippingServiceLines,
} from '../../../domain/shipping-service-totals';
import { SalesOrderLookupService } from './sales-order-lookup.service';
import { BsaleVoidGuardService } from './bsale-void-guard.service';

export interface ConvertToPickupBody {
  reason?: string;
}

/**
 * `POST /sales/orders/:shopifyOrderId/convert-to-pickup` — Convierte una
 * orden de Envío (doc 50) a Recojo en Tienda (doc 49), eliminando la línea
 * de envío y descontando el flete del total si fue pagado. Si ya tenía
 * comprobante emitido en BSale, exige confirmación de anulación previa,
 * genera salesId -R1 y deja la orden lista en VALIDATED para re-emitir.
 */
@Injectable()
export class ConvertSalesOrderToPickupUseCase {
  constructor(
    @Inject(SALES_DATA_PORT) private readonly data: SalesDataPort,
    private readonly lookup: SalesOrderLookupService,
    private readonly voidGuard: BsaleVoidGuardService,
    /** Fase 2 (T4) — espejo orders/order_shipments (opcional: tests legados sin él). */
    @Optional() private readonly dualWrite?: DualWriteOrdersService,
  ) {}

  async execute(input: {
    identifier: string;
    body: ConvertToPickupBody;
    user?: AuthUser;
    ip?: string;
  }) {
    const { identifier: shopifyOrderId, body, user, ip } = input;
    const reqIp = ip;
    const trimmedReason = String(body?.reason ?? '').trim();
    if (!trimmedReason) {
      throw new BadRequestException(
        'REASON_REQUIRED: indica el motivo del cambio de envío a recojo en tienda.',
      );
    }

    const order = await this.lookup.findByAnyIdentifier(shopifyOrderId, true);
    if (!order) {
      throw new NotFoundException(`ORDER_NOT_FOUND: no existe la orden ${shopifyOrderId}`);
    }

    const rejection = pickupConversionRejection(order);
    if (rejection) {
      throw new BadRequestException(rejection);
    }

    const voidOutcome = await this.voidGuard.resolveBsaleVoidForChange(order, trimmedReason);

    const actorName = String(user?.fullName || user?.email || user?.role || 'Sistema');
    const actorRole = String(user?.role || 'Op');
    const resolvedAt = new Date().toISOString();

    const shippingLines = Array.isArray(order.lines)
      ? order.lines.filter((l: any) => l.isShippingService === true)
      : [];
    const removedShippingAmountPen = sumShippingServiceLines(shippingLines);
    const currentGross = Number(order.grossTotalPen ?? 0);
    const nextGrossTotalPen = removeShippingFromGross(
      order.grossTotalPen,
      removedShippingAmountPen,
    );

    const previousDocId = voidOutcome.previousDocId;
    const oldSalesId = order.salesId;
    let nextSalesId = oldSalesId;
    if (previousDocId) {
      nextSalesId = rotateSalesId(oldSalesId);
    }

    const ops: any[] = [];
    if (shippingLines.length > 0 && this.data.orderLine?.deleteMany) {
      ops.push(
        this.data.orderLine.deleteMany({
          where: { orderJournalId: order.id, isShippingService: true },
        }),
      );
    }

    const shippingNote =
      removedShippingAmountPen > 0
        ? ` · Flete descontado: S/ ${removedShippingAmountPen.toFixed(2)}`
        : '';
    const obsText = `Cambio de Envío a RT (Recojo en Tienda) — ${
      previousDocId ? `reemplaza doc BSale ${bsaleDocRef(order, previousDocId)} anulado` : 'sin comprobante previo'
    }${shippingNote} · Motivo: ${trimmedReason}`;

    ops.push(
      this.data.orderObservation.create({
        data: {
          orderId: order.id,
          authorName: actorName,
          authorRole: actorRole,
          kind: 'OTRO',
          text: obsText,
        },
      }),
    );

    const updateData: Record<string, any> = {
      documentTypeId: 49,
      shippingServiceVariantId: null,
      ...(nextGrossTotalPen !== undefined ? { grossTotalPen: nextGrossTotalPen } : {}),
      ...(previousDocId
        ? {
            salesId: nextSalesId,
            bsaleDocumentId: null,
            bsaleSerialNumber: null,
            state: OrderState.VALIDATED,
            errorCode: null,
          }
        : {}),
      reviewContext: {
        resolution: 'convert_shipping_to_rt',
        voidedBsaleDocumentId: previousDocId,
        bsaleVoid: voidOutcome.info,
        removedShippingAmountPen,
        reason: trimmedReason,
        resolvedBy: actorName,
        resolvedAt,
      } as any,
    };

    ops.push(
      this.data.orderJournal.update({
        where: { id: order.id },
        data: updateData,
      }),
    );

    const results = await this.data.$transaction(ops);
    const updated = results[results.length - 1];

    try {
      if (typeof (this.data as any).$executeRaw === 'function') {
        await (this.data as any).$executeRaw`
          UPDATE orders_journal
             SET shipping_carrier = NULL
           WHERE id = ${order.id}::uuid
        `;
      }
    } catch {
      // Limpieza best-effort de columna SQL plana
    }

    // Fase 2 (T4) — dual-write: documentTypeId/grossTotalPen/salesId/state/
    // errorCode/reviewContext/shipping_carrier → orders.
    await this.dualWrite?.syncOrder(order.id);

    try {
      await this.data.auditLog.create({
        data: {
          userId: user?.id ?? null,
          actorRole,
          actionCode: 'ORDER_CONVERTED_SHIPPING_TO_RT',
          targetRef: order.id,
          payloadDiff: {
            orderNumber: order.orderNumber,
            previousDocumentTypeId: 50,
            nextDocumentTypeId: 49,
            voidedBsaleDocumentId: previousDocId,
            bsaleVoid: voidOutcome.info,
            oldSalesId,
            nextSalesId,
            removedShippingAmountPen,
            nextGrossTotalPen: nextGrossTotalPen ?? currentGross,
            observationText: obsText,
            reason: trimmedReason,
            resolvedBy: actorName,
            resolvedAt,
          } as any,
          ipAddress: reqIp || '127.0.0.1',
        },
      });
    } catch {
      // Auditoría best-effort
    }

    return updated;
  }
}
