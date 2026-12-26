import { Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import {
  IOrderJournalRepository,
  CreateOrderWithLinesInput,
  BsaleVoidIdentityPatch,
  BsaleVoidSnapshot,
} from '../domain/order-journal.repository';
import { IReconciliationJournalRepository } from '../application/use-cases/reconcile-ambiguous-order.use-case';
import {
  IEmissionJournalRepository,
  EmissionOrder,
  ComputedLineValue,
} from '../application/use-cases/emit-pending-orders.use-case';
import { OrderState, MatchStatus } from '@fuse/shared-types';
import { writeTypedState, TypedSyncGroup } from '../application/dual-write-orders.service';

@Injectable()
export class PrismaOrderJournalRepository
  implements
    IOrderJournalRepository,
    IReconciliationJournalRepository,
    IEmissionJournalRepository
{
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  async findByShopifyOrderId(shopifyOrderId: string): Promise<any | null> {
    if (!shopifyOrderId) return null;
    return this.prisma.orderJournal.findUnique({
      where: { shopifyOrderId },
      include: { lines: true },
    });
  }

  async findByBsaleDocumentId(documentId: number, docTypeId: number): Promise<any | null> {
    if (documentId == null || docTypeId == null) return null;
    return this.prisma.orderJournal.findUnique({
      where: {
        bsaleDocumentId_documentTypeId: {
          bsaleDocumentId: documentId,
          documentTypeId: docTypeId,
        },
      },
      include: { lines: true },
    });
  }

  async findById(id: string): Promise<any | null> {
    if (!id) return null;
    return this.prisma.orderJournal.findUnique({
      where: { id },
      include: { lines: true },
    });
  }

  async findBySalesId(salesId: string): Promise<any | null> {
    if (!salesId) return null;
    return this.prisma.orderJournal.findUnique({
      where: { salesId },
      include: { lines: true },
    });
  }

  async findOrderForReconciliation(shopifyOrderId: string): Promise<any | null> {
    return this.prisma.orderJournal.findUnique({
      where: { shopifyOrderId },
    });
  }

  async reclassifyDeliveryModality(
    orderId: string,
    modality: { documentTypeId: number; shippingServiceVariantId: number | null },
  ): Promise<void> {
    await this.prisma.orderJournal.update({
      where: { id: orderId },
      data: {
        documentTypeId: modality.documentTypeId,
        shippingServiceVariantId: modality.shippingServiceVariantId,
      },
    });
  }

  async updateStateToCompleted(
    orderId: string,
    bsaleDocumentId: number,
    bsaleSerialNumber?: string | null,
  ): Promise<void> {
    await this.prisma.orderJournal.update({
      where: { id: orderId },
      data: {
        state: OrderState.COMPLETED,
        bsaleDocumentId,
        ...(bsaleSerialNumber !== undefined ? { bsaleSerialNumber } : {}),
        errorCode: null,
      },
    });
  }

  async updateStateToReviewRequired(
    orderId: string,
    reasonCode: string,
    context: any,
  ): Promise<void> {
    await this.prisma.orderJournal.update({
      where: { id: orderId },
      data: {
        state: OrderState.REVIEW_REQUIRED,
        errorCode: reasonCode,
        reviewContext: context,
      },
    });
  }

  async updateStateToValidated(orderId: string, absenceVerified: boolean): Promise<void> {
    await this.prisma.orderJournal.update({
      where: { id: orderId },
      data: {
        state: OrderState.VALIDATED,
        errorCode: absenceVerified ? 'ABSENCE_VERIFIED_READY_TO_RETRY' : null,
      },
    });
  }

  // ─────────── HU-004 — Emisión automática de documentos BSale ───────────

  async findPendingEmission(): Promise<EmissionOrder[]> {
    const rows = await this.prisma.orderJournal.findMany({
      where: {
        state: { in: [OrderState.RECEIVED, OrderState.VALIDATED, OrderState.MAY_WRITE] },
        bsaleDocumentId: null,
      },
      include: { lines: true },
      orderBy: { createdAt: 'asc' },
    });
    return (await this.attachContactFields(rows)) as unknown as EmissionOrder[];
  }

  /**
   * §7.8 — Fusión de las columnas AÑADIDAS con SQL plano
   * (customer_phone/customer_address/customer_district) sobre las filas ya
   * leídas con el cliente Prisma tipado. Si la base no tiene las columnas
   * (esquema viejo) se devuelve tal cual: la emisión sigue funcionando y los
   * atributos simplemente quedan ausentes.
   */
  private async attachContactFields(rows: any[]): Promise<any[]> {
    if (!rows?.length) return rows;
    try {
      const idList = Prisma.join(rows.map((row) => Prisma.sql`${row.id}::uuid`));
      const contactRows: any[] = await this.prisma.$queryRaw`
        SELECT id, customer_phone, customer_address, customer_district, customer_carrier_hint,
               delivery_mode, delivery_courier, delivery_branch_id, delivery_branch_name,
               delivery_latitude, delivery_longitude, customer_instagram,
               delivery_zip, delivery_region
          FROM orders_journal
         WHERE id IN (${idList})
      `;
      const byId = new Map<string, any>((contactRows ?? []).map((r) => [String(r.id), r]));
      return rows.map((row) => {
        const contact = byId.get(String(row.id));
        return {
          ...row,
          customerPhone: contact?.customer_phone ?? null,
          customerAddress: contact?.customer_address ?? null,
          customerDistrict: contact?.customer_district ?? null,
          customerCarrierHint: contact?.customer_carrier_hint ?? null,
          deliveryMode: contact?.delivery_mode ?? null,
          deliveryCourier: contact?.delivery_courier ?? null,
          deliveryBranchId: contact?.delivery_branch_id ?? null,
          deliveryBranchName: contact?.delivery_branch_name ?? null,
          deliveryLatitude: contact?.delivery_latitude ?? null,
          deliveryLongitude: contact?.delivery_longitude ?? null,
          customerInstagram: contact?.customer_instagram ?? null,
          deliveryZip: contact?.delivery_zip ?? null,
          deliveryRegion: contact?.delivery_region ?? null,
        };
      });
    } catch {
      return rows;
    }
  }

  async findReviewRequired(): Promise<EmissionOrder[]> {
    const rows = await this.prisma.orderJournal.findMany({
      where: { state: OrderState.REVIEW_REQUIRED },
      orderBy: { createdAt: 'asc' },
    });
    return rows as unknown as EmissionOrder[];
  }

  async resolveBsaleVariantIds(shopifyVariantIds: string[]): Promise<Record<string, number>> {
    if (!shopifyVariantIds.length) return {};
    const rows = await this.prisma.variantMapping.findMany({
      where: {
        shopifyVariantId: { in: shopifyVariantIds },
        // Espejo de shopify-bsale-map.json: solo equivalencias usables
        // (MATCH CONFIRMADO / AUTO_SKU); REVIEW_REQUIRED nunca se emite.
        matchStatus: { in: [MatchStatus.MATCH_CONFIRMADO, MatchStatus.AUTO_SKU] },
      },
      select: { shopifyVariantId: true, bsaleVariantId: true },
    });
    return Object.fromEntries(rows.map((r) => [r.shopifyVariantId, r.bsaleVariantId]));
  }

  async persistComputedLines(orderId: string, values: ComputedLineValue[]): Promise<void> {
    if (!values.length) return;
    await this.prisma.$transaction(
      values.map((v) =>
        this.prisma.orderLine.update({
          where: { id: v.lineId },
          data: {
            bsaleNetUnitValue: v.netUnitValue,
            bsaleDiscountPercent: v.discountPercent,
          },
        }),
      ),
    );
  }

  async saveState(
    orderId: string,
    state: OrderState,
    patch?: {
      bsaleDocumentId?: number | null;
      bsaleSerialNumber?: string | null;
      customerName?: string | null;
      errorCode?: string | null;
      reviewContext?: any;
    },
  ): Promise<void> {
    await this.prisma.orderJournal.update({
      where: { id: orderId },
      data: {
        state,
        ...(patch?.bsaleDocumentId !== undefined ? { bsaleDocumentId: patch.bsaleDocumentId } : {}),
        ...(patch?.bsaleSerialNumber !== undefined
          ? { bsaleSerialNumber: patch.bsaleSerialNumber }
          : {}),
        ...(patch?.customerName !== undefined && patch.customerName !== null
          ? { customerName: patch.customerName }
          : {}),
        ...(patch?.errorCode !== undefined ? { errorCode: patch.errorCode } : {}),
        ...(patch?.reviewContext !== undefined
          ? { reviewContext: patch.reviewContext ?? Prisma.DbNull }
          : {}),
      },
    });
  }

  /**
   * S10 — Atomic compare-and-swap for an external BSale void. The row must
   * still match the complete read snapshot; a concurrent transition or reissue
   * makes this update a no-op and only the winner may write the audit.
   */
  async transitionToBsaleVoided(
    snapshot: BsaleVoidSnapshot,
    identityPatch: BsaleVoidIdentityPatch = {},
  ): Promise<boolean> {
    if (!snapshot.orderId || !snapshot.state) return false;

    const result = await this.prisma.orderJournal.updateMany({
      where: {
        id: snapshot.orderId,
        state: snapshot.state,
        errorCode: snapshot.errorCode ?? null,
        salesId: snapshot.salesId ?? null,
        bsaleDocumentId: snapshot.bsaleDocumentId ?? null,
        bsaleSerialNumber: snapshot.bsaleSerialNumber ?? null,
        documentTypeId: snapshot.documentTypeId ?? null,
      } as any,
      data: {
        state: OrderState.FAILED,
        errorCode: 'BSALE_VOIDED',
        ...(identityPatch.bsaleDocumentId !== undefined
          ? { bsaleDocumentId: identityPatch.bsaleDocumentId }
          : {}),
        ...(identityPatch.bsaleSerialNumber !== undefined
          ? { bsaleSerialNumber: identityPatch.bsaleSerialNumber }
          : {}),
      },
    });
    return result.count === 1;
  }

  async listObservations(
    orderId: string,
  ): Promise<Array<{ id: string; text: string; authorName: string; createdAt: Date }>> {
    return this.prisma.orderObservation.findMany({
      where: { orderId },
      orderBy: { createdAt: 'asc' },
      select: { id: true, text: true, authorName: true, createdAt: true },
    });
  }

  /**
   * Contacto REAL del pedido (columnas añadidas con SQL plano: customer_phone
   * / customer_address / customer_district). COALESCE por campo: solo se
   * rellena lo que está vacío, jamás se pisa un valor real y un string vacío
   * deja la columna en NULL.
   */
  async saveContactFields(
    orderId: string,
    contact: {
      customerPhone?: string | null;
      customerAddress?: string | null;
      customerDistrict?: string | null;
      customerCarrierHint?: string | null;
    },
  ): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE orders_journal
         SET customer_phone = COALESCE(customer_phone, ${contact.customerPhone ?? null}),
             customer_address = COALESCE(customer_address, ${contact.customerAddress ?? null}),
             customer_district = COALESCE(customer_district, ${contact.customerDistrict ?? null}),
             customer_carrier_hint = COALESCE(customer_carrier_hint, ${contact.customerCarrierHint ?? null})
       WHERE id = ${orderId}::uuid
    `;
    // Fase 4: los MISMOS contactos (ya resueltos por el COALESCE del legado)
    // en destination/quote del modelo tipado (espejo §4.2).
    await writeTypedState(this.prisma, orderId, { groups: ['destination', 'quote'] });
  }

  /**
   * HU-007 CA-5 — retención por contracargo (columna AÑADIDA con SQL plano
   * `fraud_hold`). Cualquier error de lectura se propaga: el llamador decide
   * (la emisión la trata como SÍ retenida, fail-closed).
   */
  async isFraudHeld(orderId: string): Promise<boolean> {
    const rows: any[] = await this.prisma.$queryRaw`
      SELECT fraud_hold
        FROM orders_journal
       WHERE id = ${orderId}::uuid
    `;
    return rows?.[0]?.fraud_hold === true;
  }

  async createOrderWithLines(data: CreateOrderWithLinesInput | any): Promise<any> {
    const source = data.source ?? 'SHOPIFY';
    const defaultName = source === 'BSALE' ? 'Cliente BSale' : 'Cliente Web FUSE';
    const created = await this.prisma.orderJournal.create({
      data: {
        shopifyOrderId: data.shopifyOrderId ?? null,
        orderNumber: data.orderNumber,
        salesId: data.salesId,
        source,
        channel: data.channel ?? 'WEB',
        state: data.state ?? OrderState.RECEIVED,
        documentTypeId: data.documentTypeId,
        shippingServiceVariantId: data.shippingServiceVariantId ?? null,
        bsaleDocumentId: data.bsaleDocumentId ?? null,
        bsaleSerialNumber: data.bsaleSerialNumber ?? null,
        sellerId: data.sellerId ?? null,
        customerDniRuc: data.customerDniRuc || '',
        customerDocumentType: data.customerDocumentType ?? null,
        customerDocumentNumber: data.customerDocumentNumber ?? null,
        customerName: data.customerName || defaultName,
        errorCode: data.errorCode ?? null,
        grossTotalPen: data.grossTotalPen,
        paidAt: data.paidAt,
        shopifyCreatedAt: data.shopifyCreatedAt ?? null,
        lines: {
          create: (data.lines || []).map((l: any) => ({
            shopifyVariantId: l.shopifyVariantId ?? null,
            bsaleVariantId: l.bsaleVariantId ?? 0,
            quantity: l.quantity,
            shopifyUnitPricePen: l.unitPricePen,
            allocatedDiscountPen: l.discountPen || 0,
            bsaleNetUnitValue: l.bsaleNetUnitValue ?? 0, // Se calculará con TaxAndRoundingCalculator antes de emitir
            bsaleDiscountPercent: l.bsaleDiscountPercent ?? 0,
            isShippingService: l.isShippingService ?? false,
            // Imagen real del producto en Shopify (columna nueva, nullable)
            imageUrl: l.imageUrl ?? null,
          })),
        },
      },
      include: { lines: true },
    });

    // T23: these add-only columns live outside Prisma's typed model. Persist
    // them through SQL instead of silently discarding the ingestion payload.
    const extendedFields = [
      data.customerPhone,
      data.customerAddress,
      data.customerDistrict,
      data.customerProvince,
      data.quoteBulto,
      data.quoteZona,
      data.quoteTariffPen,
    ];
    if (extendedFields.some((value) => value !== undefined)) {
      await this.prisma.$executeRaw`
        UPDATE orders_journal
           SET customer_phone = COALESCE(customer_phone, NULLIF(${data.customerPhone ?? null}, '')),
               customer_address = COALESCE(customer_address, NULLIF(${data.customerAddress ?? null}, '')),
               customer_district = COALESCE(customer_district, NULLIF(${data.customerDistrict ?? null}, '')),
               customer_province = COALESCE(customer_province, NULLIF(${data.customerProvince ?? null}, '')),
               quote_bulto = COALESCE(quote_bulto, NULLIF(${data.quoteBulto ?? null}, '')),
               quote_zona = COALESCE(quote_zona, NULLIF(${data.quoteZona ?? null}, '')),
               quote_tariff_pen = COALESCE(quote_tariff_pen, NULLIF(${data.quoteTariffPen ?? null}, ''))
         WHERE id = ${created.id}::uuid
      `;
    }

    // P2/P3 — elección de entrega del cliente (note_attributes > Address2):
    // fila recién creada, asignación directa (sin COALESCE: el conflicto debe
    // poder quedar en TRUE y los nulos sin señal quedan en NULL).
    const deliveryFields = [
      data.deliveryMode,
      data.deliveryCourier,
      data.deliveryBranchId,
      data.deliveryBranchName,
      data.deliveryBranchAddress,
      data.deliveryBranchDepartment,
      data.deliveryChoiceSource,
      data.deliveryChoiceConflict,
      data.deliveryBranchFound,
      data.deliveryAddress2Raw,
      data.deliveryLatitude,
      data.deliveryLongitude,
      data.customerInstagram,
      data.deliveryZip,
      data.deliveryRegion,
      data.customerCarrierHint,
    ];
    if (deliveryFields.some((value) => value !== undefined)) {
      await this.prisma.$executeRaw`
        UPDATE orders_journal
           SET delivery_mode = ${data.deliveryMode ?? null},
               delivery_courier = ${data.deliveryCourier ?? null},
               delivery_branch_id = ${data.deliveryBranchId ?? null},
               delivery_branch_name = ${data.deliveryBranchName ?? null},
               delivery_branch_address = ${data.deliveryBranchAddress ?? null},
               delivery_branch_department = ${data.deliveryBranchDepartment ?? null},
               delivery_choice_source = ${data.deliveryChoiceSource ?? null},
               delivery_choice_conflict = ${data.deliveryChoiceConflict ?? false},
               delivery_branch_found = ${data.deliveryBranchFound ?? null},
               delivery_address2_raw = ${data.deliveryAddress2Raw ?? null},
               delivery_latitude = ${data.deliveryLatitude ?? null},
               delivery_longitude = ${data.deliveryLongitude ?? null},
               customer_instagram = ${data.customerInstagram ?? null},
               delivery_zip = ${data.deliveryZip ?? null},
               delivery_region = ${data.deliveryRegion ?? null},
               customer_carrier_hint = COALESCE(customer_carrier_hint, NULLIF(${data.customerCarrierHint ?? null}, ''))
         WHERE id = ${created.id}::uuid
      `;
    }

    if (data.salesChannel !== undefined || data.sellerName !== undefined) {
      await this.prisma.$executeRaw`
        UPDATE orders_journal
           SET sales_channel = COALESCE(sales_channel, NULLIF(${data.salesChannel ?? null}, '')),
               seller_name = COALESCE(seller_name, NULLIF(${data.sellerName ?? null}, ''))
         WHERE id = ${created.id}::uuid
      `;
    }

    // Fase 4: la fila `orders` tipada se CREA aquí para toda orden nueva
    // (semántica idempotente del backfill §4.2: orders = toda fila legada) y
    // los grupos escritos arriba se replican al modelo tipado con el MISMO
    // valor persistido en el legado.
    const typedGroups: TypedSyncGroup[] = [];
    if (
      extendedFields.some((value) => value !== undefined) ||
      deliveryFields.some((value) => value !== undefined)
    ) {
      typedGroups.push('destination', 'quote');
    }
    if (deliveryFields.some((value) => value !== undefined)) {
      typedGroups.push('deliveryMode');
    }
    if (
      data.customerInstagram !== undefined ||
      data.salesChannel !== undefined ||
      data.sellerName !== undefined
    ) {
      typedGroups.push('social');
    }
    await writeTypedState(this.prisma, created.id, { groups: typedGroups });

    return created;
  }
}
