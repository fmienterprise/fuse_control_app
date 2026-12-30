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
import { EmitPendingOrdersUseCase } from '../emit-pending-orders.use-case';
import {
  normalizeCustomerName,
  validateCustomerName,
} from '../../../domain/customer-name.rules';
import { mapLegacyRowToOrder, LegacyOrderRow } from '../../dual-write-orders.service';

/**
 * T55 (S1) — espejo de la transición de estado recién escrita en
 * `orders_journal` hacia la fila tipada `orders` (paridad §4.2). Es el
 * espejo COMPARTIDO de las 6 rutas T55 (change-customer-document,
 * resolve-review, convert-to-shipping, convert-to-pickup,
 * reissue-after-void, update-customer-and-emit).
 *
 * Semántica idéntica a `PrismaOrderJournalRepository#mirrorStateToTypedOrder`
 * (T51, ae8c4b3): los valores salen del mapa ÚNICO `mapLegacyRowToOrder`
 * releyendo la fila YA escrita (misma semántica byte-a-byte que
 * backfill/paridad) y la guardia de degradación es la de `writeTypedState`:
 * un doble sin modelo `order` o sin re-lectura del journal simplemente no
 * espeja (los specs legados siguen verdes); en producción la superficie
 * siempre existe. Si el espejo falla el error SE PROPOGA (regla T40): la
 * divergencia no puede quedarse silenciosa.
 *
 * `salesId` es la llave BAJO LA CUAL la fila tipada existe (la que el caso
 * de uso leyó): las rutas que anulan el comprobante rotan el salesId (-R1…)
 * AL ESCRIBIR, y espejar por la llave nueva no encontraría la fila —
 * re-keyar `orders` (el puente de rotación) queda fuera de alcance de T55.
 *
 * Vive en la capa aplicación porque G-03 prohíbe importar el repositorio
 * (infraestructura) desde los casos de uso.
 */
export async function mirrorStateToTypedOrder(
  db: { order?: any; orderJournal?: any },
  orderId: string,
  salesId?: string | null,
): Promise<void> {
  const surface =
    !!db?.order &&
    typeof db.orderJournal?.findUnique === 'function' &&
    typeof db.order.updateMany === 'function';
  if (!surface) return;
  const row = await db.orderJournal.findUnique({ where: { id: orderId } });
  if (!row) return;
  const key = salesId ?? row.salesId;
  if (!key) return;
  const mapped = mapLegacyRowToOrder(row as unknown as LegacyOrderRow);
  await db.order.updateMany({
    where: { salesId: key },
    data: {
      state: mapped.state,
      errorCode: mapped.errorCode,
      customerName: mapped.customerName,
      bsaleDocumentId: mapped.bsaleDocumentId,
      bsaleSerialNumber: mapped.bsaleSerialNumber,
      reviewContext: mapped.reviewContext as any,
      updatedAt: mapped.updatedAt,
    },
  });
}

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

    // T55 (S1): paridad journal → orders de la transición recién escrita
    // (patrón T51; esta ruta no abre transacción, así que el espejo corre
    // en el mismo orden secuencial post-write que el repositorio).
    await mirrorStateToTypedOrder(this.data, order.id, order.salesId);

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
