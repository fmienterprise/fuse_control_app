import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  AuthUser,
  CustomerDocumentType,
  OrderState,
  inferCustomerDocumentType,
  normalizeCustomerDocumentType,
  validateCustomerDocument,
} from '@fuse/shared-types';
import { SALES_DATA_PORT, SalesDataPort } from '../../ports/sales-data.port';
import { EmitPendingOrdersUseCase } from '../emit-pending-orders.use-case';
import { bsaleDocRef } from '../../../domain/bsale-doc-ref';
import { rotateSalesId } from '../../../domain/sales-id-rotation';
import {
  normalizeCustomerName,
  validateCustomerName,
} from '../../../domain/customer-name.rules';
import { SalesOrderLookupService } from './sales-order-lookup.service';
import { BsaleVoidGuardService } from './bsale-void-guard.service';
import { mirrorStateToTypedOrder } from './update-customer-and-emit.use-case';

export interface ChangeCustomerDocumentBody {
  customerDniRuc?: string;
  customerDocumentType?: CustomerDocumentType | string;
  customerName?: string;
  reason?: string;
}

/**
 * `POST /sales/orders/:shopifyOrderId/change-customer-document` — S4:
 * Cambia el DNI/RUC (y opcionalmente el nombre) de un pedido. Si ya hay
 * comprobante BSale emitido, exige anularlo (por API o confirmación
 * manual), rota el salesId (-R1…) y deja la orden lista en VALIDATED con
 * el cliente verificado para re-emitir con el nuevo documento. BSale NUNCA
 * actualiza el DNI/RUC de un comprobante ya emitido: la única vía es
 * anular y re-emitir.
 */
@Injectable()
export class ChangeSalesCustomerDocumentUseCase {
  constructor(
    @Inject(SALES_DATA_PORT) private readonly data: SalesDataPort,
    private readonly lookup: SalesOrderLookupService,
    private readonly voidGuard: BsaleVoidGuardService,
    private readonly emitUseCase: EmitPendingOrdersUseCase,
  ) {}

