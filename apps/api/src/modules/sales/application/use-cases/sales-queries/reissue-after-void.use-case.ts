import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { AuthUser, OrderState } from '@fuse/shared-types';
import { SALES_DATA_PORT, SalesDataPort } from '../../ports/sales-data.port';
import { EmitPendingOrdersUseCase } from '../emit-pending-orders.use-case';
import { bsaleDocRef } from '../../../domain/bsale-doc-ref';
import { rotateSalesId } from '../../../domain/sales-id-rotation';
import { BsaleVoidGuardService } from './bsale-void-guard.service';
import { mirrorStateToTypedOrder } from './update-customer-and-emit.use-case';

export interface ReissueAfterVoidBody {
  reason?: string;
  replacements?: Array<{ lineId: string; newShopifyVariantId: string }>;
}

/**
 * `POST /sales/orders/:shopifyOrderId/reissue-after-void` — Re-emisión tras
 * anulación en BSale (escenario post-emisión: BSale marcaba stock pero en
 * físico hubo robo/pérdida). Exige confirmación explícita de que el
 * comprobante previo ya fue anulado en BSale, cambia las líneas si
 * corresponde, registra automáticamente la observación con el N° de Shopify
 * y motivo para el comment de BSale, y genera un salesId de reemplazo (-R1).
 */
@Injectable()
export class ReissueSalesOrderUseCase {
  constructor(
    @Inject(SALES_DATA_PORT) private readonly data: SalesDataPort,
    private readonly voidGuard: BsaleVoidGuardService,
    private readonly emitUseCase: EmitPendingOrdersUseCase,
  ) {}

