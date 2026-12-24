import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuthUser, OrderState } from '@fuse/shared-types';
import { ERP_PORT } from '../../../../../shared/ports/erp.port';
import { BsaleErpAdapter } from '../../../../../shared/adapters/bsale/bsale-erp.adapter';
import { SALES_DATA_PORT, SalesDataPort } from '../../ports/sales-data.port';
import { EmitPendingOrdersUseCase } from '../emit-pending-orders.use-case';
import { SalesOrderLookupService } from './sales-order-lookup.service';

/** Body crudo de `POST /sales/orders/:shopifyOrderId/resolve-review`. */
export interface ResolveSalesReviewBody {
  action?: 'remove_lines_and_emit';
  resolution?:
    | 'identity'
    | 'approve_physical_stock'
    | 'replace_variant'
    | 'cancel_without_emission'
    | 'remove_lines_and_emit';
  confirmedDniRuc?: string;
  confirmedName?: string;
  note?: string;
  replacements?: Array<{ lineId: string; newShopifyVariantId: string }>;
  removedLineIds?: string[];
  recalculatedTotalPen?: string;
  bsaleComment?: string;
}

export interface SalesActorInput {
  user?: AuthUser;
  ip?: string;
}

/**
 * `POST /sales/orders/:shopifyOrderId/resolve-review` — resolución de la
 * cola de revisión de stock: identidad, aprobación de stock físico,
 * cancelación sin emisión, reemplazo de variante y emisión con líneas
 * removidas (HU con `recalculatedTotalPen`). Cada rama escribe su
 * auditoría best-effort y, cuando corresponde, dispara la emisión.
 */
@Injectable()
export class ResolveSalesReviewUseCase {
  constructor(
    @Inject(SALES_DATA_PORT) private readonly data: SalesDataPort,
    private readonly lookup: SalesOrderLookupService,
    @Inject(ERP_PORT) private readonly bsaleErp: BsaleErpAdapter,
    private readonly emitUseCase: EmitPendingOrdersUseCase,
  ) {}