  async execute(input: {
    identifier: string;
    body: ChangeCustomerDocumentBody;
    user?: AuthUser;
    ip?: string;
  }) {
    const { identifier: shopifyOrderId, body, user, ip } = input;
    const reqIp = ip;
    const checkedDoc = validateCustomerDocument(body?.customerDniRuc, body?.customerDocumentType);
    if (!checkedDoc.valid) {
      throw new BadRequestException(`CLIENT_DNI_INVALID: ${checkedDoc.error}`);
    }
    const customerDniRuc = checkedDoc.documentNumber;
    const customerDocumentType = checkedDoc.documentType;

    let customerName: string | undefined;
    if (body?.customerName !== undefined) {
      customerName = normalizeCustomerName(body?.customerName);
      const nameError = validateCustomerName(customerName);
      if (nameError) {
        throw new BadRequestException(nameError);
      }
    }

    const trimmedReason = String(body?.reason ?? '').trim();
    if (!trimmedReason) {
      throw new BadRequestException(
        'REASON_REQUIRED: explica el motivo del cambio de DNI/RUC (viaja en el comentario de BSale).',
      );
    }

    const order = await this.lookup.findByIdOrShopifyId(shopifyOrderId, true);
    if (!order) {
      throw new NotFoundException(`ORDER_NOT_FOUND: no existe la orden ${shopifyOrderId}`);
    }

    const previousCustomerDniRuc = String(order.customerDniRuc ?? '').trim() || null;
    const previousCustomerDocumentType =
      normalizeCustomerDocumentType((order as any).customerDocumentType) ||
      inferCustomerDocumentType(previousCustomerDniRuc);
    const sameNumber = Boolean(previousCustomerDniRuc && previousCustomerDniRuc === customerDniRuc);
    const sameType =
      previousCustomerDocumentType !== null &&
      customerDocumentType !== undefined &&
      previousCustomerDocumentType === customerDocumentType;
    if (sameNumber && sameType) {
      throw new BadRequestException(
        `SAME_CUSTOMER_DOCUMENT: la orden ${order.orderNumber} ya tiene el documento ${previousCustomerDocumentType} «${customerDniRuc}».`,
      );
    }

    const voidOutcome = await this.voidGuard.resolveBsaleVoidForChange(order, trimmedReason);
    const previousDocId = voidOutcome.previousDocId;
    const oldSalesId = order.salesId;
    let nextSalesId = oldSalesId;
    if (previousDocId) {
      nextSalesId = rotateSalesId(oldSalesId);
    }

    const actorName = String(user?.fullName || user?.email || user?.role || 'Sistema');
    const actorRole = String(user?.role || 'Op');
    const updatedAt = new Date().toISOString();
    const nameChange =
      customerName !== undefined &&
      customerName !== String(order.customerName ?? '').trim()
        ? ` · nombre: ${String(order.customerName ?? '').trim() || 'vacío'} → ${customerName}`
        : '';
    const prevDocLabel = previousCustomerDniRuc
      ? `${previousCustomerDocumentType ? `${previousCustomerDocumentType} ` : ''}${previousCustomerDniRuc}`
      : 'sin documento';
    const nextDocLabel = `${customerDocumentType ? `${customerDocumentType} ` : ''}${customerDniRuc}`;
    const obsText = `Cambio de documento del cliente — ${
      previousDocId ? `reemplaza doc BSale ${bsaleDocRef(order, previousDocId)} anulado · ` : ''
    }${prevDocLabel} → ${nextDocLabel}${nameChange} · Motivo: ${trimmedReason}`;

    const prevReviewContext =
      order.reviewContext && typeof order.reviewContext === 'object'
        ? (order.reviewContext as Record<string, unknown>)
        : {};

    const updated = await this.data.$transaction([
      this.data.orderObservation.create({
        data: {
          orderId: order.id,
          authorName: actorName,
          authorRole: actorRole,
          kind: 'OTRO',
          text: obsText,
        },
      }),
      this.data.orderJournal.update({
        // El front manda el UUID interno (order.id): actualizar por la orden
        // ya resuelta, no por el parámetro. Con shopifyOrderId el update no
        // encontraba la fila (P2025 → 500) DESPUÉS de anular en BSale,
        // dejando el comprobante anulado y la orden sin actualizar (TK08-1078).
        where: { id: order.id },
        data: {
          customerDniRuc,
          customerDocumentType,
          customerDocumentNumber: customerDniRuc,
          ...(customerName !== undefined ? { customerName } : {}),
          state: OrderState.VALIDATED,
          errorCode: null,
          ...(previousDocId
            ? {
                salesId: nextSalesId,
                bsaleDocumentId: null,
                bsaleSerialNumber: null,
              }
            : {}),
          reviewContext: {
            ...(prevReviewContext.stockOverrideApproved ? { stockOverrideApproved: true } : {}),
            resolution: 'change_customer_document',
            manualCustomerVerified: true,
            previousCustomerDniRuc,
            previousCustomerDocumentType,
            customerDniRuc,
            customerDocumentType,
            voidedBsaleDocumentId: previousDocId,
            bsaleVoid: voidOutcome.info,
            reason: trimmedReason,
            updatedBy: actorName,
            updatedAt,
          } as any,
        },
      }),
    ]);
    const updatedOrder = updated[updated.length - 1];

    // T55 (S1): paridad journal → orders de la transición recién escrita.
    // El `$transaction` de arreglo (ops pinnadas: observación + journal) no
    // puede alojar la relectura post-write dentro del tx, así que el espejo
    // corre tras el commit con el mismo orden secuencial que
    // `mirrorStateToTypedOrder` del repositorio (residual documentado: un
    // corte entre commit y espejo dejaría la divergencia, ventana mínima
    // frente al hueco permanente anterior).
    await mirrorStateToTypedOrder(this.data, order.id, oldSalesId);

    try {
      await this.data.auditLog.create({
        data: {
          userId: user?.id ?? null,
          actorRole,
          actionCode: 'CUSTOMER_DOCUMENT_CHANGED',
          targetRef: order.id,
          payloadDiff: {
            orderNumber: order.orderNumber,
            previousDniRuc: previousCustomerDniRuc,
            previousDocumentType: previousCustomerDocumentType,
            customerDniRuc,
            customerDocumentType,
            previousName: order.customerName,
            customerName: customerName ?? order.customerName,
            voidedBsaleDocumentId: previousDocId,
            bsaleVoid: voidOutcome.info,
            oldSalesId,
            nextSalesId,
            observationText: obsText,
            reason: trimmedReason,
            updatedBy: actorName,
            updatedAt,
          } as any,
          ipAddress: reqIp || '127.0.0.1',
        },
      });
    } catch {
      // Auditoría best-effort
    }

    let emission: any = null;
    if (typeof this.emitUseCase?.execute === 'function') {
      emission = await this.emitUseCase.execute({
        userId: user?.id,
        actorRole,
        ipAddress: reqIp,
        manual: true,
      });
    }

    const orderOutcome =
      emission?.results?.find((r: any) => r.orderId === order.id) ?? null;

    return {
      order: updatedOrder,
      emission,
      orderOutcome,
    };
  }
}
