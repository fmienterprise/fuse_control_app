import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { OrderState } from '@fuse/shared-types';
import { SALES_DATA_PORT, SalesDataPort } from '../../ports/sales-data.port';
import { parseLimaDayBoundary } from '../../../domain/lima-day-boundary';
import {
  paginateOrderList,
  sortOrdersForDisplay,
} from '../../../domain/order-display-ordering';
import { sumShippingServiceLines } from '../../../domain/shipping-service-totals';
// F5 hallazgo #3 — el pago del flete (umbral de envío gratis incluido) lo
// resuelve el dominio de envíos; el listado solo lo expone en el DTO.
import { decideShippingPayment } from '../../../../shipping/domain/free-shipping';
import { splitSocialHandle } from '../../dual-write-orders.service';

/**
 * Fase 3 (S2) — inverso de `mapCourierCodes` (dual-write-orders.service.ts):
 * el modelo tipado consolida `shipping_security_code` + `shipping_shalom_clave`
 * en `courierVerificationCode`/`pickupPin`. Único caso ambiguo documentado:
 * cvc null + pin de 4 dígitos + carrier ≠ shalom (clave Shalom con el courier
 * cambiado) se resuelve como el PIN de Olva; el orden de las ramas del mapa
 * legado hace el resto de los casos reales determinista.
 */
export function inverseCourierCodes(shipment: any): {
  security: string | null;
  clave: string | null;
} {
  const cvc = shipment?.courierVerificationCode ?? null;
  const pin = shipment?.pickupPin ?? null;
  const carrier = shipment?.carrier ?? null;
  if (cvc !== null) return { security: cvc, clave: pin };
  if (pin === null) return { security: null, clave: null };
  if (carrier === 'shalom') return { security: null, clave: pin };
  if (/^[0-9]{4}$/.test(String(pin))) return { security: pin, clave: null };
  return { security: null, clave: pin };
}

/**
 * Fase 3 — proyecta una fila tipada `orders` (+ `order_shipments`) a la forma
 * legada del enriquecimiento de flujo (MISMAS claves que el SQL plano que
 * reemplaza), para que el DTO no cambie ni un byte.
 *
 * Fase 4 (contract §4.2): TODO el par sale del modelo tipado — par social
 * §2.1 (`customerSocialHandle` descompuesto con la convención de `@`) y
 * `branch.found` §4.1 (NULL legado → false tipado, matiz aceptado). La
 * lectura mínima sobre las columnas dropeadas se retiró (42703 post-DROP).
 */
export function flowRowFromTypedOrder(row: any): Record<string, any> {
  const shipment = row?.shipment ?? null;
  const destination = shipment?.destination ?? null;
  const quote = shipment?.quote ?? null;
  const meta = row?.fraudHoldMeta ?? null;
  const branch = destination?.branch ?? null;
  const codes = inverseCourierCodes(shipment);
  const social = splitSocialHandle(row?.customerSocialHandle ?? null);
  return {
    shipping_flow_state: shipment?.flowState ?? null,
    shipping_carrier: shipment?.carrier ?? null,
    shipping_guide_number: shipment?.guideNumber ?? null,
    shipping_dispatch_serial: shipment?.dispatchSerial ?? null,
    shipping_security_code: codes.security,
    shipping_shalom_clave: codes.clave,
    shipping_dispatch_retry: shipment?.dispatchRetry ?? null,
    quote_bulto: quote?.bulto ?? null,
    quote_zona: quote?.zona ?? null,
    quote_tariff_pen: quote?.tariffPen ?? null,
    responsibleName: shipment?.preparedBy ?? null,
    responsibleAt: shipment?.preparedAt ?? null,
    fraud_hold: row?.isFraudHeld === true,
    fraud_hold_reason: meta?.reason ?? null,
    customer_address: destination?.address ?? null,
    customer_carrier_hint: quote?.carrierHint ?? null,
    customer_phone: row?.customerPhone ?? null,
    customer_district: destination?.district ?? null,
    customer_province: destination?.province ?? null,
    sales_channel: row?.salesChannel ?? null,
    delivery_mode: shipment?.deliveryMode ?? null,
    delivery_courier: quote?.courier ?? null,
    delivery_branch_id: branch?.id ?? null,
    delivery_branch_name: branch?.name ?? null,
    delivery_branch_address: branch?.address ?? null,
    delivery_branch_department: branch?.department ?? null,
    delivery_choice_source: quote?.choiceSource ?? null,
    delivery_choice_conflict: quote?.choiceConflict === true,
    delivery_branch_found: branch?.found ?? null,
    delivery_address2_raw: destination?.address2Raw ?? null,
    delivery_latitude: destination?.coords?.lat ?? null,
    delivery_longitude: destination?.coords?.lng ?? null,
    customer_instagram: social.customerInstagram,
    seller_name: social.sellerName,
  };
}

