import {
  Controller,
  Post,
  Req,
  Headers,
  HttpCode,
  HttpStatus,
  UnauthorizedException,
  ServiceUnavailableException,
  Logger,
} from '@nestjs/common';
import { Request } from 'express';
import { resolveCustomerDocumentFromShopify } from '@fuse/shared-types';
import { HmacVerifier } from '../domain/hmac-verifier';
import { IngestPaidOrderUseCase } from '../application/use-cases/ingest-paid-order.use-case';
import { sumWebhookDiscountAllocations } from '../domain/discount-allocations';

@Controller('webhooks/shopify')
export class WebhooksController {
  private readonly logger = new Logger(WebhooksController.name);
  private readonly hmacVerifier = new HmacVerifier();

  constructor(private readonly ingestUseCase: IngestPaidOrderUseCase) {}

  @Post('orders-paid')
  @HttpCode(HttpStatus.OK)
  async handleOrdersPaid(
    @Req() req: Request,
    @Headers('x-shopify-hmac-sha256') hmacHeader?: string,
  ) {
    const secret = process.env.SHOPIFY_WEBHOOK_SECRET?.trim();
    if (!secret) {
      this.logger.error('[WEBHOOK] SHOPIFY_WEBHOOK_SECRET no configurado en el entorno');
      throw new ServiceUnavailableException(
        'SHOPIFY_WEBHOOK_SECRET no configurado: imposible verificar webhook de Shopify.',
      );
    }

    // 1. Verificación Criptográfica en tiempo constante (Base64)
    // Se verifica SIEMPRE sobre los bytes crudos reales: req.rawBody (que el
    // bootstrap habilita con { rawBody: true } — R2.8). El fallback a la
    // re-serialización solo se usa cuando no hay rawBody (escenarios de test
    // que no lo proveen); con rawBody presente la firma se calcula sobre él.
    const rawBody = (req as any).rawBody || Buffer.from(JSON.stringify(req.body));

    // Fail-safe: la firma se verifica SIEMPRE salvo en 'development' o 'test'.
    // Si NODE_ENV no está definido o trae un valor desconocido (por ejemplo,
    // un servidor donde nadie lo configuró), el webhook NO acepta pedidos sin
    // firma: preferimos rechazar un pedido a ingestir uno sin autenticar.
    const skipsVerification =
      process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';

    if (!skipsVerification || hmacHeader) {
      const isValid = this.hmacVerifier.verify(rawBody, hmacHeader || '', secret);
      if (!isValid) {
        this.logger.warn('[WEBHOOK] Firma HMAC inválida recibida en orders/paid');
        throw new UnauthorizedException('Firma HMAC inválida');
      }
    }

    const payload = req.body;
    if (!payload || !payload.id) {
      return { status: 'IGNORED_NO_PAYLOAD' };
    }

    // 2. Resolver documento del cliente desde note_attributes (customer_document_type /
    //    customer_document_number) con respaldo en shipping_address.company / billing_address.company
    const rawNoteAttributes = Array.isArray(payload.note_attributes)
      ? payload.note_attributes
      : null;
    const company =
      payload.shipping_address?.company || payload.billing_address?.company || '';
    const resolvedDoc = resolveCustomerDocumentFromShopify({
      noteAttributes: rawNoteAttributes,
      company,
    });
    const customerDniRuc = resolvedDoc.documentNumber ?? '';

    const customerName = [
      payload.customer?.first_name || payload.shipping_address?.first_name,
      payload.customer?.last_name || payload.shipping_address?.last_name,
    ]
      .filter(Boolean)
      .join(' ');

    const shippingLine = payload.shipping_lines?.[0];
    // Address2 (P3): el tema registra ahí el courier exacto con el formato
    // estricto acordado (`SHALOM - AGENCIA 175 - PRO`, `OLVA - DOMICILIO`…).
    // Solo ese formato se interpreta; cualquier otro texto es línea 2 normal
    // de la dirección y se ignora (nunca alimenta detección por texto libre).
    const rawShippingTitle = String(shippingLine?.title || '').trim();
    // Card «Retiro» del checkout: el título puede ser la dirección de la
    // sucursal; el código de la línea conserva la señal de retiro.
    const shippingCode =
      [shippingLine?.code, shippingLine?.carrier_identifier]
        .filter(Boolean)
        .map((v: any) => String(v).trim())
        .filter(Boolean)
        .join(' ') || null;
    const shippingPriceStr = String(shippingLine?.price || '0.00');
    const resolvedShippingTitle = rawShippingTitle || shippingCode || 'ENVIO LIMA';

    // T23: Extraer dirección y teléfono del shipping_address (o billing_address)
    const shippingAddr = payload.shipping_address || payload.billing_address;
    const customerPhone = shippingAddr?.phone?.trim() || null;
    const customerAddress = shippingAddr?.address1?.trim() || null;
    const customerAddress2 =
      typeof shippingAddr?.address2 === 'string' ? shippingAddr.address2 : null;
    const customerDistrict = shippingAddr?.city?.trim() || null;
    const customerProvince = shippingAddr?.province?.trim() || null;

    // 3. Ingestar la orden de forma idempotente
    const result = await this.ingestUseCase.execute({
      shopifyOrderId: String(payload.id),
      orderNumber: payload.name || `#${payload.order_number}`,
      financialStatus: payload.financial_status,
      cancelledAt: payload.cancelled_at,
      // Pedido archivado en Shopify (closed_at): nunca se guarda en FUSE.
      closedAt: payload.closed_at ?? null,
      totalPricePen: payload.total_price || '0.00',
      customerDniRuc,
      customerDocumentType: resolvedDoc.documentType,
      customerDocumentNumber: resolvedDoc.documentNumber,
      customerName,
      shippingTitle: resolvedShippingTitle,
      shippingCode,
      // P2: atributos del carrito de la pantalla intermedia del tema.
      noteAttributes: Array.isArray(payload.note_attributes)
        ? payload.note_attributes
        : null,
      customerAddress2,
      shippingPricePen: shippingPriceStr,
      // Fecha de compra real del webhook de Shopify (created_at; processed_at como respaldo)
      shopifyCreatedAt: payload.created_at || payload.processed_at || null,
      shopifyNote: typeof payload.note === 'string' ? payload.note : null,
      // T23: Persistir datos de contacto, dirección y cotización en BD
      customerPhone,
      customerAddress,
      customerDistrict,
      customerProvince,
      // Nota: quoteBulto/quoteZona/quoteTariffPen se calculan en la emisión, no en el webhook
      lineItems: (payload.line_items || []).map((item: any) => ({
        shopifyVariantId: String(item.variant_id),
        bsaleVariantId: 0, // Se cruzará con la tabla variant_mappings
        quantity: item.quantity,
        unitPricePen: item.price,
        // Descuento real de checkout (HU-004): suma de discount_allocations
        // con fallback a total_discount cuando el webhook no lo trae.
        discountPen: sumWebhookDiscountAllocations(item).toFixed(2),
        // Imagen del ítem en el webhook (image_url; variant_image_url como respaldo)
        imageUrl: item?.image_url || item?.variant_image_url || null,
      })),
    });

    this.logger.log(
      `[WEBHOOK] Orden #${payload.name} procesada. Resultado: ${JSON.stringify(result)}`,
    );

    return { status: 'OK', result };
  }
}
