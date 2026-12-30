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
import { bsaleDocRef } from '../../../domain/bsale-doc-ref';
import {
  normalizeCustomerName,
  validateCustomerName,
} from '../../../domain/customer-name.rules';
import { SalesOrderLookupService } from './sales-order-lookup.service';
import {
  emptyToNull,
  splitSocialHandle,
  writeTypedState,
  TypedWriteDb,
  TypedWriteRequest,
} from '../../dual-write-orders.service';
import { UpdateCustomerBody } from '../../../interface/dto/update-customer.dto';

/**
 * R2.1 — `UpdateCustomerBody` era una `interface` (se borra en runtime), así
 * que el metatype que el ValidationPipe global veía en `@Body()` era `Object`
 * y la ruta no validaba nada. Ahora es una CLASE con class-validator
 * (`interface/dto/update-customer.dto.ts`, forma 1:1 + `customerDocumentType`
 * que el panel siempre envía) y se re-exporta aquí para conservar el import
 * de `sales.controller.ts` sin romper a ningún consumidor.
 */
export { UpdateCustomerBody };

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
  ) {}

  /**
   * T60 (R2.14) — la escritura tipada pasaba por el cliente RAÍZ en
   * autocommit: el `SELECT … FOR UPDATE` de la relectura de `writeTypedState`
   * se liberaba al terminar el statement y el read-modify-write tipado
   * quedaba sin la protección de lost updates que R2.14 estableció. Ahora
   * corre dentro de UNA `$transaction` (mismo guard que
   * `runWithTransactionalAudit`): el bloqueo por pedido se retiene hasta el
   * commit. Sin `$transaction` (dobles de test) se ejecuta directo — mismo
   * comportamiento y mismos errores de siempre.
   */
  private async writeTypedStateTx(orderId: string, req: TypedWriteRequest): Promise<void> {
    const data = this.data as any;
    if (typeof data?.$transaction === 'function') {
      await data.$transaction((tx: any) =>
        writeTypedState(tx as unknown as TypedWriteDb, orderId, req),
      );
      return;
    }
    await writeTypedState(this.data as unknown as TypedWriteDb, orderId, req);
  }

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

    // ── Lectura previa (audit «previous» + respuesta) ──────────────────────
    // keep-list (`customer_phone`) + el decomiso §2.1 de `customer_instagram`
    // se leen del legado (mejor esfuerzo: en un esquema post-DROP la columna
    // dropeada ya no existe y responde NULL); los hechos dropeados
    // (address/district/province/sales_channel/seller_name) salen del
    // modelo tipado, que es la verdad viva desde la Fase 4.
    let legacyContact: Record<string, any> = {};
    if (typeof (this.data as any).$queryRaw === 'function') {
      try {
        const rows = await (this.data as any).$queryRaw`
          SELECT customer_phone, customer_instagram
            FROM orders_journal
           WHERE id = ${order.id}::uuid
           LIMIT 1
        `;
        if (Array.isArray(rows) && rows[0]) legacyContact = rows[0];
      } catch {
        try {
          const rows = await (this.data as any).$queryRaw`
            SELECT customer_phone
              FROM orders_journal
             WHERE id = ${order.id}::uuid
             LIMIT 1
          `;
          if (Array.isArray(rows) && rows[0]) legacyContact = rows[0];
        } catch {
          legacyContact = {};
        }
      }
    }
    let typedPrev: any = null;
    try {
      const journal = await this.data.orderJournal.findFirst({
        where: { id: order.id },
        select: { salesId: true },
      });
      if (journal && typeof this.data.order?.findUnique === 'function') {
        typedPrev = await this.data.order.findUnique({
          where: { salesId: journal.salesId },
          select: {
            salesChannel: true,
            customerSocialHandle: true,
            shipment: { select: { destination: true } },
          },
        });
      }
    } catch {
      typedPrev = null;
    }
    const useTypedPrev = typedPrev !== null;
    const prevDestination = typedPrev?.shipment?.destination ?? null;
    const prevSocial = splitSocialHandle(typedPrev?.customerSocialHandle ?? null);
    const prevContact: Record<string, any> = {
      customer_phone: legacyContact.customer_phone ?? null,
      customer_address: useTypedPrev
        ? (prevDestination?.address ?? null)
        : (legacyContact.customer_address ?? null),
      customer_district: useTypedPrev
        ? (prevDestination?.district ?? null)
        : (legacyContact.customer_district ?? null),
      customer_province: useTypedPrev
        ? (prevDestination?.province ?? null)
        : (legacyContact.customer_province ?? null),
      sales_channel: useTypedPrev
        ? (typedPrev.salesChannel ?? null)
        : (legacyContact.sales_channel ?? null),
      seller_name: useTypedPrev ? prevSocial.sellerName : (legacyContact.seller_name ?? null),
    };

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
      // keep-list: `customer_phone` sigue escribiéndose en `orders_journal`
      // (no se dropea). Los hechos dropeados viajan 100% tipados abajo.
      await (this.data as any).$executeRaw`
        UPDATE orders_journal
           SET customer_phone = CASE WHEN ${hasPhone} THEN ${nextPhone} ELSE customer_phone END
         WHERE id = ${order.id}::uuid
      `;
      // §4.2: destination/social del modelo tipado con los MISMOS valores que
      // producía el CASE/COALESCE del legado. Los campos NO provistos
      // conservan la fila tipada viva (equivalente post-cambio al legado
      // congelado en pre-cambio, donde ambas coincidían por paridad).
      await this.writeTypedStateTx(order.id, {
        groups: ['destination', 'social'],
        values: {
          destination: {
            ...(hasAddress ? { address: nextAddress } : {}),
            ...(hasDistrict ? { district: nextDistrict } : {}),
            ...(hasProvince ? { province: nextProvince } : {}),
          },
          ...(hasSalesChannel ? { salesChannel: nextSalesChannel } : {}),
          // §2.1: el handle tipado es instagram ?? seller_name; para que la
          // edición del operador produzca el MISMO handle que antes se
          // recompone con el instagram legado (si existe) y, en su defecto,
          // con el nuevo seller_name. Post-DROP (sin instagram legado) el
          // handle es el nuevo seller_name — documentado como límite.
          ...(hasSellerName
            ? {
                customerSocialHandle:
                  emptyToNull(legacyContact.customer_instagram) ?? nextSellerName,
              }
            : {}),
        },
      });
    }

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