/** Query params crudos de `GET /sales/orders` (mismos nombres que la ruta). */
export interface SalesOrdersQuery {
  state?: string;
  search?: string;
  source?: string;
  channel?: string;
  documentTypeId?: string;
  page?: string;
  limit?: string;
  dateFrom?: string;
  dateTo?: string;
}

/**
 * T41 (R2.23) — ventana acotada de lectura de `GET /sales/orders`.
 *
 * El orden de exhibición NO es expresable en SQL (correlativo Shopify
 * `#1747` descendente + cadena de fallback de fecha de emisión), así que
 * una paginación SQL con skip/take cambiaría lo que el usuario ve. Se lee
 * una VENTANA de los 500 pedidos MÁS RECIENTES (el `orderBy createdAt
 * desc` de siempre) y la ordenación/paginación en memoria siguen idénticas
 * sobre esa ventana. TRADEOFF: con más de 500 pedidos los más antiguos
 * quedan fuera de la ventana (producción: ~441 → sin cambio visible hoy).
 */
const ORDERS_FETCH_WINDOW = 500;

/**
 * `GET /sales/orders` — listado operativo con métricas por estado.
 *
 * Filtros multi-canal (CSV `source`/`channel`/`documentTypeId`), búsqueda
 * extendida (columnas SQL planas de guía/teléfono/dirección + campos del
 * modelo), rango de fechas inclusivo en América/Lima (S8) y enriquecimiento
 * en lote: columnas de flujo add-only + homologación de variantes (nombre,
 * talla, SKU y stock real de BSale Of. 3).
 */
@Injectable()
export class GetSalesOrdersUseCase {
  constructor(@Inject(SALES_DATA_PORT) private readonly data: SalesDataPort) {}

