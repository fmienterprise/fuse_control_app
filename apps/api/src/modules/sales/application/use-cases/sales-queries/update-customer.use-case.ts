import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { AuthUser, CustomerDocumentType, validateCustomerDocument } from '@fuse/shared-types';
import { SALES_DATA_PORT, SalesDataPort } from '../../ports/sales-data.port';
import { DualWriteOrdersService } from '../../dual-write-orders.service';
import { bsaleDocRef } from '../../../domain/bsale-doc-ref';
import {
  normalizeCustomerName,
  validateCustomerName,
} from '../../../domain/customer-name.rules';
import { SalesOrderLookupService } from './sales-order-lookup.service';

export interface UpdateCustomerBody {
  customerName?: string;
  customerDniRuc?: string;
  customerDocument?: string;
  customerPhone?: string;
  customerAddress?: string;
  customerDistrict?: string;
  customerProvince?: string;
  salesChannel?: string;
  sellerName?: string;
}

/**
 * `POST /sales/orders/:id/update-customer` — T18 (S18): Actualiza los
 * datos editables del cliente/pedido en `orders_journal` (nombre, DNI/RUC y
 * contacto/dirección en columnas SQL existentes), registra auditoría y
 * devuelve los campos actualizados. El DNI/RUC queda bloqueado (409) cuando
 * el pedido ya tiene comprobante BSale emitido.
 */
@Injectable()
export class UpdateSalesCustomerUseCase {
  constructor(
    @Inject(SALES_DATA_PORT) private readonly data: SalesDataPort,
    private readonly lookup: SalesOrderLookupService,
    /** Fase 2 (T4) — espejo orders/order_shipments (opcional: tests legados sin él). */
    @Optional() private readonly dualWrite?: DualWriteOrdersService,
  ) {}

