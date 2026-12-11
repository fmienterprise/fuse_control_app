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
      return {
        success: true,
        isDuplicate: true,
        salesId,
        orderJournalId: existing.id,
      };
    }

    // 3. Clasificar modalidad de entrega y tipo de documento BSale (RES-003)
    const normShipping = normalizeTitle(payload.shippingTitle);
    let documentTypeId: number;
    let shippingServiceVariantId: number | null = null;

    if (normShipping === 'RECOJO TIENDA LIMA NORTE' || normShipping.includes('RECOJO')) {
      documentTypeId = BsaleDocumentType.RECOJO_LIMA_NORTE; // 49 (Flete S/ 0)
    } else if (normShipping.includes('PROVINCIA')) {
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