  async execute(query: SalesOrdersQuery = {}) {
    const { state, search, source, channel, documentTypeId, page, limit, dateFrom, dateTo } =
      query;

    const parseCsvFilter = (val?: string): string[] => {
      if (!val || val === 'ALL') return [];
      return val
        .split(',')
        .map((s) => s.trim())
        .filter((s) => Boolean(s) && s !== 'ALL');
    };

    const where: any = {};
    if (state && state !== 'ALL') {
      where.state = state;
    }
    const sources = parseCsvFilter(source);
    if (sources.length === 1) {
      where.source = sources[0];
    } else if (sources.length > 1) {
      where.source = { in: sources };
    }
    const channels = parseCsvFilter(channel);
    if (channels.length === 1) {
      where.channel = channels[0];
    } else if (channels.length > 1) {
      where.channel = { in: channels };
    }
    if (documentTypeId && documentTypeId !== 'ALL') {
      const parsedDocTypes = documentTypeId
        .split(',')
        .map((d) => Number(d.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
      if (parsedDocTypes.length === 1) {
        where.documentTypeId = parsedDocTypes[0];
      } else if (parsedDocTypes.length > 1) {
        where.documentTypeId = { in: parsedDocTypes };
      }
    }
    if (search) {
      // Fase 3 (T5/S2): las columnas add-only (guía, serial de despacho,
      // teléfono y dirección) ya viven en el modelo tipado `orders` +
      // `order_shipments` (JSONB `destination` con path); se buscan con Prisma
      // y se cruzan de vuelta al legado por `salesId` → id de `orders_journal`,
      // la llave del listado. Sin columnas invisibles en el SQL.
      const cleanSearch = search.trim();
      const rawMatches = cleanSearch
        ? await this.findLegacyIdsByTypedSearch(cleanSearch)
        : [];
      const numericSearch = /^\d{1,9}$/.test(cleanSearch) ? Number(cleanSearch) : null;
      where.OR = [
        ...(rawMatches.length > 0 ? [{ id: { in: rawMatches } }] : []),
        ...(numericSearch !== null ? [{ bsaleDocumentId: numericSearch }] : []),
        { shopifyOrderId: { contains: search } },
        { orderNumber: { contains: search, mode: 'insensitive' } },
        { salesId: { contains: search, mode: 'insensitive' } },
        { bsaleSerialNumber: { contains: search, mode: 'insensitive' } },
        { customerDniRuc: { contains: search } },
        { customerName: { contains: search, mode: 'insensitive' } },
      ];
    }

    // S8 — Date range (desde/hasta) over the displayed purchase date:
    // Shopify uses shopifyCreatedAt (with paidAt as the legacy fallback);
    // BSale uses paidAt, which is the purchase date exposed to the table.
    // Days are inclusive in America/Lima and validated before any DB read.
    const hasDateFrom = Boolean(dateFrom && dateFrom.trim());
    const hasDateTo = Boolean(dateTo && dateTo.trim());
    if (hasDateFrom || hasDateTo) {
      const from = hasDateFrom ? parseLimaDayBoundary(dateFrom, false) : null;
      const to = hasDateTo ? parseLimaDayBoundary(dateTo, true) : null;
      if ((hasDateFrom && !from) || (hasDateTo && !to)) {
        throw new BadRequestException(
          'INVALID_DATE_RANGE: dateFrom/dateTo deben ser fechas ISO válidas (YYYY-MM-DD).',
        );
      }
      if (from && to && from.getTime() > to.getTime()) {
        throw new BadRequestException(
          'INVALID_DATE_RANGE: dateFrom no puede ser posterior a dateTo.',
        );
      }
      const range: { gte?: Date; lte?: Date } = {};
      if (from) range.gte = from;
      if (to) range.lte = to;
      where.AND = [
        {
          OR: [
            { source: 'SHOPIFY', shopifyCreatedAt: range },
            { source: 'SHOPIFY', shopifyCreatedAt: null, paidAt: range },
            { source: 'BSALE', paidAt: range },
          ],
        },
      ];
    }

const [rawItems, total, received, completed, reconciling, reviewReq, deliveryModeRows] =
      await Promise.all([
        this.data.orderJournal.findMany({
          where,
          include: { lines: true },
          orderBy: { createdAt: 'desc' },
          // T41 (R2.23) — ventana acotada: ver ORDERS_FETCH_WINDOW arriba.
          take: ORDERS_FETCH_WINDOW,
        }),
        // T41 (R2.24) — el conteo total recibe el MISMO `where` que la consulta
        // principal: antes ignoraba los filtros activos (KPI «Todas»
        // inconsistente con la lista). Contrato intacto: mismas 5 claves.
        this.data.orderJournal.count({ where }),
        this.data.orderJournal.count({ where: { state: OrderState.RECEIVED } }),
        this.data.orderJournal.count({ where: { state: OrderState.COMPLETED } }),
        this.data.orderJournal.count({ where: { state: OrderState.RECONCILING } }),
        this.data.orderJournal.count({ where: { state: OrderState.REVIEW_REQUIRED } }),
        // T42 (corrección) — deliveryMode (order_shipments) para los KPIs de
        // modalidad: solo las filas con modo NO nulo (consulta liviana, no
        // descarga el listado otra vez).
        typeof (this.data as any).order?.findMany === 'function'
          ? (this.data as any)
              .order.findMany({
                where: { shipment: { deliveryMode: { not: null } } },
                select: { salesId: true, shipment: { select: { deliveryMode: true } } },
              })
              .catch(() => [])
          : Promise.resolve([]),
      ]);
    const shippingOverrideModes = new Set([
      'shipping_override',
      'home_delivery',
      'courier_branch',
    ]);
    const deliveryModeBySalesId = new Map<string, string>();
    for (const row of deliveryModeRows ?? []) {
      const mode = String(row?.shipment?.deliveryMode ?? '').trim().toLowerCase();
      if (row?.salesId && mode) {
        deliveryModeBySalesId.set(String(row.salesId), mode);
      }
    }
    const isPickupDoc = (doc: any): boolean => Number(doc) === 49 || Number(doc) === 51;
    const isPickupModality = (doc: any, mode: string): boolean => {
      if (mode === 'store_pickup') return true;
      if (shippingOverrideModes.has(mode)) return false;
      return isPickupDoc(doc);
    };
    const isShippingModality = (doc: any, mode: string): boolean => {
      if (isPickupModality(doc, mode)) return false;
      const docType = Number(doc);
      if (docType === 45 || docType === 50) return true;
      return shippingOverrideModes.has(mode) && isPickupDoc(docType);
    };
    let shippingCount = 0;
    let pickupCount = 0;
    for (const row of rawItems ?? []) {
      const state = String(row?.state ?? '').toUpperCase();
      const errorCode = String(row?.errorCode ?? '').trim().toUpperCase();
      if (state === 'FAILED' && errorCode === 'BSALE_VOIDED') continue; // anulada
      const mode = row?.salesId
        ? deliveryModeBySalesId.get(String(row.salesId)) ?? ''
        : '';
      if (isShippingModality(row?.documentTypeId, mode)) shippingCount += 1;
      if (isPickupModality(row?.documentTypeId, mode)) pickupCount += 1;
    }

    // Orden de exhibición (correlativo Shopify → fecha de emisión) y
    // paginación: la página se corta sobre el arreglo YA ordenado.
    const sortedItems = sortOrdersForDisplay(rawItems);
    const items = paginateOrderList(sortedItems, page, limit);

    // Fase 3 (T5/S2): el enriquecimiento de flujo sale del modelo tipado
    // `orders` + `order_shipments` (JSONB destination/quote/fraud_hold_meta)
    // en UNA sola lectura por lote, cruzada por `salesId` → id legado.
    const flowById = new Map<string, any>();
    const salesIds: string[] = items
      .map((o: any) => o.salesId)
      .filter((salesId: any) => Boolean(salesId));
    const idBySalesId = new Map<string, string>(
      items.map((o: any) => [String(o.salesId), o.id]),
    );
    const data = this.data as any;
    if (salesIds.length > 0 && typeof data.order?.findMany === 'function') {
      try {
        const typedRows = await data.order.findMany({
          where: { salesId: { in: salesIds } },
          select: {
            salesId: true,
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
        for (const row of typedRows ?? []) {
          const legacyId = idBySalesId.get(String(row?.salesId));
          if (legacyId) flowById.set(legacyId, flowRowFromTypedOrder(row));
        }
      } catch {
        // Sin modelo tipado disponible: los pedidos responden sin datos de flujo.
      }
    }
    // Fase 4 (contract §4.2): el par social §2.1 y `branch.found` §4.1 ya
    // salen de `flowRowFromTypedOrder` (modelo tipado); la lectura mínima
    // sobre las columnas dropeadas (`seller_name`/`customer_instagram`/
    // `delivery_branch_found`) se retiró — en un esquema post-DROP esa
    // SELECT fallaba con 42703.

    // Enriquecimiento en lote: nombre, talla, SKU y stock real en BSale Of. 3
    // para que el detalle (/sales/view) muestre disponibilidad sin abrir modales.
    const variantIds = Array.from(
      new Set(
        items.flatMap((o: any) =>
          (o.lines || [])
            .filter((l: any) => !l.isShippingService && l.shopifyVariantId)
            .map((l: any) => String(l.shopifyVariantId)),
        ),
      ),
    );
    const bsaleVariantIds = Array.from(
      new Set(
        items.flatMap((o: any) =>
          (o.lines || [])
            .filter((l: any) => !l.isShippingService && Number(l.bsaleVariantId) > 0)
            .map((l: any) => Number(l.bsaleVariantId)),
        ),
      ),
    );
    let mappingByVariant = new Map<string, any>();
    let mappingByBsaleVariant = new Map<number, any>();
    if (
      (variantIds.length > 0 || bsaleVariantIds.length > 0) &&
      typeof this.data.variantMapping?.findMany === 'function'
    ) {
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

    const itemsWithFlow = items.map((o: any) => {
      const f = flowById.get(o.id) || {};
      // F5 hallazgo #3 — decisiones de pago de flete calculadas por el
      // servidor (dominio `shipping/domain/free-shipping`): el front las
      // muestra, jamás vuelve a aplicar el umbral de S/ 500 en el navegador.
      const shippingLines = (o.lines || []).filter((l: any) => l.isShippingService === true);
      const shippingPayment = decideShippingPayment({
        orderGrossPen: o.grossTotalPen,
        paidShippingAmountPen: sumShippingServiceLines(shippingLines),
        hasShippingLine: shippingLines.length > 0,
      });
      const enrichedLines = (o.lines || []).map((line: any) => {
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
      return {
        ...o,
        lines: enrichedLines,
        ...shippingPayment,
        shippingFlowState: f.shipping_flow_state ?? null,
        shippingCarrier: f.shipping_carrier ?? null,
        shippingGuideNumber: f.shipping_guide_number ?? null,
        shippingDispatchSerial: f.shipping_dispatch_serial ?? null,
        shippingSecurityCode: f.shipping_security_code ?? null,
        shippingShalomClave: f.shipping_shalom_clave ?? null,
        shalomClave: f.shipping_shalom_clave ?? null,
        shippingDispatchRetry: f.shipping_dispatch_retry === true,
        quoteBulto: f.quote_bulto ?? null,
        quoteZona: f.quote_zona ?? null,
        quoteTariffPen: f.quote_tariff_pen ?? null,
        responsibleName: f.responsibleName ?? null,
        responsibleAt: f.responsibleAt ?? null,
        fraudHold: f.fraud_hold === true,
        fraudHoldReason: f.fraud_hold_reason ?? null,
        customerAddress: f.customer_address ?? null,
        customerPhone: f.customer_phone ?? null,
        customerDistrict: f.customer_district ?? null,
        customerProvince: f.customer_province ?? null,
        salesChannel: f.sales_channel ?? null,
        sellerName: f.seller_name ?? null,
        customerCarrierHint: f.customer_carrier_hint ?? null,
        deliveryMode: f.delivery_mode ?? null,
        deliveryCourier: f.delivery_courier ?? null,
        deliveryBranchId: f.delivery_branch_id ?? null,
        deliveryBranchName: f.delivery_branch_name ?? null,
        deliveryBranchAddress: f.delivery_branch_address ?? null,
        deliveryBranchDepartment: f.delivery_branch_department ?? null,
        deliveryChoiceSource: f.delivery_choice_source ?? null,
        deliveryChoiceConflict: f.delivery_choice_conflict === true,
        deliveryBranchFound: f.delivery_branch_found ?? null,
        deliveryAddress2Raw: f.delivery_address2_raw ?? null,
        deliveryLatitude: f.delivery_latitude ?? null,
        deliveryLongitude: f.delivery_longitude ?? null,
        customerInstagram: f.customer_instagram ?? null,
      };
    });

    return {
      metrics: {
        total,
        received,
        completed,
        reconciling,
        reviewReq,
        // T42 — KPIs de modalidad GLOBALES para /overview (aditivo: los 5
        // campos originales quedan byte-compatibles).
        shippingCount,
        pickupCount,
      },
      items: itemsWithFlow,
    };
  }

  /**
   * Fase 3 — búsqueda de las columnas add-only en el modelo tipado
   * (`orders.customer_phone`, `order_shipments.guide_number`/`dispatch_serial`
   * y `destination.address|district` vía JSON path) y puente de vuelta al
   * legado por `salesId` → id de `orders_journal`: devuelve los mismos ids que
   * antes traía el SQL plano con `ILIKE`, con el mismo tope de 500.
   */
  private async findLegacyIdsByTypedSearch(term: string): Promise<string[]> {
    const data = this.data as any;
    if (
      typeof data.order?.findMany !== 'function' ||
      typeof data.orderShipment?.findMany !== 'function' ||
      typeof data.orderJournal?.findMany !== 'function'
    ) {
      return [];
    }
    try {
      const insensitive = { contains: term, mode: 'insensitive' };
      const [shipmentMatches, orderMatches] = await Promise.all([
        data.orderShipment.findMany({
          where: {
            OR: [
              { guideNumber: insensitive },
              { dispatchSerial: insensitive },
              { destination: { path: ['address'], string_contains: term, mode: 'insensitive' } },
              { destination: { path: ['district'], string_contains: term, mode: 'insensitive' } },
            ],
          },
          take: 500,
          select: { order: { select: { salesId: true } } },
        }),
        data.order.findMany({
          where: { customerPhone: insensitive },
          take: 500,
          select: { salesId: true },
        }),
      ]);
      const salesIds = new Set<string>();
      for (const row of shipmentMatches ?? []) {
        const salesId = row?.order?.salesId;
        if (salesId) salesIds.add(String(salesId));
      }
      for (const row of orderMatches ?? []) {
        if (row?.salesId) salesIds.add(String(row.salesId));
      }
      if (salesIds.size === 0) return [];
      const journals = await data.orderJournal.findMany({
        where: { salesId: { in: [...salesIds] } },
        take: 500,
        select: { id: true },
      });
      return (journals ?? []).map((row: any) => row?.id).filter((id: any) => Boolean(id));
    } catch {
      return [];
    }
  }
}