  async execute(input: { identifier: string; body: ReissueAfterVoidBody } & {
    user?: AuthUser;
    ip?: string;
  }) {
    const { identifier: shopifyOrderId, body, user, ip } = input;
    const reqIp = ip;
    const trimmedReason = String(body?.reason ?? '').trim();
    if (!trimmedReason) {
      throw new BadRequestException(
        'REASON_REQUIRED: explica el motivo del cambio/anulación (viaja en el comentario de BSale).',
      );
    }

    // El parámetro conserva la ruta histórica, pero acepta Shopify Order ID,
    // salesId, número de pedido o UUID: la reemisión aplica igual a ventas
    // originadas en Shopify y a documentos que nacieron directamente en BSale.
    const order = await this.data.orderJournal.findFirst({
      where: {
        OR: [
          { shopifyOrderId },
          { salesId: shopifyOrderId },
          { orderNumber: shopifyOrderId },
          ...(/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(shopifyOrderId)
            ? [{ id: shopifyOrderId }]
            : []),
        ],
      },
      include: { lines: true },
    });
    if (!order) {
      throw new NotFoundException(`ORDER_NOT_FOUND: no existe la orden ${shopifyOrderId}`);
    }
    if (!order.bsaleDocumentId) {
      throw new BadRequestException(
        `ORDER_NOT_EMITTED: ${order.orderNumber} aún no tiene comprobante en BSale; usa el cambio de prenda previo a emisión.`,
      );
    }

    const voidOutcome = await this.voidGuard.resolveBsaleVoidForChange(order, trimmedReason);
    const previousDocId = voidOutcome.previousDocId ?? Number(order.bsaleDocumentId);

    const actorName = String(user?.fullName || user?.email || user?.role || 'Sistema');
    const actorRole = String(user?.role || 'Op');
    const resolvedAt = new Date().toISOString();
    const oldSalesId = String(order.salesId || `BSALE-${previousDocId}`);
    const nextSalesId = rotateSalesId(oldSalesId);

    const replacements = Array.isArray(body?.replacements) ? body.replacements : [];
    const lineById = new Map<string, any>(order.lines.map((l: any) => [l.id, l]));
    const ops: any[] = [];
    const diff: Array<Record<string, unknown>> = [];

    if (replacements.length > 0) {
      const targetVariantIds = Array.from(
        new Set(replacements.map((r) => String(r.newShopifyVariantId || '').trim()).filter(Boolean)),
      );
      const targetMappings = await this.data.variantMapping.findMany({
        where: { shopifyVariantId: { in: targetVariantIds } },
      });
      const mappingByVariant = new Map<string, any>(
        targetMappings.map((m: any) => [m.shopifyVariantId, m]),
      );

      for (const item of replacements) {
        const line = lineById.get(item.lineId);
        if (!line) {
          throw new BadRequestException(
            `LINE_NOT_FOUND: la línea ${item.lineId} no pertenece a ${order.orderNumber}.`,
          );
        }
        const newVarId = String(item.newShopifyVariantId || '').trim();
        const target = mappingByVariant.get(newVarId);
        if (!target || !(target.bsaleVariantId > 0)) {
          throw new BadRequestException(
            `INVALID_REPLACEMENT_VARIANT: la variante ${newVarId} no está homologada en BSale.`,
          );
        }
        ops.push(
          this.data.orderLine.update({
            where: { id: line.id },
            data: {
              shopifyVariantId: target.shopifyVariantId,
              bsaleVariantId: target.bsaleVariantId,
              ...(target.imageUrl ? { imageUrl: target.imageUrl } : {}),
            },
          }),
        );
        diff.push({
          lineId: line.id,
          fromShopifyVariantId: line.shopifyVariantId,
          toShopifyVariantId: target.shopifyVariantId,
          toBsaleVariantId: target.bsaleVariantId,
          toProductName: target.productName,
          toSize: target.size,
        });
      }
    }

    const changeSummary =
      diff.length > 0
        ? ` · nuevo producto: ${diff.map((d) => `${d.toProductName} (${d.toSize})`).join(', ')}`
        : '';
    const obsText = `Viene de Shopify ${order.orderNumber} — reemplaza doc BSale ${bsaleDocRef(order, previousDocId)} anulado${changeSummary}: ${trimmedReason}`;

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

    // T40 (R2.17): la auditoría es una op MÁS del MISMO `$transaction` que
    // las escrituras de estado — una re-emisión fiscal ya no puede terminar
    // commiteada SIN su fila de auditoría (antes era try/catch best-effort
    // posterior al commit).
    ops.push(
      this.data.auditLog.create({
        data: {
          userId: user?.id ?? null,
          actorRole,
          actionCode: 'ORDER_REISSUED_AFTER_VOID',
          targetRef: order.id,
          payloadDiff: {
            orderNumber: order.orderNumber,
            voidedBsaleDocumentId: previousDocId,
            bsaleVoid: voidOutcome.info,
            oldSalesId,
            nextSalesId,
            replacements: diff,
            observationText: obsText,
            reason: trimmedReason,
            resolvedBy: actorName,
            resolvedAt,
          } as any,
          ipAddress: reqIp || '127.0.0.1',
        },
      }),
    );

    ops.push(
      this.data.orderJournal.update({
        // La ruta acepta salesId/UUID/orderNumber además del Shopify ID: el
        // update va por el id de la orden ya resuelta, no por el parámetro
        // (con ventas BSale el parámetro nunca coincide con shopifyOrderId
        // y el update revienta P2025 después de anular en BSale).
        where: { id: order.id },
        data: {
          salesId: nextSalesId,
          bsaleDocumentId: null,
          bsaleSerialNumber: null,
          state: OrderState.VALIDATED,
          errorCode: null,
          reviewContext: {
            resolution: 'reissue_after_void',
            voidedBsaleDocumentId: previousDocId,
            bsaleVoid: voidOutcome.info,
            oldSalesId,
            nextSalesId,
            replacements: diff,
            reason: trimmedReason,
            resolvedBy: actorName,
            resolvedAt,
          } as any,
        },
      }),
    );

    const results = await this.data.$transaction(ops);
    const updated = results[results.length - 1];

    // T55 (S1): paridad journal → orders de la transición recién escrita.
    // El arreglo transaccional está pinnado (la auditoría y el update de
    // estado son ops del tx y el update va el último), así que la relectura
    // post-write no cabe dentro: el espejo corre tras el commit con el mismo
    // orden secuencial que `mirrorStateToTypedOrder` del repositorio
    // (residual documentado: corte commit → espejo).
    await mirrorStateToTypedOrder(this.data, order.id, order.salesId);

    let emission: any = null;
    if (typeof this.emitUseCase?.execute === 'function') {
      emission = await this.emitUseCase.execute({
        userId: user?.id,
        actorRole,
        ipAddress: reqIp,
        manual: true,
      });
    }

    // The existing use case processes the pending queue. Select this rotated
    // order's actual outcome while preserving the complete queue result.
    const orderOutcome =
      emission?.results?.find((r: any) => r.orderId === order.id) ?? null;

    return {
      ...updated,
      order: updated,
      emission,
      orderOutcome,
    };
  }
}
