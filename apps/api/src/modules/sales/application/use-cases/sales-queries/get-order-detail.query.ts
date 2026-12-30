import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { SALES_DATA_PORT, SalesDataPort } from '../../ports/sales-data.port';
import { sumShippingServiceLines } from '../../../domain/shipping-service-totals';
// F5 hallazgo #3 — el pago del flete (umbral de envío gratis incluido) lo
// resuelve el dominio de envíos; el detalle solo lo expone en el DTO.
import { decideShippingPayment } from '../../../../shipping/domain/free-shipping';
// Auditoría L17 hallazgo HIGH #1 — alcance Olva server-owned en el DTO.
import {
  olvaScopeFor,
  resolvePreselectedCarrier,
  resolvePreselectedZona,
} from '../../../../shipping/domain/olva-destination-scope';
// Auditoría L17 hallazgo #2 — próxima acción server-owned en el DTO.
import { deriveNextAction } from '../../../../shipping/domain/next-action';
import { SalesOrderLookupService } from './sales-order-lookup.service';
import { flowRowFromTypedOrder } from './get-orders.query';

/** Auditoría L17 hallazgo #5 — códigos de revisión de cliente (page.tsx:3917-3923). */
const CUSTOMER_REVIEW_CODES = new Set([
  'CLIENT_DNI_INVALID',
  'CLIENT_DNI_UNVERIFIED',
  'CLIENT_NAME_MISSING',
  'CLIENT_CREATION_FAILED',
  'AMBIGUOUS_CLIENT',
]);

/** Catálogo de clasificación de revisión del DTO (`null` = fuera de revisión). */
export type OrderReviewKind = 'customer_data' | 'stock' | 'manual';

/**
 * page.tsx:3917-3931 — qué tarjeta de remedación vería el operador:
 *   · fuera de REVIEW_REQUIRED → null (no hay revisión);
 *   · `showCustomerCompletionCard` (verbatim: sin comprobante + código de
 *     cliente de los 5, o sin código de stock, o sin DNI/nombre) → customer_data;
 *   · `INSUFFICIENT_BSALE_STOCK` → stock;
 *   · el resto → manual.
 */
