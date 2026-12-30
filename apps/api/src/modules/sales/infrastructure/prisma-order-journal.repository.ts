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
import {
  emptyToNull,
  splitSocialHandle,
  writeTypedState,
  TypedSyncGroup,
  TypedWriteValues,
  LegacyOrderRow,
  mapLegacyRowToOrder,
} from '../application/dual-write-orders.service';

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
    // T60: paridad journal → orders de la nueva modalidad (mismo espejo de
    // superficie degradable de las transiciones de estado: sin modelo
    // `orders` no se espeja, con él el valor sale de la fila YA escrita).
    await this.mirrorStateToTypedOrder(orderId);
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
    await this.mirrorStateToTypedOrder(orderId);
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
    await this.mirrorStateToTypedOrder(orderId);
  }

  async updateStateToValidated(orderId: string, absenceVerified: boolean): Promise<void> {
    await this.prisma.orderJournal.update({
      where: { id: orderId },
      data: {
        state: OrderState.VALIDATED,
        errorCode: absenceVerified ? 'ABSENCE_VERIFIED_READY_TO_RETRY' : null,
      },
    });
    await this.mirrorStateToTypedOrder(orderId);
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
   * §7.8 — Fusión de las columnas AÑADIDAS con SQL plano sobre las filas ya
   * leídas con el cliente Prisma tipado. Fase 4 (contract §4.2): los hechos
   * dropeados (dirección/courier/branch/coords/…) salen del satélite
   * tipado — el SELECT crudo sobre columnas inexistentes fallaba con 42703
   * en un esquema post-DROP. Si la base no tiene la fila tipada se devuelve
   * tal cual: la emisión sigue funcionando y los atributos quedan ausentes.
   */
  private async attachContactFields(rows: any[]): Promise<any[]> {
    if (!rows?.length) return rows;
    try {
      // keep-list: `customer_phone` (y solo eso) sigue en el legado declarado.
      const idList = Prisma.join(rows.map((row) => Prisma.sql`${row.id}::uuid`));
      const phoneRows: any[] = await this.prisma.$queryRaw`
        SELECT id, customer_phone
          FROM orders_journal
         WHERE id IN (${idList})
      `;
      const phoneById = new Map<string, any>((phoneRows ?? []).map((r) => [String(r.id), r]));
      // Hechos dropeados: una sola lectura tipada por lote (orders +
      // order_shipments cruzados por salesId), misma forma de salida.
      const salesIds = rows
        .map((row) => row?.salesId)
        .filter((salesId) => Boolean(salesId));
      const typedById = new Map<string, any>();
      if (salesIds.length > 0 && typeof this.prisma.order?.findMany === 'function') {
        const typedRows: any[] = await this.prisma.order.findMany({
          where: { salesId: { in: salesIds } },
          select: {
            salesId: true,
            customerSocialHandle: true,
            shipment: {
              select: { deliveryMode: true, destination: true, quote: true },
            },
          },
        });
        for (const typed of typedRows ?? []) {
          typedById.set(String(typed.salesId), typed);
        }
      }
      return rows.map((row) => {
        const phone = phoneById.get(String(row.id));
        const typed = row?.salesId ? typedById.get(String(row.salesId)) : null;
        const destination = typed?.shipment?.destination ?? null;
        const branch = destination?.branch ?? null;
        const quote = typed?.shipment?.quote ?? null;
        return {
          ...row,
          customerPhone: phone?.customer_phone ?? null,
          customerAddress: destination?.address ?? null,
          customerDistrict: destination?.district ?? null,
          customerCarrierHint: quote?.carrierHint ?? null,
          deliveryMode: typed?.shipment?.deliveryMode ?? null,
          deliveryCourier: quote?.courier ?? null,
          deliveryBranchId: branch?.id ?? null,
          deliveryBranchName: branch?.name ?? null,
          deliveryLatitude: destination?.coords?.lat ?? null,
          deliveryLongitude: destination?.coords?.lng ?? null,
          customerInstagram: splitSocialHandle(typed?.customerSocialHandle ?? null)
            .customerInstagram,
          deliveryZip: destination?.zip ?? null,
          deliveryRegion: destination?.region ?? null,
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

  /**
   * T51 — Espejo winner-only de una transición de estado recién escrita en
   * `orders_journal` hacia la fila tipada `orders` (paridad §4.2). Restaura
   * el espejo que el diseño original tenía en estas rutas (ed5699b lo hacía
   * con `syncOrder` tras ganar la carrera: «state/errorCode del legado →
   * orders»; 481d102 lo retiró al jubilar el dual-write sin reemplazo tipado
   * para keep-list `state`/`errorCode` → divergencia viva en producción).
   *
   * Los valores salen del mapa ÚNICO `mapLegacyRowToOrder` releyendo la fila
   * YA escrita (misma semántica byte-a-byte que backfill/paridad); solo se
   * consumen campos keep-list del modelo (`state`, `errorCode`, `customerName`,
   * identidad BSale, `reviewContext`, `updatedAt`) y la modalidad operativa
   * (`documentTypeId`/`shippingServiceVariantId` — T60), por eso el cast: el
   * modelo Prisma no declara las columnas dropeadas que el mapa tolera
   * ausentes.
   *
   * Degradación de superficie idéntica a `writeTypedState`: un doble sin
   * modelo `order` o sin re-lectura del journal simplemente no espeja (los
   * specs legados siguen verdes); en producción la superficie siempre existe.
   * Si el espejo falla el error SE PROPOGA (regla T40): la divergencia no
   * puede quedarse silenciosa.
   */
  private async mirrorStateToTypedOrder(orderId: string): Promise<void> {
    const surface =
      !!this.prisma?.order &&
      typeof this.prisma.orderJournal?.findUnique === 'function' &&
      typeof this.prisma.order?.updateMany === 'function';
    if (!surface) return;

    const row = await this.prisma.orderJournal.findUnique({ where: { id: orderId } });
    if (!row?.salesId) return;

    const mapped = mapLegacyRowToOrder(row as unknown as LegacyOrderRow);
    await this.prisma.order.updateMany({
      where: { salesId: row.salesId },
      data: {
        state: mapped.state,
        errorCode: mapped.errorCode,
        customerName: mapped.customerName,
        documentTypeId: mapped.documentTypeId,
        shippingServiceVariantId: mapped.shippingServiceVariantId,
        bsaleDocumentId: mapped.bsaleDocumentId,
        bsaleSerialNumber: mapped.bsaleSerialNumber,
        reviewContext: mapped.reviewContext as any,
        updatedAt: mapped.updatedAt,
      },
    });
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
    // T51: paridad journal → orders de la transición recién escrita.
    await this.mirrorStateToTypedOrder(orderId);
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
    // T51: paridad journal → orders SOLO cuando la carrera se gana (mismo
    // criterio winner-only del espejo original de ed5699b).
    if (result.count === 1) {
      await this.mirrorStateToTypedOrder(snapshot.orderId);
    }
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
    // T50 (R2.12): read-modify-write de los bloques JSONB tipados
    // destination/quote — la lectura de los bloques AMBAS escrituras (pisón
    // legado + espejo tipado) corren dentro de UNA $transaction y los
    // bloques se leen desde el handle del tx: el poller BSale y una edición
    // de operador no pueden leer el mismo bloque y pisarse (lost update).
    await this.runInTransaction(async (db) => {
      // keep-list: `customer_phone` sigue escribiéndose en `orders_journal`
      // (no se dropea) con el MISMO COALESCE de siempre.
      await db.$executeRaw`
        UPDATE orders_journal
           SET customer_phone = COALESCE(customer_phone, ${contact.customerPhone ?? null})
         WHERE id = ${orderId}::uuid
      `;
      // §4.2: dirección/distrito/hint tipados con la MISMA semántica
      // COALESCE («solo se rellena lo vacío») evaluada sobre la fila TIPADA
      // viva — la verdad del modelo desde la Fase 4 (en pre-cambio ambas
      // coincidían por paridad).
      const typed = await this.loadTypedContactBlocks(db, orderId);
      const destination: Record<string, unknown> = { ...(typed.destination ?? {}) };
      if (contact.customerAddress && destination.address == null) {
        destination.address = emptyToNull(contact.customerAddress);
      }
      if (contact.customerDistrict && destination.district == null) {
        destination.district = emptyToNull(contact.customerDistrict);
      }
      const quote: Record<string, unknown> = { ...(typed.quote ?? {}) };
      if (contact.customerCarrierHint && quote.carrierHint == null) {
        quote.carrierHint = emptyToNull(contact.customerCarrierHint);
      }
      await writeTypedState(db, orderId, {
        groups: ['destination', 'quote'],
        values: { destination, quote },
      });
    });
  }

  /**
   * T50 (R2.12) — ejecuta `fn` dentro de UNA `$transaction` cuando el
   * cliente la ofrece (forma callback T46, siempre en producción). Dobles
   * de test / entornos sin `$transaction`: ejecución directa (el mismo
   * comportamiento de siempre).
   */
  private async runInTransaction<T>(fn: (db: any) => Promise<T>): Promise<T> {
    if (typeof (this.prisma as any)?.$transaction === 'function') {
      return (this.prisma as any).$transaction((tx: any) => fn(tx));
    }
    return fn(this.prisma);
  }

  /** Bloques tipados vivos (destination/quote) para resolver COALESCE. */
  private async loadTypedContactBlocks(
    db: any,
    orderId: string,
  ): Promise<{
    destination: any;
    quote: any;
  }> {
    try {
      const journal = await db.orderJournal.findFirst({
        where: { id: orderId },
        select: { salesId: true },
      });
      if (!journal) return { destination: null, quote: null };
      const typed = await db.order.findUnique({
        where: { salesId: journal.salesId },
        select: { shipment: { select: { destination: true, quote: true } } },
      });
      return {
        destination: typed?.shipment?.destination ?? null,
        quote: typed?.shipment?.quote ?? null,
      };
    } catch {
      return { destination: null, quote: null };
    }
  }

  /**
   * HU-007 CA-5 — retención por contracargo (columna AÑADIDA con SQL plano
   * `fraud_hold`). Cualquier error de lectura se propaga: el llamador decide
   * (la emisión la trata como SÍ retenida, fail-closed).
   */
  async isFraudHeld(orderId: string): Promise<boolean> {
    // §4.2: `fraud_hold` es columna dropeada — el estado vivo es
    // `orders.isFraudHeld` (puente por salesId). El error de lectura se
    // propaga igual que antes: la emisión lo trata como SÍ retenida
    // (fail-closed).
    const journal = await this.prisma.orderJournal.findFirst({
      where: { id: orderId },
      select: { salesId: true },
    });
    if (!journal) return false;
    const typed = await this.prisma.order.findUnique({
      where: { salesId: journal.salesId },
      select: { isFraudHeld: true },
    });
    return typed?.isFraudHeld === true;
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

    // T23: these add-only columns live outside Prisma's typed model. Tras el
    // contract §4.2 SOLO `customer_phone` (keep-list) sigue escribiéndose en
    // `orders_journal`; los hechos dropeados viajan 100% tipados abajo.
    const extendedFields = [
      data.customerPhone,
      data.customerAddress,
      data.customerDistrict,
      data.customerProvince,
      data.quoteBulto,
      data.quoteZona,
      data.quoteTariffPen,
    ];
    const extendedG = extendedFields.some((value) => value !== undefined);
    if (extendedG) {
      await this.prisma.$executeRaw`
        UPDATE orders_journal
           SET customer_phone = COALESCE(customer_phone, NULLIF(${data.customerPhone ?? null}, ''))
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
    const deliveryG = deliveryFields.some((value) => value !== undefined);

    // Fase 4/contract §4.2: la fila `orders` tipada se CREA aquí para toda
    // orden nueva (semántica idempotente del backfill) y los hechos de las
    // columnas dropeadas (`customer_address`/`quote_*`/`delivery_*`/
    // `sales_channel`/`seller_name`) viajan como valores EXPLÍCITOS — la
    // fila legada ya no los guarda, así que no hay nada que re-leer.
    const typedGroups: TypedSyncGroup[] = [];
    const values: TypedWriteValues = {};
    if (extendedG || deliveryG) {
      typedGroups.push('destination', 'quote');
      const destination: Record<string, unknown> = {};
      const quote: Record<string, unknown> = {};
      if (extendedG) {
        destination.address = emptyToNull(data.customerAddress);
        destination.district = emptyToNull(data.customerDistrict);
        destination.province = emptyToNull(data.customerProvince);
        quote.bulto = emptyToNull(data.quoteBulto);
        quote.zona = emptyToNull(data.quoteZona);
        quote.tariffPen = emptyToNull(data.quoteTariffPen);
      }
      if (deliveryG) {
        destination.address2Raw = emptyToNull(data.deliveryAddress2Raw);
        destination.region = emptyToNull(data.deliveryRegion);
        destination.zip = emptyToNull(data.deliveryZip);
        const hasCoords =
          data.deliveryLatitude !== null && data.deliveryLatitude !== undefined &&
          data.deliveryLongitude !== null && data.deliveryLongitude !== undefined;
        destination.coords = hasCoords
          ? { lat: Number(data.deliveryLatitude), lng: Number(data.deliveryLongitude) }
          : null;
        destination.branch = {
          id: emptyToNull(data.deliveryBranchId),
          name: emptyToNull(data.deliveryBranchName),
          address: emptyToNull(data.deliveryBranchAddress),
          department: emptyToNull(data.deliveryBranchDepartment),
          found: data.deliveryBranchFound ?? null,
        };
        quote.courier = emptyToNull(data.deliveryCourier);
        quote.carrierHint = emptyToNull(data.customerCarrierHint);
        quote.choiceSource = emptyToNull(data.deliveryChoiceSource);
        quote.choiceConflict = data.deliveryChoiceConflict === true;
      }
      values.destination = destination;
      values.quote = quote;
    }
    if (deliveryG) {
      typedGroups.push('deliveryMode');
      values.deliveryMode = emptyToNull(data.deliveryMode);
    }
    if (
      data.customerInstagram !== undefined ||
      data.salesChannel !== undefined ||
      data.sellerName !== undefined
    ) {
      typedGroups.push('social');
      if (data.salesChannel !== undefined) {
        values.salesChannel = emptyToNull(data.salesChannel);
      }
      if (data.customerInstagram !== undefined || data.sellerName !== undefined) {
        // §2.1: handle tipado = instagram ?? seller_name.
        values.customerSocialHandle =
          emptyToNull(data.customerInstagram) ?? emptyToNull(data.sellerName);
      }
    }
    await writeTypedState(this.prisma, created.id, { groups: typedGroups, values });

    return created;
  }
}
