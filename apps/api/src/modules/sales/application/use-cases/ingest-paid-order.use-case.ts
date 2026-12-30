import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  BsaleDocumentType,
  ShippingServiceVariant,
  CustomerDocumentType,
  resolveCustomerDocumentFromShopify,
  normalizeCustomerDocumentType,
  normalizeCustomerDocumentNumber,
} from '@fuse/shared-types';
import { OrderObservationsService } from '../order-observations.service';
import {
  NoteAttributesInput,
  deliveryChoiceCarrierHint,
  resolveCustomerDeliveryChoice,
} from '../../domain/customer-delivery-choice';

export interface ShopifyOrderLineItem {
  shopifyVariantId: string;
  bsaleVariantId: number;
  quantity: number;
  unitPricePen: string;
  discountPen: string;
  /** URL real de la imagen del producto en Shopify (null cuando la variante no tiene imagen). */
  imageUrl?: string | null;
}

export interface ShopifyOrderPayload {
  shopifyOrderId: string;
  orderNumber: string;
  financialStatus: string;
  cancelledAt: string | null;
  /** Fecha de archivado en Shopify (closed_at REST / closedAt GraphQL). Null/ausente = pedido abierto. */
  closedAt?: string | null;
  totalPricePen: string;
  customerDniRuc: string;
  customerDocumentType?: CustomerDocumentType | null;
  customerDocumentNumber?: string | null;
  customerName: string;
  shippingTitle: string;
  /** Código de la línea de envío/retiro de Shopify (shippingLine.code / shipping_lines[].code). */
  shippingCode?: string | null;
  /**
   * Tipo de método de entrega del fulfillment order de Shopify en GraphQL
   * (PICK_UP = retiro en sucursal elegido en el card «Retiro» del checkout;
   * SHIPPING = envío). En webhook REST no existe: viaja null.
   */
  deliveryMethodType?: string | null;
  /**
   * P2 — atributos del carrito de la pantalla intermedia pre-checkout del tema
   * Shopify (`note_attributes` REST / `noteAttributes` GraphQL). Si traen
   * `delivery_mode` válido mandan sobre la clasificación por shipping_lines.
   */
  noteAttributes?: NoteAttributesInput;
  /**
   * P3 — `shipping_address.address2` del checkout. Solo se interpreta el
   * formato estricto acordado (p. ej. `SHALOM - AGENCIA 175 - PRO`); texto
   * libre cualquiera se ignora y la orden sigue el flujo actual.
   */
  customerAddress2?: string | null;
  shippingPricePen: string;
  /** Fecha de compra real en Shopify (createdAt/processed_at). Null en registros legacy. */
  shopifyCreatedAt?: string | null;
  /** Nota del pedido en Shopify (S6): se persiste como observación con fuente Shopify. */
  shopifyNote?: string | null;
  /** Datos de contacto y dirección del cliente (T23: persistir en BD al ingestar). */
  customerPhone?: string | null;
  customerAddress?: string | null;
  customerDistrict?: string | null;
  customerProvince?: string | null;
  /** Datos de cotización (T23: persistir en BD al ingestar). */
  quoteBulto?: string | null;
  quoteZona?: string | null;
  quoteTariffPen?: string | null;
  lineItems: ShopifyOrderLineItem[];
}

export interface IOrderJournalRepository {
  findByShopifyOrderId(shopifyOrderId: string): Promise<any | null>;
  createOrderWithLines(data: any): Promise<any>;
  /**
   * Corrige la modalidad de una fila ya creada pero SIN emitir: el webhook
   * REST puede haberla clasificado como envío antes de que el poller viera
   * la señal autoritativa de retiro (PICK_UP) de Shopify.
   */
  reclassifyDeliveryModality?(
    orderId: string,
    modality: { documentTypeId: number; shippingServiceVariantId: number | null },
  ): Promise<void>;
}

export const ORDER_JOURNAL_REPOSITORY = Symbol('IOrderJournalRepository');

export interface IngestOrderResult {
  success: boolean;
  salesId?: string;
  isDuplicate?: boolean;
  reason?: string;
  orderJournalId?: string;
}