  async execute(input: { id: string; body: UpdateCustomerBody; user?: AuthUser; ip?: string }) {
    const { id, body, user, ip } = input;
    const reqIp = ip;
    const hasName = body?.customerName !== undefined;
    const hasDoc = body?.customerDniRuc !== undefined || body?.customerDocument !== undefined;
    const hasPhone = body?.customerPhone !== undefined;
    const hasAddress = body?.customerAddress !== undefined;
    const hasDistrict = body?.customerDistrict !== undefined;
    const hasProvince = body?.customerProvince !== undefined;
    const hasSalesChannel = body?.salesChannel !== undefined;
    const hasSellerName = body?.sellerName !== undefined;

    if (
      !hasName &&
      !hasDoc &&
      !hasPhone &&
      !hasAddress &&
      !hasDistrict &&
      !hasProvince &&
      !hasSalesChannel &&
      !hasSellerName
    ) {
      throw new BadRequestException(
        'NO_UPDATABLE_FIELDS: Indica al menos un campo del cliente para actualizar.',
      );
    }

    let normalizedName: string | undefined;
    if (hasName) {
      normalizedName = normalizeCustomerName(body?.customerName);
      const nameError = validateCustomerName(normalizedName);
      if (nameError) {
        throw new BadRequestException(nameError);
      }
    }

    let normalizedDoc: string | undefined;
    let normalizedDocType: CustomerDocumentType | undefined;
    if (hasDoc) {
      const checkedDoc = validateCustomerDocument(
        body?.customerDniRuc ?? body?.customerDocument,
        (body as any)?.customerDocumentType,
      );
      if (!checkedDoc.valid) {
        throw new BadRequestException(`CLIENT_DNI_INVALID: ${checkedDoc.error}`);
      }
      normalizedDoc = checkedDoc.documentNumber;
      normalizedDocType = checkedDoc.documentType;
    }

    let nextPhone: string | null = null;
    if (hasPhone) {
      const trimmedPhone = String(body?.customerPhone ?? '').trim();
      if (trimmedPhone) {
        const phoneDigits = trimmedPhone.replace(/\D/g, '');
        if (/[a-zA-ZÀ-ÿ]/.test(trimmedPhone) || phoneDigits.length < 7 || phoneDigits.length > 15) {
          throw new BadRequestException(
            'INVALID_CUSTOMER_PHONE: Ingresa un número telefónico válido.',
          );
        }
        nextPhone = trimmedPhone;
      }
    }

    const nextAddress = hasAddress ? String(body?.customerAddress ?? '').trim() || null : null;
    const nextDistrict = hasDistrict ? String(body?.customerDistrict ?? '').trim() || null : null;
    const nextProvince = hasProvince ? String(body?.customerProvince ?? '').trim() || null : null;
    const nextSalesChannel = hasSalesChannel
      ? String(body?.salesChannel ?? '').trim() || null
      : null;
    const nextSellerName = hasSellerName ? String(body?.sellerName ?? '').trim() || null : null;

    const order = await this.lookup.findByIdOrShopifyId(id, false);
    if (!order) {
      throw new NotFoundException(`ORDER_NOT_FOUND: no existe la orden ${String(id ?? '').trim()}`);
    }

    if (
      normalizedDoc !== undefined &&
      order.bsaleDocumentId &&
      normalizedDoc !== String(order.customerDniRuc ?? '').trim()
    ) {
      throw new ConflictException(
        `CUSTOMER_DOCUMENT_LOCKED_BY_BSALE_DOCUMENT: la orden ${order.orderNumber} ya tiene comprobante BSale ${bsaleDocRef(order, Number(order.bsaleDocumentId))}; cambia el DNI/RUC con anulación y re-emisión.`,
      );
    }

    let prevContact: Record<string, any> = {};
    if (typeof (this.data as any).$queryRaw === 'function') {
      try {
        const rows = await (this.data as any).$queryRaw`
          SELECT customer_phone, customer_address, customer_district, customer_province,
                 sales_channel, seller_name
            FROM orders_journal
           WHERE id = ${order.id}::uuid
           LIMIT 1
        `;
        if (Array.isArray(rows) && rows[0]) prevContact = rows[0];
      } catch {
        prevContact = {};
      }
    }

    const prismaData: Record<string, any> = {};
    if (normalizedName !== undefined) prismaData.customerName = normalizedName;
    if (normalizedDoc !== undefined) {
      prismaData.customerDniRuc = normalizedDoc;
      prismaData.customerDocumentNumber = normalizedDoc;
      if (normalizedDocType) prismaData.customerDocumentType = normalizedDocType;
    }

    const updatedOrder =
      Object.keys(prismaData).length > 0
        ? await this.data.orderJournal.update({
            where: { id: order.id },
            data: prismaData,
          })
        : order;

    if (
      (hasPhone || hasAddress || hasDistrict || hasProvince || hasSalesChannel || hasSellerName) &&
      typeof (this.data as any).$executeRaw === 'function'
    ) {
      await (this.data as any).$executeRaw`
        UPDATE orders_journal
           SET customer_phone = CASE WHEN ${hasPhone} THEN ${nextPhone} ELSE customer_phone END,
               customer_address = CASE WHEN ${hasAddress} THEN ${nextAddress} ELSE customer_address END,
               customer_district = CASE WHEN ${hasDistrict} THEN ${nextDistrict} ELSE customer_district END,
               customer_province = CASE WHEN ${hasProvince} THEN ${nextProvince} ELSE customer_province END,
               sales_channel = CASE WHEN ${hasSalesChannel} THEN ${nextSalesChannel} ELSE sales_channel END,
               seller_name = CASE WHEN ${hasSellerName} THEN ${nextSellerName} ELSE seller_name END
         WHERE id = ${order.id}::uuid
      `;
    }

    // Fase 2 (T4) — dual-write: customerName/customerDniRuc/customer_phone/
    // address/district/province/sales_channel/seller_name → orders.
    await this.dualWrite?.syncOrder(order.id);

    const resolvedPhone = hasPhone ? nextPhone : (prevContact.customer_phone ?? null);
    const resolvedAddress = hasAddress ? nextAddress : (prevContact.customer_address ?? null);
    const resolvedDistrict = hasDistrict ? nextDistrict : (prevContact.customer_district ?? null);
    const resolvedProvince = hasProvince ? nextProvince : (prevContact.customer_province ?? null);
    const resolvedSalesChannel = hasSalesChannel
      ? nextSalesChannel
      : (prevContact.sales_channel ?? null);
    const resolvedSellerName = hasSellerName
      ? nextSellerName
      : (prevContact.seller_name ?? null);

    const actorName = String(user?.fullName || user?.email || user?.role || 'Sistema');
    const actorRole = String(user?.role || 'Op');
    const updatedAt = new Date().toISOString();

    if (typeof this.data.auditLog?.create === 'function') {
      try {
        await this.data.auditLog.create({
          data: {
            userId: user?.id ?? null,
            actorRole,
            actionCode: 'CUSTOMER_DATA_UPDATED',
            targetRef: order.id,
            payloadDiff: {
              orderNumber: order.orderNumber,
              previous: {
                customerName: order.customerName,
                customerDniRuc: order.customerDniRuc,
                customerPhone: prevContact.customer_phone ?? null,
                customerAddress: prevContact.customer_address ?? null,
                customerDistrict: prevContact.customer_district ?? null,
                customerProvince: prevContact.customer_province ?? null,
                salesChannel: prevContact.sales_channel ?? null,
                sellerName: prevContact.seller_name ?? null,
              },
              updated: {
                customerName: updatedOrder.customerName,
                customerDniRuc: updatedOrder.customerDniRuc,
                customerPhone: resolvedPhone,
                customerAddress: resolvedAddress,
                customerDistrict: resolvedDistrict,
                customerProvince: resolvedProvince,
                salesChannel: resolvedSalesChannel,
                sellerName: resolvedSellerName,
              },
              updatedBy: actorName,
              updatedAt,
            } as any,
            ipAddress: reqIp || '127.0.0.1',
          },
        });
      } catch {
        // Auditoría best-effort
      }
    }

    return {
      id: updatedOrder.id,
      orderNumber: updatedOrder.orderNumber,
      customerName: updatedOrder.customerName,
      customerDniRuc: updatedOrder.customerDniRuc,
      customerDocument: updatedOrder.customerDniRuc,
      customerPhone: resolvedPhone,
      customerAddress: resolvedAddress,
      customerDistrict: resolvedDistrict,
      customerProvince: resolvedProvince,
      salesChannel: resolvedSalesChannel,
      sellerName: resolvedSellerName,
      updatedAt,
    };
  }
}
