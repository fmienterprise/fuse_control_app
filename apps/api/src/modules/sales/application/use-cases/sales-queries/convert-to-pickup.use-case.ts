import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { AuthUser, OrderState } from '@fuse/shared-types';
import { SALES_DATA_PORT, SalesDataPort } from '../../ports/sales-data.port';
import { bsaleDocRef } from '../../../domain/bsale-doc-ref';
import { rotateSalesId } from '../../../domain/sales-id-rotation';
import { pickupConversionRejection } from '../../../domain/order-conversion.rules';
import {
  removeShippingFromGross,
  sumShippingServiceLines,
} from '../../../domain/shipping-service-totals';
import { SalesOrderLookupService } from './sales-order-lookup.service';
import { BsaleVoidGuardService } from './bsale-void-guard.service';
import { writeTypedState, TypedWriteDb } from '../../dual-write-orders.service';
import { mirrorStateToTypedOrder } from './update-customer-and-emit.use-case';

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

    // T46 (S1, R2.13): UNA sola transacción para el cambio de estado, el
    // espejo tipado y la auditoría — un corte entre ellos ya no puede dejar
    // `orders`/`order_shipments` desincronizados ni la conversión sin su fila
    // de auditoría (antes: espejo y auditoría ejecutados tras el commit).
    return this.data.$transaction(async (tx) => {
      const ops: any[] = [];
      if (shippingLines.length > 0 && tx.orderLine?.deleteMany) {
        ops.push(
          tx.orderLine.deleteMany({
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
        tx.orderObservation.create({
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
        tx.orderJournal.update({
          where: { id: order.id },
          data: updateData,
        }),
      );

      // Mismo orden que la forma de arreglo: operaciones en secuencia.
      const results: any[] = [];
      for (const op of ops) results.push(await op);
      const updated = results[results.length - 1];

      // T55 (S1): paridad journal → orders DENTRO de la misma transacción
      // (T46): la conversión ya no puede commitearse con `orders` en el
      // estado anterior. Espeja con el mapa compartido la transición que el
      // update de arriba acaba de escribir (la fila tipada vive bajo el
      // salesId leído; la rotación -R1 es del journal).
      await mirrorStateToTypedOrder(tx, order.id, oldSalesId);

      if (typeof (tx as any).$executeRaw === 'function') {
        // Escritura 100% tipada (§4.2): el vaciado de `shipping_carrier`
        // (columna dropeada) ya no toca `orders_journal`. `carrier: null` es
        // un valor explícito: gana sobre la fila tipada viva y sobre el
        // legado congelado. T40 (R2.10): el fallo del espejo SE SUPERFICA al
        // llamador (antes: try/catch best-effort que dejaba
        // `order_shipments.carrier` viejo en silencio para siempre).
        // T46 (S1): además corre DENTRO de esta transacción — el espejo se
        // revierte junto al cambio de estado si algo falla.
        await writeTypedState(tx as unknown as TypedWriteDb, order.id, {
          groups: ['carrier'],
          values: { carrier: null },
        });
      }

      // T46 (S1): auditoría atómica (patrón runWithTransactionalAudit de las
      // acciones de flujo): una conversión ya no puede terminar commiteada
      // SIN su fila de auditoría (antes: try/catch best-effort post-commit).
      await tx.auditLog.create({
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

      return updated;
    });
  }
}