function normalizeTitle(title: string): string {
  return (title || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

/**
 * Señal de retiro en tienda. El checkout de Shopify ahora ofrece el card
 * «Retiro» (sucursal Calle Manuel Ascencio Segura 307, gratis) además del
 * card «Envío»: el método ya no se llama «RECOJO TIENDA LIMA NORTE», así que
 * la clasificación mira TODAS las señales que Shopify expone:
 *  - deliveryMethod.methodType = PICK_UP (GraphQL, autoritativa);
 *  - palabras de retiro en el título o código de la línea (RECOJO, RETIRO,
 *    PICKUP/PICK UP, EN TIENDA).
 * Sin estas señales el comportamiento es el de siempre (provincia o Lima).
 */
function normalizeSignal(...parts: Array<string | null | undefined>): string {
  return parts
    .filter(Boolean)
    .join(' ')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isPickupSignal(payload: ShopifyOrderPayload): boolean {
  const methodType = normalizeSignal(payload.deliveryMethodType);
  if (methodType === 'PICK UP' || methodType === 'PICKUP') return true;
  const haystack = normalizeSignal(payload.shippingTitle, payload.shippingCode);
  return (
    haystack.includes('RECOJO') ||
    haystack.includes('RETIRO') ||
    haystack.includes('PICKUP') ||
    haystack.includes('PICK UP') ||
    haystack.includes('EN TIENDA')
  );
}

/**
 * Caso de Uso de Ingesta Idempotente de Órdenes
 * Responsabilidad:
 * 1. Filtrar órdenes no pagadas o canceladas.
 * 2. Deduplicar atómicamente por shopifyOrderId y salesId = "SHOPIFY-{id}".
 * 3. Clasificar entre Tipo 49 (Recojo Lima Norte) y Tipo 50 (Envío con variantes 453 o 454).
 */
@Injectable()
export class IngestPaidOrderUseCase {
  constructor(
    @Inject(ORDER_JOURNAL_REPOSITORY)
    private readonly repo: IOrderJournalRepository,
    private readonly observations: OrderObservationsService,
  ) {}

  private readonly logger = new Logger(IngestPaidOrderUseCase.name);

  /** S6 — idempotente en el servicio; un fallo aquí nunca rompe la ingesta. */
  private async persistShopifyNote(orderJournalId: string, note?: string | null): Promise<void> {
    const text = (note ?? '').trim();
    if (!text) return;
    try {
      await this.observations.createFromShopify(orderJournalId, text);
    } catch (err: any) {
      this.logger.error(
        `No se pudo guardar la nota de Shopify del pedido ${orderJournalId}: ${String(err?.message || err)}`,
      );
    }
  }

  async execute(payload: ShopifyOrderPayload): Promise<IngestOrderResult> {
    // 1. Validar que la orden esté pagada, no cancelada y NO archivada.
    // Una orden archivada en Shopify (closedAt) nunca entra a FUSE: sin este
    // filtro el poller la reingresaba aunque se borrara de FUSE Control.
    if (payload.closedAt != null) {
      return {
        success: false,
        reason: 'ORDER_ARCHIVED',
      };
    }
    if (payload.financialStatus !== 'paid' || payload.cancelledAt !== null) {
      return {
        success: false,
        reason: 'ORDER_NOT_PAID',
      };
    }

    const salesId = `SHOPIFY-${payload.shopifyOrderId}`;

    // P2/P3 — Elección de entrega del cliente (pantalla intermedia del tema):
    // atributos `note_attributes` > Address2 estricto > clasificación actual
    // por shipping_lines. Sin ninguna señal, todo queda como siempre.
    const resolvedChoice = resolveCustomerDeliveryChoice({
      noteAttributes: payload.noteAttributes,
      address2: payload.customerAddress2,
    });
    const choice = resolvedChoice.choice;

    // 3. Clasificar modalidad de entrega y tipo de documento BSale (RES-003/P5)
    const normShipping = normalizeTitle(payload.shippingTitle);
    const normShippingWithCode = normalizeSignal(payload.shippingTitle, payload.shippingCode);
    // «PAGAR EN AGENCIA» (S/ 0.00) existe como opción en AMBOS perfiles de
    // Shopify (Lima/Callao S/ 12 y Provincia S/ 17) y su título no trae la
    // zona: ahí la región del cliente decide la variante (fuera de
    // Lima/Callao = perfil Provincia). Sin región registrada se conserva el
    // comportamiento actual (LIMA_Y_CALLAO).
    const customerRegion = normalizeSignal(payload.customerProvince);
    const isPayAtAgencySignal = normShippingWithCode.includes('PAGAR EN AGENCIA');
    const isProvinciaSignal =
      normShipping.includes('PROVINCIA') ||
      normShippingWithCode.includes('PROVINCIA') ||
      (isPayAtAgencySignal &&
        customerRegion !== '' &&
        customerRegion !== 'LIMA' &&
        customerRegion !== 'CALLAO');
    const shippingVariantId = isProvinciaSignal
      ? ShippingServiceVariant.PROVINCIA // 454
      : ShippingServiceVariant.LIMA_Y_CALLAO; // 453

    let documentTypeId: number;
    let shippingServiceVariantId: number | null = null;
    if (choice) {
      // P5.1: store_pickup → 49; home_delivery/courier_branch → 50.
      documentTypeId =
        choice.deliveryMode === 'store_pickup'
          ? BsaleDocumentType.RECOJO_LIMA_NORTE // 49
          : BsaleDocumentType.ENVIO; // 50
      shippingServiceVariantId =
        documentTypeId === BsaleDocumentType.ENVIO ? shippingVariantId : null;
    } else if (isPickupSignal(payload)) {
      documentTypeId = BsaleDocumentType.RECOJO_LIMA_NORTE; // 49 (Flete S/ 0)
    } else {
      documentTypeId = BsaleDocumentType.ENVIO; // 50
      shippingServiceVariantId = shippingVariantId;
    }

    // 2. Control estricto de Idempotencia previa
    const existing = await this.repo.findByShopifyOrderId(payload.shopifyOrderId);
    if (existing) {
      await this.persistShopifyNote(existing.id, payload.shopifyNote);
      // Corrección de modalidad: si una primera pasada clasificó distinto de
      // la modalidad objetivo (elección P2/P3 o señal PICK_UP autoritativa) y
      // la fila aún no tiene documento BSale, se corrige antes de emitir.
      // La clasificación por defecto (sin señal) NUNCA corrige una fila previa.
      const correctionAuthoritative = choice !== null || isPickupSignal(payload);
      if (
        correctionAuthoritative &&
        Number(existing.documentTypeId) !== documentTypeId &&
        existing.bsaleDocumentId == null &&
        !existing.bsaleSerialNumber &&
        String(existing.state ?? '') !== 'FAILED' &&
        typeof this.repo.reclassifyDeliveryModality === 'function'
      ) {
        try {
          await this.repo.reclassifyDeliveryModality(existing.id, {
            documentTypeId,
            shippingServiceVariantId,
          });
          this.logger.warn(
            `[INGEST] Modalidad corregida a ${documentTypeId} para la orden ${payload.orderNumber}: la fila previa (${existing.documentTypeId}) seguía sin emitir.`,
          );
        } catch (err: any) {
          this.logger.error(
            `[INGEST] No se pudo corregir la modalidad de ${payload.orderNumber}: ${String(err?.message || err)}`,
          );
        }
      }
      return {
        success: true,
        isDuplicate: true,
        salesId,
        orderJournalId: existing.id,
      };
    }

    // 4. Crear orden atómica con sus líneas
    const resolvedDoc = resolveCustomerDocumentFromShopify({
      noteAttributes: Array.isArray(payload.noteAttributes) ? payload.noteAttributes : null,
      company: payload.customerDocumentNumber ?? payload.customerDniRuc,
    });
    const finalDocumentType =
      normalizeCustomerDocumentType(payload.customerDocumentType) ?? resolvedDoc.documentType ?? null;
    const finalDocumentNumber =
      normalizeCustomerDocumentNumber(payload.customerDocumentNumber) ||
      resolvedDoc.documentNumber ||
      (payload.customerDniRuc ? payload.customerDniRuc.trim() : '') ||
      null;
    const finalCustomerDniRuc = finalDocumentNumber ?? (payload.customerDniRuc || '');

    const orderInput = {
      shopifyOrderId: payload.shopifyOrderId,
      orderNumber: payload.orderNumber,
      salesId,
      documentTypeId,
      shippingServiceVariantId,
      customerDniRuc: finalCustomerDniRuc,
      customerDocumentType: finalDocumentType,
      customerDocumentNumber: finalDocumentNumber,
      customerName: payload.customerName,
      grossTotalPen: payload.totalPricePen,
      paidAt: new Date(),
      // Fecha de compra real de Shopify (no confundir con el timestamp de ingestión paidAt)
      shopifyCreatedAt: payload.shopifyCreatedAt ?? null,
      // T23: Persistir datos de contacto, dirección y cotización en BD al ingestar
      customerPhone: payload.customerPhone ?? null,
      customerAddress: payload.customerAddress ?? null,
      customerDistrict: payload.customerDistrict ?? null,
      customerProvince: payload.customerProvince ?? null,
      quoteBulto: payload.quoteBulto ?? null,
      quoteZona: payload.quoteZona ?? null,
      quoteTariffPen: payload.quoteTariffPen ?? null,
      // P2/P3: elección de entrega del cliente con campos propios (precarga en
      // la bandeja; jamás texto libre reutilizado). Null sin ninguna señal.
      deliveryMode: choice?.deliveryMode ?? null,
      deliveryCourier: choice?.courier ?? null,
      deliveryBranchId: choice?.branchId ?? null,
      deliveryBranchName: choice?.branchName ?? null,
      deliveryBranchAddress: choice?.branchAddress ?? null,
      deliveryBranchDepartment: choice?.branchDepartment ?? null,
      deliveryChoiceSource: choice?.source ?? null,
      deliveryChoiceConflict: resolvedChoice.conflict,
      deliveryBranchFound: resolvedChoice.branchFound,
      deliveryAddress2Raw: resolvedChoice.rawAddress2,
      deliveryLatitude: resolvedChoice.deliveryLatitude,
      deliveryLongitude: resolvedChoice.deliveryLongitude,
      customerInstagram: resolvedChoice.customerInstagram,
      deliveryZip: resolvedChoice.deliveryZip,
      deliveryRegion: resolvedChoice.deliveryRegion,
      customerCarrierHint: deliveryChoiceCarrierHint(choice),
      // Imagen real del producto por línea (null explícito cuando Shopify no tiene imagen)
      lines: [
        ...payload.lineItems.map((l) => ({ ...l, imageUrl: l.imageUrl ?? null })),
        // Flete explícito: la vista jamás infiere el pago del total, así que
        // sin esta línea el pedido se ve "Envío no pagado" aunque Shopify sí
        // cobró el flete. S/ 0.00 = envío gratis (gratis desde S/ 500).
        // La emisión la salta y agrega el flete una sola vez desde
        // shippingServiceVariantId: sin doble cargo.
        ...(documentTypeId === BsaleDocumentType.ENVIO && shippingServiceVariantId != null
          ? [
              {
                shopifyVariantId: `shipping-${shippingServiceVariantId}`,
                bsaleVariantId: shippingServiceVariantId,
                quantity: 1,
                unitPricePen: payload.shippingPricePen || '0.00',
                discountPen: '0.00',
                isShippingService: true,
                imageUrl: null,
              },
            ]
          : []),
      ],
    };

    // R2.16 — idempotencia ante carrera concurrente (webhook + poll-now):
    // otro escritor ganó la unique constraint de shopifyOrderId y el create
    // revienta con P2002. Se re-lee y se responde como duplicado, exactamente
    // igual que el caso «ya existe» de arriba: jamás un 500 a Shopify.
    let created: any;
    try {
      created = await this.repo.createOrderWithLines(orderInput);
    } catch (err: any) {
      if (err?.code !== 'P2002') throw err;
      const concurrent = await this.repo.findByShopifyOrderId(payload.shopifyOrderId);
      if (!concurrent) throw err;
      this.logger.warn(
        `[INGEST] Carrera concurrente en la orden ${payload.orderNumber}: se responde como duplicado (id ${concurrent.id}).`,
      );
      return {
        success: true,
        isDuplicate: true,
        salesId,
        orderJournalId: concurrent.id,
      };
    }

    await this.persistShopifyNote(created.id, payload.shopifyNote);

    return {
      success: true,
      salesId,
      orderJournalId: created.id,
    };
  }
}
