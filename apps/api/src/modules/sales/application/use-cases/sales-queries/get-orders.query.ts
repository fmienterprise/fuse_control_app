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
      // Columns outside the Prisma model (dispatch guide, phone, address) are
      // resolved with one parameterized query and merged by id.
      const cleanSearch = search.trim();
      const term = `%${cleanSearch.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const rawMatches = cleanSearch
        ? await this.data.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM orders_journal
             WHERE shipping_guide_number ILIKE ${term}
                OR shipping_dispatch_serial ILIKE ${term}
                OR customer_phone ILIKE ${term}
                OR customer_address ILIKE ${term}
                OR customer_district ILIKE ${term}
             LIMIT 500
          `
        : [];
      const numericSearch = /^\d{1,9}$/.test(cleanSearch) ? Number(cleanSearch) : null;
      where.OR = [
        ...(rawMatches.length > 0 ? [{ id: { in: rawMatches.map((row) => row.id) } }] : []),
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

    const [rawItems, total, received, completed, reconciling, reviewReq] = await Promise.all([
      this.data.orderJournal.findMany({
        where,
        include: { lines: true },
        orderBy: { createdAt: 'desc' },
      }),
      this.data.orderJournal.count(),
      this.data.orderJournal.count({ where: { state: OrderState.RECEIVED } }),
      this.data.orderJournal.count({ where: { state: OrderState.COMPLETED } }),
      this.data.orderJournal.count({ where: { state: OrderState.RECONCILING } }),
      this.data.orderJournal.count({ where: { state: OrderState.REVIEW_REQUIRED } }),
    ]);

    // Orden de exhibición (correlativo Shopify → fecha de emisión) y
    // paginación: la página se corta sobre el arreglo YA ordenado.
    const sortedItems = sortOrdersForDisplay(rawItems);
    const items = paginateOrderList(sortedItems, page, limit);

    // Columnas AÑADIDAS con SQL plano (T15): el cliente Prisma no las conoce,
    // se leen aparte y se fusionan para que el panel operativo muestre el
    // estado del FLUJO (shipping_flow_state), la guía real, el PIN real
    // (shipping_security_code) y la cotización.
    let flowRows: any[] = [];
    try {
      flowRows = await this.data.$queryRaw`
        SELECT id, shipping_flow_state, shipping_carrier, shipping_guide_number, shipping_dispatch_serial,
               shipping_security_code, shipping_shalom_clave, shipping_dispatch_retry,
               quote_bulto, quote_zona, quote_tariff_pen,
               "responsibleName", "responsibleAt",
               fraud_hold, fraud_hold_reason,
               customer_address, customer_carrier_hint,
               customer_phone, customer_address as customer_address_full, customer_district, customer_province,
               sales_channel, seller_name,
               delivery_mode, delivery_courier, delivery_branch_id, delivery_branch_name,
               delivery_branch_address, delivery_branch_department, delivery_choice_source,
               delivery_choice_conflict, delivery_branch_found, delivery_address2_raw, delivery_latitude, delivery_longitude, customer_instagram
          FROM orders_journal
      `;
    } catch {
      // Base vieja: las columnas de retención (fraud_hold*) aún no existen.
      // Se reintenta SIN ellas para conservar el estado de flujo ya disponible
      // (una sola lectura de orders_journal en el camino normal).
      try {
        flowRows = await this.data.$queryRaw`
          SELECT id, shipping_flow_state, shipping_carrier, shipping_guide_number, shipping_dispatch_serial,
                 shipping_security_code, shipping_shalom_clave, shipping_dispatch_retry,
                 quote_bulto, quote_zona, quote_tariff_pen,
                 "responsibleName", "responsibleAt",
                 customer_address, customer_carrier_hint,
                 customer_phone, customer_address as customer_address_full, customer_district, customer_province,
                 sales_channel, seller_name
            FROM orders_journal
        `;
      } catch {
        // Sin las columnas (base vieja): los pedidos responden sin datos de flujo
        flowRows = [];
      }
    }
    const flowById = new Map<string, any>(flowRows.map((r) => [r.id, r]));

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
      },
      items: itemsWithFlow,
    };
  }
}