function deriveReviewKind(order: {
  state?: string | null;
  errorCode?: string | null;
  bsaleDocumentId?: number | null;
  customerDniRuc?: string | null;
  customerName?: string | null;
}): OrderReviewKind | null {
  if (String(order.state ?? '').trim() !== 'REVIEW_REQUIRED') return null;
  const errorCode = String(order.errorCode ?? '');
  const isCustomerReviewError = CUSTOMER_REVIEW_CODES.has(errorCode);
  const showCustomerCompletionCard =
    !order.bsaleDocumentId &&
    (isCustomerReviewError ||
      errorCode !== 'INSUFFICIENT_BSALE_STOCK' ||
      !String(order.customerDniRuc ?? '').trim() ||
      !String(order.customerName ?? '').trim());
  if (showCustomerCompletionCard) return 'customer_data';
  if (errorCode === 'INSUFFICIENT_BSALE_STOCK') return 'stock';
  return 'manual';
}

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
    //
    // C2 (T58): la consulta tipada y la de mappings son independientes
    // (ambas parten de `order` y ninguna lee el resultado de la otra) → se
    // disparan JUNTAS y se esperan con `Promise.all` en vez de dos awaits
    // encadenados en la ruta caliente del detalle. Cada bloque conserva su
    // propio try/catch con la MISMA semántica de error: fallo tipado →
    // `flowRow {}`, fallo de mappings → maps vacíos; un fallo nunca
    // cancela a la otra consulta.
    const data = this.data as any;
    const flowRowPromise = (async (): Promise<Record<string, any>> => {
      if (!order.salesId || typeof data.order?.findUnique !== 'function') return {};
      try {
        const typed = await data.order.findUnique({
          where: { salesId: order.salesId },
          select: {
            isFraudHeld: true,
            fraudHoldMeta: true,
            customerPhone: true,
            salesChannel: true,
            customerSocialHandle: true,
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
        return typed ? flowRowFromTypedOrder(typed) : {};
      } catch {
        return {};
      }
    })();
    // Fase 4 (contract §4.2): el par social §2.1 y `branch.found` §4.1 salen
    // de `flowRowFromTypedOrder` (modelo tipado); la lectura mínima sobre
    // las columnas dropeadas se retiró (42703 en un esquema post-DROP).
    const lines = Array.isArray(order.lines) ? order.lines : [];

    // Auditoría L17 hallazgo #5 — revisión y faltante server-owned
    // (page.tsx:3911-3931): la emisión pendiente es sin comprobante BSale y
    // distinta de COMPLETED; `shortage` compara el stock REAL de BSale
    // enriquecido contra la cantidad pedido, por línea.
    const pendingEmission =
      !order.bsaleDocumentId && String(order.state ?? '') !== 'COMPLETED';
    const reviewKind = deriveReviewKind(order);

    const mappingsPromise = (async () => {
      const empty = {
        mappingByVariant: new Map<string, any>(),
        mappingByBsaleVariant: new Map<number, any>(),
      };
      if (lines.length <= 0 || typeof this.data.variantMapping?.findMany !== 'function') {
        return empty;
      }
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
      if (variantIds.length === 0 && bsaleVariantIds.length === 0) return empty;
      try {
        const orClauses: any[] = [];
        if (variantIds.length > 0) orClauses.push({ shopifyVariantId: { in: variantIds } });
        if (bsaleVariantIds.length > 0) orClauses.push({ bsaleVariantId: { in: bsaleVariantIds } });
        const mappings = await this.data.variantMapping.findMany({
          where: orClauses.length === 1 ? orClauses[0] : { OR: orClauses },
          include: { snapshot: true },
        });
        return {
          mappingByVariant: new Map(mappings.map((m: any) => [String(m.shopifyVariantId), m])),
          mappingByBsaleVariant: new Map(
            mappings
              .filter((m: any) => Number(m.bsaleVariantId) > 0)
              .map((m: any) => [Number(m.bsaleVariantId), m]),
          ),
        };
      } catch {
        return empty;
      }
    })();

    const [flowRow, { mappingByVariant, mappingByBsaleVariant }] = await Promise.all([
      flowRowPromise,
      mappingsPromise,
    ]);

    const enrichedLines = lines.map((line: any) => {
      if (line.isShippingService) return { ...line, shortage: false };
      const map =
        (line.shopifyVariantId ? mappingByVariant.get(String(line.shopifyVariantId)) : undefined) ??
        (Number(line.bsaleVariantId) > 0
          ? mappingByBsaleVariant.get(Number(line.bsaleVariantId))
          : undefined);
      const bsaleStock = map?.snapshot?.bsaleOfficeAvailable ?? null;
      return {
        ...line,
        productName: map?.productName ?? null,
        size: map?.size ?? null,
        bsaleSku: map?.bsaleSku ?? null,
        bsaleStock,
        imageUrl: line.imageUrl ?? map?.imageUrl ?? null,
        shortage: pendingEmission && typeof bsaleStock === 'number' && bsaleStock < line.quantity,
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

    // Auditoría L17 hallazgo HIGH #1 — alcance Olva Lima/Callao server-owned:
    // la MISMA regla del front (`shouldRestrictOlvaToLimaCallao`) evaluada con
    // los hechos PERSISTIDOS de la orden: courier (persistido → hint → método
    // 453/454), bulto de la ficha (o el por defecto `caja_xs` de la
    // calculadora) y zona (`quote_zona` o preseleccionada desde el destino).
    // La vista V2 solo MUESTRA este alcance; jamás decide cobertura.
    const envioCarrier = resolvePreselectedCarrier({
      shippingCarrier: flowRow.shipping_carrier,
      customerCarrierHint: flowRow.customer_carrier_hint,
      shippingServiceVariantId: order.shippingServiceVariantId,
    });
    const savedBulto = String(flowRow.quote_bulto ?? '').trim();
    const effectiveBulto = ['sobre', 'caja_xs', 'caja_s', 'caja_m'].includes(savedBulto)
      ? savedBulto
      : 'caja_xs';
    const savedZona = String(flowRow.quote_zona ?? '').trim();
    const fichaZona =
      savedZona === 'lima' || savedZona === 'provincia'
        ? savedZona
        : resolvePreselectedZona(
            {
              shippingServiceVariantId: order.shippingServiceVariantId,
              customerProvince: flowRow.customer_province,
              customerDistrict: flowRow.customer_district,
              deliveryBranchDepartment: flowRow.delivery_branch_department,
            },
            flowRow.customer_province,
          );
    const olvaScope = olvaScopeFor({
      envioCarrier,
      effectiveBulto,
      shippingServiceVariantId: order.shippingServiceVariantId,
      fichaZona,
    });

    // Auditoría L17 hallazgo #2 — el árbol CTA/hero es del dominio
    // (`shipping/domain/next-action`): el DTO publica la próxima acción y las
    // banderas de superficie; la vista solo las presenta. La sesión Shalom
    // viaja `null` (aún no probada): el detalle no ejecuta el probe de red de
    // `GET /shipping/couriers/session` — es el mismo estado inicial del front.
    const actionDecision = deriveNextAction({
      state: order.state,
      errorCode: order.errorCode,
      source: order.source,
      channel: order.channel,
      documentTypeId: order.documentTypeId,
      deliveryMode: flowRow.delivery_mode,
      deliveryCourier: flowRow.delivery_courier,
      deliveryBranchId: flowRow.delivery_branch_id,
      shopifyOrderId: order.shopifyOrderId,
      bsaleDocumentId: order.bsaleDocumentId,
      shippingFlowState: flowRow.shipping_flow_state,
      shippingGuideNumber: flowRow.shipping_guide_number,
      shippingCarrier: flowRow.shipping_carrier,
      customerCarrierHint: flowRow.customer_carrier_hint,
      shippingServiceVariantId: order.shippingServiceVariantId,
      fraudHold: flowRow.fraud_hold === true,
      shalomSessionValid: null,
    });

    return {
      ...order,
      lines: enrichedLines,
      ...shippingPayment,
      olvaScope,
      reviewKind,
      nextAction: actionDecision.nextAction,
      canRegisterGuide: actionDecision.canRegisterGuide,
      canSwapOrReissue: actionDecision.canSwapOrReissue,
      showEnvioControls: actionDecision.showEnvioControls,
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
