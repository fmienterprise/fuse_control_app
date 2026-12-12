import { Inject, Injectable, Logger } from '@nestjs/common';
import { BsaleDocumentType, ShippingServiceVariant } from '@fuse/shared-types';
import { OrderObservationsService } from '../order-observations.service';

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

    // 2. Control estricto de Idempotencia previa
    const existing = await this.repo.findByShopifyOrderId(payload.shopifyOrderId);
    if (existing) {
      await this.persistShopifyNote(existing.id, payload.shopifyNote);
      // Corrección de modalidad: si el webhook creó la fila como envío pero
      // esta pasada trae la señal autoritativa de retiro (PICK_UP), se corrige
      // a recojo SOLO si aún no tiene documento BSale (nunca tras emitir).
      if (
        isPickupSignal(payload) &&
        Number(existing.documentTypeId) === BsaleDocumentType.ENVIO &&
        existing.bsaleDocumentId == null &&
        !existing.bsaleSerialNumber &&
        String(existing.state ?? '') !== 'FAILED' &&
        typeof this.repo.reclassifyDeliveryModality === 'function'
      ) {
        try {
          await this.repo.reclassifyDeliveryModality(existing.id, {
            documentTypeId: BsaleDocumentType.RECOJO_LIMA_NORTE, // 49
            shippingServiceVariantId: null,
          });
          this.logger.warn(
            `[INGEST] Modalidad corregida a recojo (49) para la orden ${payload.orderNumber}: llegó como envío sin emitir.`,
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

    // 3. Clasificar modalidad de entrega y tipo de documento BSale (RES-003)
    const normShipping = normalizeTitle(payload.shippingTitle);
    const normShippingWithCode = normalizeSignal(payload.shippingTitle, payload.shippingCode);
    let documentTypeId: number;
    let shippingServiceVariantId: number | null = null;

    if (isPickupSignal(payload)) {
      documentTypeId = BsaleDocumentType.RECOJO_LIMA_NORTE; // 49 (Flete S/ 0)
    } else if (normShipping.includes('PROVINCIA') || normShippingWithCode.includes('PROVINCIA')) {
      documentTypeId = BsaleDocumentType.ENVIO; // 50
      shippingServiceVariantId = ShippingServiceVariant.PROVINCIA; // 454
    } else {
      // Envío Lima y Callao (Olva o Shalom)
      documentTypeId = BsaleDocumentType.ENVIO; // 50
      shippingServiceVariantId = ShippingServiceVariant.LIMA_Y_CALLAO; // 453
    }

    // 4. Crear orden atómica con sus líneas
    const created = await this.repo.createOrderWithLines({
      shopifyOrderId: payload.shopifyOrderId,
      orderNumber: payload.orderNumber,
      salesId,
      documentTypeId,
      shippingServiceVariantId,
      customerDniRuc: payload.customerDniRuc,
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
      // Imagen real del producto por línea (null explícito cuando Shopify no tiene imagen)
      lines: payload.lineItems.map((l) => ({ ...l, imageUrl: l.imageUrl ?? null })),
    });

    await this.persistShopifyNote(created.id, payload.shopifyNote);

    return {
      success: true,
      salesId,
      orderJournalId: created.id,
    };
  }
}
