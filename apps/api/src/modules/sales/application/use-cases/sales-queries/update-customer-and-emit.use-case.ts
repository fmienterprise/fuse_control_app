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
  validateCustomerDocument,
} from '@fuse/shared-types';
import { SALES_DATA_PORT, SalesDataPort } from '../../ports/sales-data.port';
import { DualWriteOrdersService } from '../../dual-write-orders.service';
import { EmitPendingOrdersUseCase } from '../emit-pending-orders.use-case';
import {
  normalizeCustomerName,
  validateCustomerName,
} from '../../../domain/customer-name.rules';

export interface UpdateCustomerAndEmitBody {
  customerDniRuc?: string;
  customerDocumentType?: CustomerDocumentType | string;
  customerName?: string;
}

/**
 * `POST /sales/orders/:id/update-customer-and-emit` — S5: Completa o
 * corrige el DNI/RUC y nombre del cliente en una orden pendiente/en
 * revisión, la marca como verificada manualmente (`VALIDATED` +
 * `reviewContext.manualCustomerVerified = true`) y dispara automáticamente
 * la emisión en BSale.
 */
@Injectable()
export class UpdateSalesCustomerAndEmitUseCase {
  constructor(
    @Inject(SALES_DATA_PORT) private readonly data: SalesDataPort,
    private readonly emitUseCase: EmitPendingOrdersUseCase,
    /** Fase 2 (T4) — espejo orders/order_shipments (opcional: tests legados sin él). */
    @Optional() private readonly dualWrite?: DualWriteOrdersService,
  ) {}

  async execute(input: { id: string; body: UpdateCustomerAndEmitBody; user?: AuthUser; ip?: string }) {
    const { id, body, user, ip } = input;
    const reqIp = ip;
    const checkedDoc = validateCustomerDocument(body?.customerDniRuc, body?.customerDocumentType);
    if (!checkedDoc.valid) {
      throw new BadRequestException(`CLIENT_DNI_INVALID: ${checkedDoc.error}`);
    }
    const customerDniRuc = checkedDoc.documentNumber;
    const customerDocumentType = checkedDoc.documentType;

    const customerName = normalizeCustomerName(body?.customerName);
    const nameError = validateCustomerName(customerName);
    if (nameError) {
      throw new BadRequestException(nameError);
    }

    const trimmedId = String(id ?? '').trim();
    let order: any = null;
    if (typeof this.data.orderJournal.findFirst === 'function') {
      order = await this.data.orderJournal.findFirst({
        where: {
          OR: [{ id: trimmedId }, { shopifyOrderId: trimmedId }],
        },
      });
    } else if (typeof this.data.orderJournal.findUnique === 'function') {
      order =
        (await this.data.orderJournal.findUnique({ where: { id: trimmedId } })) ??
        (await this.data.orderJournal.findUnique({ where: { shopifyOrderId: trimmedId } }));
    }

    if (!order) {
      throw new NotFoundException(`ORDER_NOT_FOUND: no existe la orden ${trimmedId}`);
    }

    if (order.bsaleDocumentId) {
      throw new BadRequestException(
        `ORDER_ALREADY_EMITTED: la orden ${order.orderNumber} ya tiene comprobante BSale #${order.bsaleDocumentId}.`,
      );
    }

    const actorName = String(user?.fullName || user?.email || user?.role || 'Sistema');
    const actorRole = String(user?.role || 'Op');
    const updatedAt = new Date().toISOString();
    const prevReviewContext =
      order.reviewContext && typeof order.reviewContext === 'object'
        ? (order.reviewContext as Record<string, unknown>)
        : {};

    const updated = await this.data.orderJournal.update({
      where: { id: order.id },
      data: {
        customerDniRuc,
        customerDocumentType,
        customerDocumentNumber: customerDniRuc,
        customerName,
        state: OrderState.VALIDATED,
        errorCode: null,
        reviewContext: {
          ...(prevReviewContext.stockOverrideApproved ? { stockOverrideApproved: true } : {}),
          manualCustomerVerified: true,
          updatedBy: actorName,
          updatedAt,
        } as any,
      },
    });

    // Fase 2 (T4) — dual-write: customerDniRuc/customerDocument*/customerName/
    // state/errorCode/reviewContext → orders.
    await this.dualWrite?.syncOrder(order.id);

    try {
      await this.data.auditLog.create({
        data: {
          userId: user?.id ?? null,
          actorRole,
          actionCode: 'CUSTOMER_DATA_UPDATED_FOR_EMISSION',
          targetRef: order.id,
          payloadDiff: {
            orderNumber: order.orderNumber,
            previousDniRuc: order.customerDniRuc,
            customerDniRuc,
            previousName: order.customerName,
            customerName,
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
      order: updated,
      emission,
      orderOutcome,
    };
  }
}