  async execute(input: { shopifyOrderId: string; body: ResolveSalesReviewBody } & SalesActorInput) {
    const { shopifyOrderId, body, user, ip } = input;
    const reqIp = ip;
    const resolution =
      body?.action === 'remove_lines_and_emit'
        ? 'remove_lines_and_emit'
        : body?.resolution || 'identity';
    const actorName = String(user?.fullName || user?.email || user?.role || 'Sistema');
    const actorRole = String(user?.role || 'Op');
    const note = String(body?.note ?? '').trim() || null;
    const resolvedAt = new Date().toISOString();

    if (resolution === 'identity') {
      const existing = await this.lookup.findByAnyIdentifier(shopifyOrderId);
      if (!existing) {
        throw new NotFoundException(`ORDER_NOT_FOUND: no existe la orden ${shopifyOrderId}`);
      }
      const data: any = {
        state: OrderState.VALIDATED,
        errorCode: null,
        reviewContext: null,
      };
      if (body?.confirmedDniRuc) data.customerDniRuc = body.confirmedDniRuc.trim();
      if (body?.confirmedName) data.customerName = body.confirmedName.trim();

      return this.data.orderJournal.update({
        where: { id: existing.id },
        data,
      });
    }

    const order = await this.lookup.findByAnyIdentifier(shopifyOrderId, true);
    if (!order) {
      throw new NotFoundException(`ORDER_NOT_FOUND: no existe la orden ${shopifyOrderId}`);
    }

    const writeAudit = async (actionCode: string, payloadDiff: Record<string, unknown>) => {
      try {
        await this.data.auditLog.create({
          data: {
            userId: user?.id ?? null,
            actorRole,
            actionCode,
            targetRef: order.id,
            payloadDiff: payloadDiff as any,
            ipAddress: reqIp || '127.0.0.1',
          },
        });
      } catch {
        // Auditoría best-effort: no revierte la resolución
      }
    };

    if (resolution === 'remove_lines_and_emit') {
      const removedLineIds = Array.isArray(body?.removedLineIds)
        ? body.removedLineIds.map((id) => String(id || '').trim()).filter(Boolean)
        : [];
      const rawTotal = String(body?.recalculatedTotalPen ?? '').trim();
      const parsedTotal = Number(rawTotal);
      if (!rawTotal || !Number.isFinite(parsedTotal) || parsedTotal < 0) {
        throw new BadRequestException(
          'INVALID_TOTAL: recalculatedTotalPen debe ser un monto válido mayor o igual a 0.',
        );
      }
      const recalculatedTotalPen = parsedTotal.toFixed(2);
      const bsaleComment = String(body?.bsaleComment ?? '').trim();

      const ops: any[] = [];
      if (removedLineIds.length > 0) {
        ops.push(
          this.data.orderLine.deleteMany({
            where: {
              id: { in: removedLineIds },
              orderJournalId: order.id,
            },
          }),
        );
      }

      if (bsaleComment) {
        ops.push(
          this.data.orderObservation.create({
            data: {
              orderId: order.id,
              authorName: actorName,
              authorRole: actorRole,
              kind: 'OTRO',
              text: bsaleComment,
            },
          }),
        );
      }

      ops.push(
        this.data.orderJournal.update({
          where: { id: order.id },
          data: {
            grossTotalPen: recalculatedTotalPen,
            ...(order.bsaleDocumentId
              ? { errorCode: null }
              : { state: OrderState.VALIDATED, errorCode: null }),
            reviewContext: {
              resolution,
              removedLineIds,
              recalculatedTotalPen,
              bsaleComment: bsaleComment || null,
              resolvedBy: actorName,
              resolvedAt,
            } as any,
          },
          include: { lines: true },
        }),
      );

      const results = await this.data.$transaction(ops);
      const updated = results[results.length - 1];

      if (order.bsaleDocumentId) {
        if (bsaleComment) {
          try {
            await this.bsaleErp.addDocumentComment(order.bsaleDocumentId, bsaleComment);
          } catch {
            // Mejor esfuerzo: no revierte la actualización local si BSale rechaza edición
          }
        }
      } else if (typeof this.emitUseCase?.execute === 'function') {
        try {
          await this.emitUseCase.execute({
            userId: user?.id,
            actorRole,
            ipAddress: reqIp,
            manual: true,
          });
        } catch {
          // Mejor esfuerzo: si la emisión falla, la orden queda VALIDATED para reintento
        }
      }

      await writeAudit('STOCK_REVIEW_LINES_REMOVED', {
        orderNumber: order.orderNumber,
        removedLineIds,
        recalculatedTotalPen,
        bsaleDocumentId: order.bsaleDocumentId ?? null,
        bsaleComment: bsaleComment || null,
        resolvedBy: actorName,
        resolvedAt,
      });

      return updated;
    }

    if (order.bsaleDocumentId) {
      throw new BadRequestException(
        `ORDER_ALREADY_EMITTED: la orden ${order.orderNumber} ya tiene comprobante BSale #${order.bsaleDocumentId}.`,
      );
    }

    if (resolution === 'approve_physical_stock') {
      const updated = await this.data.orderJournal.update({
        where: { id: order.id },
        data: {
          state: OrderState.VALIDATED,
          errorCode: null,
          reviewContext: {
            stockOverrideApproved: true,
            resolution,
            note,
            resolvedBy: actorName,
            resolvedAt,
          },
        },
      });
      await writeAudit('STOCK_REVIEW_APPROVED_PHYSICAL', {
        orderNumber: order.orderNumber,
        note,
        resolvedBy: actorName,
        resolvedAt,
      });
      return updated;
    }

    if (resolution === 'cancel_without_emission') {
      const updated = await this.data.orderJournal.update({
        where: { id: order.id },
        data: {
          state: OrderState.FAILED,
          errorCode: 'CANCELLED_NO_STOCK',
          reviewContext: {
            resolution,
            note,
            resolvedBy: actorName,
            resolvedAt,
          },
        },
      });
      await writeAudit('STOCK_REVIEW_CANCELLED_NO_STOCK', {
        orderNumber: order.orderNumber,
        note,
        resolvedBy: actorName,
        resolvedAt,
      });
      return updated;
    }

    if (resolution === 'replace_variant') {
      const replacements = Array.isArray(body?.replacements) ? body.replacements : [];
      if (replacements.length === 0) {
        throw new BadRequestException(
          'MISSING_REPLACEMENTS: indica al menos una línea y su variante de reemplazo.',
        );
      }

      const lineById = new Map<string, any>(order.lines.map((l: any) => [l.id, l]));
      const targetVariantIds = Array.from(
        new Set(replacements.map((r) => String(r.newShopifyVariantId || '').trim()).filter(Boolean)),
      );
      const targetMappings = await this.data.variantMapping.findMany({
        where: { shopifyVariantId: { in: targetVariantIds } },
      });
      const mappingByVariant = new Map(targetMappings.map((m: any) => [m.shopifyVariantId, m]));

      const ops: any[] = [];
      const diff: Array<Record<string, unknown>> = [];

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

      const changeSummary = diff
        .map((d) => `${d.toProductName} (${d.toSize})`)
        .join(', ');
      const obsText = `Viene de Shopify ${order.orderNumber} — cambio de prenda por falta de stock (${changeSummary})${note ? `: ${note}` : ''}`;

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

      ops.push(
        this.data.orderJournal.update({
          where: { id: order.id },
          data: {
            state: OrderState.VALIDATED,
            errorCode: null,
            reviewContext: {
              resolution,
              replacements: diff,
              note,
              resolvedBy: actorName,
              resolvedAt,
            } as any,
          },
        }),
      );

      const results = await this.data.$transaction(ops);
      const updated = results[results.length - 1];
      await writeAudit('STOCK_REVIEW_VARIANT_REPLACED', {
        orderNumber: order.orderNumber,
        replacements: diff,
        observationText: obsText,
        note,
        resolvedBy: actorName,
        resolvedAt,
      });
      return updated;
    }

    throw new BadRequestException(`INVALID_RESOLUTION: resolución no soportada (${resolution}).`);
  }
}
