import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { SALES_DATA_PORT, SalesDataPort } from '../../ports/sales-data.port';
import { sumShippingServiceLines } from '../../../domain/shipping-service-totals';
// F5 hallazgo #3 — el pago del flete (umbral de envío gratis incluido) lo
// resuelve el dominio de envíos; el detalle solo lo expone en el DTO.
import { decideShippingPayment } from '../../../../shipping/domain/free-shipping';
import { SalesOrderLookupService } from './sales-order-lookup.service';
import { flowRowFromTypedOrder } from './get-orders.query';

/**
 * `GET /sales/orders/:id` — Detalle individual por UUID o shopifyOrderId,
 * incluyendo columnas add-only (`shipping_shalom_clave`, guía, PIN,
 * cotización, dirección y contacto) leídas con SQL plano y el mismo
 * enriquecimiento de líneas (nombre, talla, SKU y stock real de BSale).
 */
@Injectable()
export class GetSalesOrderDetailUseCase {
  constructor(
    @Inject(SALES_DATA_PORT) private readonly data: SalesDataPort,
    private readonly lookup: SalesOrderLookupService,
  ) {}

  async execute(id: string) {
    const order = await this.lookup.findByIdOrShopifyId(id, true);
    if (!order) {
      throw new NotFoundException(`ORDER_NOT_FOUND: no existe la orden ${String(id ?? '').trim()}`);
    }

    // Fase 3 (T5/S2): las columnas add-only salen del modelo tipado
    // `orders` + `order_shipments` (JSONB destination/quote/fraud_hold_meta),
    // cruzando por `salesId` (el id de `orders` es un uuid nuevo distinto del
    // legado). Sin SQL contra columnas invisibles.
    let flowRow: Record<string, any> = {};
    const data = this.data as any;
    if (order.salesId && typeof data.order?.findUnique === 'function') {
      try {
        const typed = await data.order.findUnique({
          where: { salesId: order.salesId },
          select: {
            isFraudHeld: true,
            fraudHoldMeta: true,
            customerPhone: true,
            salesChannel: true,
            shipment: {
              select: {
                flowState: true,
                deliveryMode: true,
                carrier: true,
                guideNumber: true,
                courierVerificationCode: true,
                pickupPin: true,
                dispatchSerial: true,
                dispatchRetry: true,
                preparedBy: true,
                preparedAt: true,
                destination: true,
                quote: true,
              },
            },
          },
        });
        if (typed) flowRow = flowRowFromTypedOrder(typed);
      } catch {
        flowRow = {};
      }
    }
    // §2.1 (par social customer_instagram/seller_name, un solo
    // customer_social_handle tipado) y §4.1 (branch.found NULL → false) no son
    // invertibles desde el modelo tipado: esa lectura mínima permanece en el
    // legado para conservar el DTO byte a byte hasta la Fase 4.
    if (typeof data.$queryRaw === 'function') {
      try {
        const rows = await data.$queryRaw`
          SELECT seller_name, customer_instagram, delivery_branch_found
            FROM orders_journal
           WHERE id = ${order.id}::uuid
           LIMIT 1
        `;
        const legacy = Array.isArray(rows) ? rows[0] : null;
        if (legacy) {
          flowRow.seller_name = legacy.seller_name ?? null;
          flowRow.customer_instagram = legacy.customer_instagram ?? null;
          flowRow.delivery_branch_found = legacy.delivery_branch_found ?? null;
        }
      } catch {
        // Base sin esas columnas: los campos responden como ausentes (null).
      }
    }

    const lines = Array.isArray(order.lines) ? order.lines : [];
    let mappingByVariant = new Map<string, any>();
    let mappingByBsaleVariant = new Map<number, any>();
    if (lines.length > 0 && typeof this.data.variantMapping?.findMany === 'function') {
      const variantIds = Array.from(
        new Set(
          lines
            .filter((l: any) => !l.isShippingService && l.shopifyVariantId)
            .map((l: any) => String(l.shopifyVariantId)),
        ),
      );
      const bsaleVariantIds = Array.from(
        new Set(
          lines
            .filter((l: any) => !l.isShippingService && Number(l.bsaleVariantId) > 0)
            .map((l: any) => Number(l.bsaleVariantId)),
        ),
      );
      if (variantIds.length > 0 || bsaleVariantIds.length > 0) {
        try {
          const orClauses: any[] = [];
          if (variantIds.length > 0) orClauses.push({ shopifyVariantId: { in: variantIds } });
          if (bsaleVariantIds.length > 0) orClauses.push({ bsaleVariantId: { in: bsaleVariantIds } });
          const mappings = await this.data.variantMapping.findMany({
            where: orClauses.length === 1 ? orClauses[0] : { OR: orClauses },
            include: { snapshot: true },
          });
          mappingByVariant = new Map(mappings.map((m: any) => [String(m.shopifyVariantId), m]));
          mappingByBsaleVariant = new Map(
            mappings
              .filter((m: any) => Number(m.bsaleVariantId) > 0)
              .map((m: any) => [Number(m.bsaleVariantId), m]),
          );
        } catch {
          mappingByVariant = new Map();
          mappingByBsaleVariant = new Map();
        }
      }
    }

    const enrichedLines = lines.map((line: any) => {
      if (line.isShippingService) return line;
      const map =
        (line.shopifyVariantId ? mappingByVariant.get(String(line.shopifyVariantId)) : undefined) ??
        (Number(line.bsaleVariantId) > 0
          ? mappingByBsaleVariant.get(Number(line.bsaleVariantId))
          : undefined);
      return {
        ...line,
        productName: map?.productName ?? null,
        size: map?.size ?? null,
        bsaleSku: map?.bsaleSku ?? null,
        bsaleStock: map?.snapshot?.bsaleOfficeAvailable ?? null,
        imageUrl: line.imageUrl ?? map?.imageUrl ?? null,
      };
    });

    // F5 hallazgo #3 — decisiones de pago de flete calculadas por el
    // servidor (dominio `shipping/domain/free-shipping`): el front las
    // muestra, jamás vuelve a aplicar el umbral de S/ 500 en el navegador.
    const shippingLines = lines.filter((l: any) => l.isShippingService === true);
    const shippingPayment = decideShippingPayment({
      orderGrossPen: order.grossTotalPen,
      paidShippingAmountPen: sumShippingServiceLines(shippingLines),
      hasShippingLine: shippingLines.length > 0,
    });

    return {
      ...order,
      lines: enrichedLines,
      ...shippingPayment,
      shippingFlowState: flowRow.shipping_flow_state ?? null,
      shippingCarrier: flowRow.shipping_carrier ?? null,
      shippingGuideNumber: flowRow.shipping_guide_number ?? null,
      shippingDispatchSerial: flowRow.shipping_dispatch_serial ?? null,
      shippingSecurityCode: flowRow.shipping_security_code ?? null,
      shippingShalomClave: flowRow.shipping_shalom_clave ?? null,
      shalomClave: flowRow.shipping_shalom_clave ?? null,
      shippingDispatchRetry: flowRow.shipping_dispatch_retry === true,
      quoteBulto: flowRow.quote_bulto ?? null,
      quoteZona: flowRow.quote_zona ?? null,
      quoteTariffPen: flowRow.quote_tariff_pen ?? null,
      responsibleName: flowRow.responsibleName ?? null,
      responsibleAt: flowRow.responsibleAt ?? null,
      fraudHold: flowRow.fraud_hold === true,
      fraudHoldReason: flowRow.fraud_hold_reason ?? null,
      customerAddress: flowRow.customer_address ?? null,
      customerPhone: flowRow.customer_phone ?? null,
      customerDistrict: flowRow.customer_district ?? null,
      customerProvince: flowRow.customer_province ?? null,
      salesChannel: flowRow.sales_channel ?? null,
      sellerName: flowRow.seller_name ?? null,
      customerCarrierHint: flowRow.customer_carrier_hint ?? null,
      deliveryMode: flowRow.delivery_mode ?? null,
      deliveryCourier: flowRow.delivery_courier ?? null,
      deliveryBranchId: flowRow.delivery_branch_id ?? null,
      deliveryBranchName: flowRow.delivery_branch_name ?? null,
      deliveryBranchAddress: flowRow.delivery_branch_address ?? null,
      deliveryBranchDepartment: flowRow.delivery_branch_department ?? null,
      deliveryChoiceSource: flowRow.delivery_choice_source ?? null,
      deliveryChoiceConflict: flowRow.delivery_choice_conflict === true,
      deliveryBranchFound: flowRow.delivery_branch_found ?? null,
      deliveryAddress2Raw: flowRow.delivery_address2_raw ?? null,
      deliveryLatitude: flowRow.delivery_latitude ?? null,
      deliveryLongitude: flowRow.delivery_longitude ?? null,
      customerInstagram: flowRow.customer_instagram ?? null,
    };
  }
}
