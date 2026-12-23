import {
  BadRequestException,
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  Req,
  UseGuards,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  ConflictException,
  Optional,
} from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { CurrentUser } from '../../auth/infrastructure/decorators/current-user.decorator';
import {
  AuthUser,
  CustomerDocumentType,
  inferCustomerDocumentType,
  normalizeCustomerDocumentType,
  validateCustomerDocument,
} from '@fuse/shared-types';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { ERP_PORT } from '../../../shared/ports/erp.port';
import { BsaleErpAdapter } from '../../../shared/adapters/bsale/bsale-erp.adapter';
import { DefaultBsaleHttpClient } from '../../../shared/adapters/bsale/bsale-http.client';
import { ReconcileAmbiguousOrderUseCase } from '../application/use-cases/reconcile-ambiguous-order.use-case';
import { EmitPendingOrdersUseCase } from '../application/use-cases/emit-pending-orders.use-case';
import { SalesPollingScheduler } from './sales-polling.scheduler';
import {
  SalesBsalePollingScheduler,
  computeNextCronRun,
  resolveBsaleCronExpressionFromEnv,
} from './bsale-polling.scheduler';
import { OrderState } from '@fuse/shared-types';
import { isPickupDocumentType } from '../../../shared/utils/bsale-document-type';

/**
 * S8 — Interpret an ISO date (YYYY-MM-DD) as a calendar day in
 * America/Lima (fixed UTC-5, no daylight saving time). `endOfDay` returns
 * the day's last millisecond; otherwise it returns the first one. Invalid
 * calendar dates return null.
 */
function parseLimaDayBoundary(raw: string | undefined, endOfDay: boolean): Date | null {
  const value = String(raw ?? '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMidnight = new Date(Date.UTC(year, month - 1, day));
  if (
    utcMidnight.getUTCFullYear() !== year ||
    utcMidnight.getUTCMonth() !== month - 1 ||
    utcMidnight.getUTCDate() !== day
  ) {
    return null;
  }
  const limaMidnightMs =
    Date.UTC(year, month - 1, day + (endOfDay ? 1 : 0)) + 5 * 60 * 60 * 1000;
  return new Date(endOfDay ? limaMidnightMs - 1 : limaMidnightMs);
}

@Controller('sales')
@UseGuards(JwtAuthGuard)
export class SalesController {
  private readonly bsaleErp: BsaleErpAdapter;

  constructor(
    private readonly prisma: PrismaService,
    private readonly reconcileUseCase: ReconcileAmbiguousOrderUseCase,
    private readonly poller: SalesPollingScheduler,
    private readonly emitUseCase: EmitPendingOrdersUseCase,
    @Optional()
    @Inject(ERP_PORT)
    erpPort?: BsaleErpAdapter,
    @Optional()
    private readonly bsalePolling?: SalesBsalePollingScheduler,
  ) {
    this.bsaleErp = erpPort ?? new BsaleErpAdapter(new DefaultBsaleHttpClient());
  }

  @Post('poll-now')
  @HttpCode(HttpStatus.OK)
  async pollNow() {
    return this.poller.pollRecentOrders();
  }

  @Get('cron-status')
  getCronStatus() {
    const now = new Date();
    if (this.bsalePolling && typeof this.bsalePolling.getCronStatus === 'function') {
      const status = this.bsalePolling.getCronStatus(now);
      return {
        bsaleSync: {
          cronExpression: status.cronExpression,
          intervalMs: status.intervalMs,
          lastRunAt: status.lastRunAt,
          nextRunAt: status.nextRunAt,
        },
        serverTime: status.serverTime,
      };
    }
    const cronExpression = resolveBsaleCronExpressionFromEnv();
    const { intervalMs, nextRunAt } = computeNextCronRun(cronExpression, now);
    return {
      bsaleSync: {
        cronExpression,
        intervalMs,
        lastRunAt: null,
        nextRunAt,
      },
      serverTime: now.toISOString(),
    };
  }

  @Get('orders')
  async getOrders(
    @Query('state') state?: string,
    @Query('search') search?: string,
    @Query('source') source?: string,
    @Query('channel') channel?: string,
    @Query('documentTypeId') documentTypeId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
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
        ? await this.prisma.$queryRaw<Array<{ id: string }>>`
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
      this.prisma.orderJournal.findMany({
        where,
        include: { lines: true },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.orderJournal.count(),
      this.prisma.orderJournal.count({ where: { state: OrderState.RECEIVED } }),
      this.prisma.orderJournal.count({ where: { state: OrderState.COMPLETED } }),
      this.prisma.orderJournal.count({ where: { state: OrderState.RECONCILING } }),
      this.prisma.orderJournal.count({ where: { state: OrderState.REVIEW_REQUIRED } }),
    ]);

    const parseShopifyOrderNum = (order: any): number => {
      if ((order.source && order.source !== 'SHOPIFY') || !String(order.orderNumber ?? '').trim().startsWith('#')) {
        return 0;
      }
      const n = Number(String(order.orderNumber ?? '').replace(/\D/g, ''));
      return Number.isFinite(n) && n > 0 ? n : 0;
    };
    const resolveOrderTimestamp = (order: any): number => {
      const rawDate = order.emissionDate || order.shopifyCreatedAt || order.paidAt || order.createdAt || 0;
      const ms = new Date(rawDate).getTime();
      return Number.isFinite(ms) ? ms : 0;
    };
    const sortedItems = [...rawItems].sort((a: any, b: any) => {
      const bothShopify = (a.source ?? 'SHOPIFY') === 'SHOPIFY' && (b.source ?? 'SHOPIFY') === 'SHOPIFY';
      if (bothShopify) {
        const na = parseShopifyOrderNum(a);
        const nb = parseShopifyOrderNum(b);
        if (na > 0 && nb > 0 && na !== nb) return nb - na;
      }
      const ta = resolveOrderTimestamp(a);
      const tb = resolveOrderTimestamp(b);
      if (ta !== tb) return tb - ta;
      return parseShopifyOrderNum(b) - parseShopifyOrderNum(a);
    });

    const parsedLimit = limit ? Number(limit) : NaN;
    const parsedPage = page ? Number(page) : 1;
    const items =
      Number.isFinite(parsedLimit) && parsedLimit > 0
        ? sortedItems.slice(
            (Math.max(1, Number.isFinite(parsedPage) ? parsedPage : 1) - 1) * parsedLimit,
            Math.max(1, Number.isFinite(parsedPage) ? parsedPage : 1) * parsedLimit,
          )
        : sortedItems;

    // Columnas AÑADIDAS con SQL plano (T15): el cliente Prisma no las conoce,
    // se leen aparte y se fusionan para que el panel operativo muestre el
    // estado del FLUJO (shipping_flow_state), la guía real, el PIN real
    // (shipping_security_code) y la cotización.
    let flowRows: any[] = [];
    try {
      flowRows = await this.prisma.$queryRaw`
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
        flowRows = await this.prisma.$queryRaw`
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
      typeof this.prisma.variantMapping?.findMany === 'function'
    ) {
      try {
        const orClauses: any[] = [];
        if (variantIds.length > 0) orClauses.push({ shopifyVariantId: { in: variantIds } });
        if (bsaleVariantIds.length > 0) orClauses.push({ bsaleVariantId: { in: bsaleVariantIds } });
        const mappings = await this.prisma.variantMapping.findMany({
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

  @Get('review-queue')
  async getReviewQueue() {
    const orders = await this.prisma.orderJournal.findMany({
      where: { state: OrderState.REVIEW_REQUIRED },
      include: { lines: true },
      orderBy: { createdAt: 'asc' },
    });

    const variantIds = Array.from(
      new Set(
        orders.flatMap((o) =>
          o.lines.filter((l) => !l.isShippingService).map((l) => l.shopifyVariantId),
        ),
      ),
    );
    const mappings =
      variantIds.length > 0
        ? await this.prisma.variantMapping.findMany({
            where: { shopifyVariantId: { in: variantIds } },
            include: { snapshot: true },
          })
        : [];
    const byVariant = new Map(mappings.map((m) => [m.shopifyVariantId, m]));

    return orders.map((order) => ({
      ...order,
      lines: order.lines.map((line) => {
        const map = byVariant.get(line.shopifyVariantId);
        return {
          ...line,
          productName: map?.productName ?? null,
          size: map?.size ?? null,
          bsaleSku: map?.bsaleSku ?? null,
          mappedBsaleVariantId: map?.bsaleVariantId ?? (line.bsaleVariantId || null),
          bsaleStock: map?.snapshot?.bsaleOfficeAvailable ?? null,
          shopifyStock: map?.snapshot?.shopifyPublishedQty ?? null,
        };
      }),
    }));
  }

  @Post('orders/:shopifyOrderId/reconcile')
  @HttpCode(HttpStatus.OK)
  async reconcileOrder(@Param('shopifyOrderId') shopifyOrderId: string) {
    return this.reconcileUseCase.execute(shopifyOrderId);
  }

  /**
   * HU-004 — Disparo manual de la emisión automática de documentos BSale.
   * Mismo caso de uso que el cron cada 5 minutos (mutex compartido: si ya hay
   * una corrida en vuelo responde EMISSION_RUN_ALREADY_IN_PROGRESS).
   * `manual: true` habilita la recuperación acotada de REVIEW_REQUIRED aunque
   * EMISSION_AUTO_RETRY esté pausado (el cron queda bloqueado como hasta ahora).
   */
  @Post('emit-pending')
  @HttpCode(HttpStatus.OK)
  async emitPending(@CurrentUser() user: AuthUser, @Req() req: Request) {
    return this.emitUseCase.execute({
      userId: user?.id,
      actorRole: user?.role || 'Op',
      ipAddress: req.ip,
      manual: true,
    });
  }

  @Get('orders/:bsaleDocumentId/document')
  async getBsaleDocument(@Param('bsaleDocumentId') bsaleDocumentId: string) {
    try {
      const { document: data, rawAttributes: attributes } =
        await this.bsaleErp.readDocumentWithAttributes(bsaleDocumentId);
      return {
        id: data.id,
        number: data.number,
        // El correlativo REAL de BSale. Si BSale no lo trae, se devuelve null:
        // el ID interno (`Doc #<id>`) NO es un correlativo y la UI muestra
        // «Comprobante sin correlativo» en su lugar (S6).
        serialNumber: data.serialNumber || null,
        totalAmount: data.totalAmount,
        urlPdf: data.urlPdf || data.urlPdfOriginal,
        urlPublicView: data.urlPublicView || data.urlPublicViewOriginal,
        emissionDate: data.emissionDate,
        state: data.state,
        attributes,
        // Crudo de BSale (HU-004): forma real del documento para validar el
        // PUT del espejo de observaciones (RES-CLI-002).
        raw: data,
      };
    } catch {
      return {
        id: Number(bsaleDocumentId),
        number: null,
        serialNumber: null,
        urlPdf: null,
        urlPublicView: null,
      };
    }
  }

  /** PDF/enlace real del despacho BSale (DC01) relacionado con el pedido. */
  @Get('orders/:orderId/dispatch-document')
  async getDispatchDocument(@Param('orderId') orderId: string) {
    const rows: any[] = await this.prisma.$queryRaw`
      SELECT shipping_dispatch_serial
        FROM orders_journal
       WHERE id = ${orderId}::uuid
       LIMIT 1
    `;
    const serial = String(rows?.[0]?.shipping_dispatch_serial ?? '').trim();
    if (!serial) {
      throw new NotFoundException('DISPATCH_NOT_FOUND: el pedido no tiene un despacho BSale relacionado.');
    }
    const document = await this.bsaleErp.readDispatchDocumentBySerial(serial);
    if (!document) {
      throw new NotFoundException(
        `DISPATCH_DOCUMENT_UNAVAILABLE: BSale no devolvió un documento único para ${serial}.`,
      );
    }
    return document;
  }

  /**
   * T24 — LECTURA del cliente BSale (superficie de verificación del espejo
   * post-emisión): el `note` del cliente es donde queda la traza de una
   * observación cuando el documento ya emitido no es editable (RES-CLI-002).
   * Solo lectura: resuelve el cliente por igualdad EXACTA de código DNI/RUC
   * y devuelve el objeto verbatim de BSale (nunca inventa campos).
   */
  @Get('clients/:code')
  async getBsaleClient(@Param('code') code: string) {
    const result = await this.bsaleErp.readClientByCode(code);
    if (!result.ok) {
      const { ok: _ok, ...errorBody } = result;
      return errorBody;
    }
    // Verbatim de BSale: incluye el `note` con el espejo de observaciones.
    return result.client;
  }

  /**
   * T17 — Detalle individual de una orden por UUID o shopifyOrderId,
   * incluyendo columnas add-only como `shipping_shalom_clave`.
   */
  @Get('orders/:id')
  async getOrderById(@Param('id') id: string) {
    const order = await this.findOrderByIdOrShopifyId(id, true);
    if (!order) {
      throw new NotFoundException(`ORDER_NOT_FOUND: no existe la orden ${String(id ?? '').trim()}`);
    }

    let flowRow: Record<string, any> = {};
    if (typeof (this.prisma as any).$queryRaw === 'function') {
      try {
        const rows = await (this.prisma as any).$queryRaw`
          SELECT id, shipping_flow_state, shipping_carrier, shipping_guide_number, shipping_dispatch_serial,
                 shipping_security_code, shipping_shalom_clave, shipping_dispatch_retry,
                 quote_bulto, quote_zona, quote_tariff_pen,
                 "responsibleName", "responsibleAt",
                 fraud_hold, fraud_hold_reason,
                 customer_address, customer_carrier_hint,
                 customer_phone, customer_district, customer_province,
                 sales_channel, seller_name,
                 delivery_mode, delivery_courier, delivery_branch_id, delivery_branch_name,
                 delivery_branch_address, delivery_branch_department, delivery_choice_source,
                 delivery_choice_conflict, delivery_branch_found, delivery_address2_raw, delivery_latitude, delivery_longitude, customer_instagram
            FROM orders_journal
           WHERE id = ${order.id}::uuid
           LIMIT 1
        `;
        if (Array.isArray(rows) && rows[0]) flowRow = rows[0];
      } catch {
        try {
          const rows = await (this.prisma as any).$queryRaw`
            SELECT id, shipping_flow_state, shipping_carrier, shipping_guide_number, shipping_dispatch_serial,
                   shipping_security_code, shipping_shalom_clave,
                   quote_bulto, quote_zona, quote_tariff_pen,
                   "responsibleName", "responsibleAt",
                   customer_address, customer_carrier_hint,
                   customer_phone, customer_district, customer_province
              FROM orders_journal
             WHERE id = ${order.id}::uuid
             LIMIT 1
          `;
          if (Array.isArray(rows) && rows[0]) flowRow = rows[0];
        } catch {
          flowRow = {};
        }
      }
    }

    const lines = Array.isArray(order.lines) ? order.lines : [];
    let mappingByVariant = new Map<string, any>();
    let mappingByBsaleVariant = new Map<number, any>();
    if (lines.length > 0 && typeof this.prisma.variantMapping?.findMany === 'function') {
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
          const mappings = await this.prisma.variantMapping.findMany({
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

    return {
      ...order,
      lines: enrichedLines,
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

  /**
   * Deja anulado el comprobante BSale previo antes de un cambio que lo exige
   * (re-emisión, cambio de modalidad o de DNI/RUC). La comprobación es
   * automática, sin confirmación del operador:
   *
   * 1. Consulta el estado real del documento en BSale (`state === 1` o una
   *    devolución existente). Si ya está anulado, no se toca nada más.
   * 2. Si sigue vigente, FUSE Control crea la devolución por el total
   *    (`voidDocument`, idempotente, devuelve stock → nota de crédito).
   *
   * Falla cerrado: si BSale no confirma el estado o no acepta la anulación, no
   * se modifica la orden. Bloquea comprobantes de pedidos ya despachados o
   * entregados en tienda.
   */
  private async resolveBsaleVoidForChange(
    order: any,
    reason: string,
  ): Promise<{ previousDocId: number | null; info: Record<string, unknown> | null }> {
    const previousDocId = order?.bsaleDocumentId ? Number(order.bsaleDocumentId) : null;
    if (!previousDocId) return { previousDocId: null, info: null };

    const flowState = await this.readShippingFlowState(order.id);
    if (flowState === 'DISPATCHED' || flowState === 'DELIVERED_STORE') {
      throw new BadRequestException(
        `ORDER_ALREADY_DISPATCHED: la orden ${order.orderNumber} ya fue despachada (${flowState}); ` +
          'anula el comprobante directamente en BSale y gestiona la devolución con el courier.',
      );
    }

    let existing: { state: number; hasReturn: boolean; creditNoteNumber: number | null };
    const docRef = this.bsaleDocRef(order, previousDocId);
    try {
      existing = await this.readBsaleVoidState(previousDocId, order?.bsaleSerialNumber ?? null);
    } catch (err: any) {
      throw new BadRequestException(
        `BSALE_VOID_VERIFICATION_UNAVAILABLE: no se pudo verificar el comprobante ${docRef} en BSale (${String(
          err?.message || err,
        )}); no se modificó la venta.`,
      );
    }

    if (existing.state === 1 || existing.hasReturn) {
      return {
        previousDocId,
        info: {
          mode: 'already-voided',
          state: existing.state,
          hasReturn: existing.hasReturn,
          creditNoteNumber: existing.creditNoteNumber,
        },
      };
    }

    if (typeof this.bsaleErp.voidDocument !== 'function') {
      throw new BadRequestException(
        'BSALE_VOID_FAILED: la anulación automática no está disponible en este entorno.',
      );
    }
    let result;
    try {
      result = await this.bsaleErp.voidDocument({
        bsaleDocumentId: previousDocId,
        bsaleDocumentNumber: order?.bsaleSerialNumber ?? null,
        reason,
      });
    } catch (err: any) {
      const message = String(err?.message || err);
      throw new BadRequestException(
        message.startsWith('BSALE_VOID_') ? message : `BSALE_VOID_FAILED: ${message}`,
      );
    }
    return {
      previousDocId,
      info: {
        mode: 'api',
        returnId: result.returnId,
        creditNoteDocumentId: result.creditNoteDocumentId,
        creditNoteNumber: result.creditNoteNumber,
        alreadyVoided: result.alreadyVoided,
      },
    };
  }

  /**
   * Código del comprobante que el operador reconoce (`TK08-1077`). El id
   * interno de BSale solo se usa como respaldo cuando todavía no hay código.
   */
  private bsaleDocRef(
    order: { bsaleSerialNumber?: string | null } | null | undefined,
    documentId: number | null,
  ): string {
    const serial = String(order?.bsaleSerialNumber ?? '').trim();
    if (serial) return serial;
    return documentId ? `#${documentId}` : 'el comprobante';
  }

  /** Lectura del estado de anulación de un documento BSale (falla cerrado). */
  private async readBsaleVoidState(
    documentId: number,
    documentNumber?: string | null,
  ): Promise<{ state: number; hasReturn: boolean; creditNoteNumber: number | null }> {
    if (typeof this.bsaleErp.getDocumentVoidState === 'function') {
      const read = await this.bsaleErp.getDocumentVoidState(documentId, documentNumber);
      return {
        state: Number(read.state ?? 0),
        hasReturn: read.hasReturn === true,
        creditNoteNumber: read.creditNoteNumber ?? null,
      };
    }
    const read = await this.bsaleErp.readDocumentWithAttributes(documentId);
    const document = read?.document;
    if (!document || typeof document !== 'object') {
      throw new Error('BSale no devolvió el documento');
    }
    return {
      state: Number((document as any).state ?? (document as any).status ?? 0),
      hasReturn: false,
      creditNoteNumber: null,
    };
  }

  /** `shipping_flow_state` vive en SQL plano; lectura best-effort para el guard. */
  private async readShippingFlowState(orderId: string): Promise<string | null> {
    try {
      if (typeof (this.prisma as any).$queryRaw === 'function') {
        const rows = await (this.prisma as any).$queryRaw`
          SELECT shipping_flow_state
            FROM orders_journal
           WHERE id = ${orderId}::uuid
           LIMIT 1
        `;
        const value = Array.isArray(rows) ? rows[0]?.shipping_flow_state : null;
        return value ? String(value) : null;
      }
    } catch {
      // Guard best-effort: si no se puede leer el flujo, la anulación sigue su curso.
    }
    return null;
  }

  private async findOrderByIdOrShopifyId(rawId: string, includeLines = false): Promise<any | null> {
    const trimmedId = String(rawId ?? '').trim();
    if (!trimmedId) return null;
    const include = includeLines ? { lines: true } : undefined;

    if (typeof this.prisma.orderJournal.findFirst === 'function') {
      try {
        return await this.prisma.orderJournal.findFirst({
          where: {
            OR: [{ id: trimmedId }, { shopifyOrderId: trimmedId }],
          },
          ...(include ? { include } : {}),
        });
      } catch {
        if (typeof this.prisma.orderJournal.findUnique === 'function') {
          return this.prisma.orderJournal.findUnique({
            where: { shopifyOrderId: trimmedId },
            ...(include ? { include } : {}),
          });
        }
        return null;
      }
    }

    if (typeof this.prisma.orderJournal.findUnique === 'function') {
      try {
        const byId = await this.prisma.orderJournal.findUnique({
          where: { id: trimmedId },
          ...(include ? { include } : {}),
        });
        if (byId) return byId;
      } catch {
        // Non-UUID id falls back to shopifyOrderId lookup
      }
      return this.prisma.orderJournal.findUnique({
        where: { shopifyOrderId: trimmedId },
        ...(include ? { include } : {}),
      });
    }

    return null;
  }

  /**
   * Resuelve la orden por cualquier identificador que manda el front (Shopify
   * Order ID, salesId BSALE-*, n.º de pedido o UUID interno): las rutas
   * históricas `/orders/:shopifyOrderId/...` también reciben ventas nacidas
   * en BSale (shopifyOrderId null), y buscar/actualizar por el parámetro
   * revienta ORDER_NOT_FOUND/P2025. Los updates van por `id` de la orden
   * ya resuelta, nunca por el parámetro.
   */
  private async findOrderByAnyIdentifier(
    rawIdentifier: string,
    includeLines = false,
  ): Promise<any | null> {
    const identifier = String(rawIdentifier ?? '').trim();
    if (!identifier || identifier === 'null' || identifier === 'undefined') return null;
    const include = includeLines ? { lines: true } : undefined;

    if (typeof this.prisma.orderJournal.findFirst === 'function') {
      const byAny = await this.prisma.orderJournal.findFirst({
        where: {
          OR: [
            { shopifyOrderId: identifier },
            { salesId: identifier },
            { orderNumber: identifier },
            ...(/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(identifier) ? [{ id: identifier }] : []),
          ],
        },
        ...(include ? { include } : {}),
      });
      if (byAny) return byAny;
    }
    if (typeof this.prisma.orderJournal.findUnique === 'function') {
      return this.prisma.orderJournal.findUnique({
        where: { shopifyOrderId: identifier },
        ...(include ? { include } : {}),
      });
    }
    return null;
  }

  @Post('orders/:shopifyOrderId/resolve-review')
  @HttpCode(HttpStatus.OK)
  async resolveReview(
    @Param('shopifyOrderId') shopifyOrderId: string,
    @Body()
    body: {
      action?: 'remove_lines_and_emit';
      resolution?:
        | 'identity'
        | 'approve_physical_stock'
        | 'replace_variant'
        | 'cancel_without_emission'
        | 'remove_lines_and_emit';
      confirmedDniRuc?: string;
      confirmedName?: string;
      note?: string;
      replacements?: Array<{ lineId: string; newShopifyVariantId: string }>;
      removedLineIds?: string[];
      recalculatedTotalPen?: string;
      bsaleComment?: string;
    },
    @CurrentUser() user?: AuthUser,
    @Req() req?: Request,
  ) {
    const resolution =
      body?.action === 'remove_lines_and_emit'
        ? 'remove_lines_and_emit'
        : body?.resolution || 'identity';
    const actorName = String(user?.fullName || user?.email || user?.role || 'Sistema');
    const actorRole = String(user?.role || 'Op');
    const note = String(body?.note ?? '').trim() || null;
    const resolvedAt = new Date().toISOString();

    if (resolution === 'identity') {
      const existing = await this.findOrderByAnyIdentifier(shopifyOrderId);
      if (!existing) {
        throw new NotFoundException(`ORDER_NOT_FOUND: no existe la orden ${shopifyOrderId}`);
      }
      const data: any = {
        state: OrderState.VALIDATED,
        errorCode: null,
        reviewContext: null,
      };
      if (body?.confirmedDniRuc) data.customerDniRuc = body.confirmedDniRuc.trim();
      if (body?.confirmedName) data.customerName = body.confirmedName.trim();

      return this.prisma.orderJournal.update({
        where: { id: existing.id },
        data,
      });
    }

    const order = await this.findOrderByAnyIdentifier(shopifyOrderId, true);
    if (!order) {
      throw new NotFoundException(`ORDER_NOT_FOUND: no existe la orden ${shopifyOrderId}`);
    }

    const writeAudit = async (actionCode: string, payloadDiff: Record<string, unknown>) => {
      try {
        await this.prisma.auditLog.create({
          data: {
            userId: user?.id ?? null,
            actorRole,
            actionCode,
            targetRef: order.id,
            payloadDiff: payloadDiff as any,
            ipAddress: req?.ip || '127.0.0.1',
          },
        });
      } catch {
        // Auditoría best-effort: no revierte la resolución
      }
    };

    if (resolution === 'remove_lines_and_emit') {
      const removedLineIds = Array.isArray(body?.removedLineIds)
        ? body.removedLineIds.map((id) => String(id || '').trim()).filter(Boolean)
        : [];
      const rawTotal = String(body?.recalculatedTotalPen ?? '').trim();
      const parsedTotal = Number(rawTotal);
      if (!rawTotal || !Number.isFinite(parsedTotal) || parsedTotal < 0) {
        throw new BadRequestException(
          'INVALID_TOTAL: recalculatedTotalPen debe ser un monto válido mayor o igual a 0.',
        );
      }
      const recalculatedTotalPen = parsedTotal.toFixed(2);
      const bsaleComment = String(body?.bsaleComment ?? '').trim();

      const ops: any[] = [];
      if (removedLineIds.length > 0) {
        ops.push(
          this.prisma.orderLine.deleteMany({
            where: {
              id: { in: removedLineIds },
              orderJournalId: order.id,
            },
          }),
        );
      }

      if (bsaleComment) {
        ops.push(
          this.prisma.orderObservation.create({
            data: {
              orderId: order.id,
              authorName: actorName,
              authorRole: actorRole,
              kind: 'OTRO',
              text: bsaleComment,
            },
          }),
        );
      }

      ops.push(
        this.prisma.orderJournal.update({
          where: { id: order.id },
          data: {
            grossTotalPen: recalculatedTotalPen,
            ...(order.bsaleDocumentId
              ? { errorCode: null }
              : { state: OrderState.VALIDATED, errorCode: null }),
            reviewContext: {
              resolution,
              removedLineIds,
              recalculatedTotalPen,
              bsaleComment: bsaleComment || null,
              resolvedBy: actorName,
              resolvedAt,
            } as any,
          },
          include: { lines: true },
        }),
      );

      const results = await this.prisma.$transaction(ops);
      const updated = results[results.length - 1];

      if (order.bsaleDocumentId) {
        if (bsaleComment) {
          try {
            await this.bsaleErp.addDocumentComment(order.bsaleDocumentId, bsaleComment);
          } catch {
            // Mejor esfuerzo: no revierte la actualización local si BSale rechaza edición
          }
        }
      } else if (typeof this.emitUseCase?.execute === 'function') {
        try {
          await this.emitUseCase.execute({
            userId: user?.id,
            actorRole,
            ipAddress: req?.ip,
            manual: true,
          });
        } catch {
          // Mejor esfuerzo: si la emisión falla, la orden queda VALIDATED para reintento
        }
      }

      await writeAudit('STOCK_REVIEW_LINES_REMOVED', {
        orderNumber: order.orderNumber,
        removedLineIds,
        recalculatedTotalPen,
        bsaleDocumentId: order.bsaleDocumentId ?? null,
        bsaleComment: bsaleComment || null,
        resolvedBy: actorName,
        resolvedAt,
      });

      return updated;
    }

    if (order.bsaleDocumentId) {
      throw new BadRequestException(
        `ORDER_ALREADY_EMITTED: la orden ${order.orderNumber} ya tiene comprobante BSale #${order.bsaleDocumentId}.`,
      );
    }

    if (resolution === 'approve_physical_stock') {
      const updated = await this.prisma.orderJournal.update({
        where: { id: order.id },
        data: {
          state: OrderState.VALIDATED,
          errorCode: null,
          reviewContext: {
            stockOverrideApproved: true,
            resolution,
            note,
            resolvedBy: actorName,
            resolvedAt,
          },
        },
      });
      await writeAudit('STOCK_REVIEW_APPROVED_PHYSICAL', {
        orderNumber: order.orderNumber,
        note,
        resolvedBy: actorName,
        resolvedAt,
      });
      return updated;
    }

    if (resolution === 'cancel_without_emission') {
      const updated = await this.prisma.orderJournal.update({
        where: { id: order.id },
        data: {
          state: OrderState.FAILED,
          errorCode: 'CANCELLED_NO_STOCK',
          reviewContext: {
            resolution,
            note,
            resolvedBy: actorName,
            resolvedAt,
          },
        },
      });
      await writeAudit('STOCK_REVIEW_CANCELLED_NO_STOCK', {
        orderNumber: order.orderNumber,
        note,
        resolvedBy: actorName,
        resolvedAt,
      });
      return updated;
    }

    if (resolution === 'replace_variant') {
      const replacements = Array.isArray(body?.replacements) ? body.replacements : [];
      if (replacements.length === 0) {
        throw new BadRequestException(
          'MISSING_REPLACEMENTS: indica al menos una línea y su variante de reemplazo.',
        );
      }

      const lineById = new Map<string, any>(order.lines.map((l: any) => [l.id, l]));
      const targetVariantIds = Array.from(
        new Set(replacements.map((r) => String(r.newShopifyVariantId || '').trim()).filter(Boolean)),
      );
      const targetMappings = await this.prisma.variantMapping.findMany({
        where: { shopifyVariantId: { in: targetVariantIds } },
      });
      const mappingByVariant = new Map(targetMappings.map((m) => [m.shopifyVariantId, m]));

      const ops: any[] = [];
      const diff: Array<Record<string, unknown>> = [];

      for (const item of replacements) {
        const line = lineById.get(item.lineId);
        if (!line) {
          throw new BadRequestException(
            `LINE_NOT_FOUND: la línea ${item.lineId} no pertenece a ${order.orderNumber}.`,
          );
        }
        const newVarId = String(item.newShopifyVariantId || '').trim();
        const target = mappingByVariant.get(newVarId);
        if (!target || !(target.bsaleVariantId > 0)) {
          throw new BadRequestException(
            `INVALID_REPLACEMENT_VARIANT: la variante ${newVarId} no está homologada en BSale.`,
          );
        }
        ops.push(
          this.prisma.orderLine.update({
            where: { id: line.id },
            data: {
              shopifyVariantId: target.shopifyVariantId,
              bsaleVariantId: target.bsaleVariantId,
              ...(target.imageUrl ? { imageUrl: target.imageUrl } : {}),
            },
          }),
        );
        diff.push({
          lineId: line.id,
          fromShopifyVariantId: line.shopifyVariantId,
          toShopifyVariantId: target.shopifyVariantId,
          toBsaleVariantId: target.bsaleVariantId,
          toProductName: target.productName,
          toSize: target.size,
        });
      }

      const changeSummary = diff
        .map((d) => `${d.toProductName} (${d.toSize})`)
        .join(', ');
      const obsText = `Viene de Shopify ${order.orderNumber} — cambio de prenda por falta de stock (${changeSummary})${note ? `: ${note}` : ''}`;

      ops.push(
        this.prisma.orderObservation.create({
          data: {
            orderId: order.id,
            authorName: actorName,
            authorRole: actorRole,
            kind: 'OTRO',
            text: obsText,
          },
        }),
      );

      ops.push(
        this.prisma.orderJournal.update({
          where: { id: order.id },
          data: {
            state: OrderState.VALIDATED,
            errorCode: null,
            reviewContext: {
              resolution,
              replacements: diff,
              note,
              resolvedBy: actorName,
              resolvedAt,
            } as any,
          },
        }),
      );

      const results = await this.prisma.$transaction(ops);
      const updated = results[results.length - 1];
      await writeAudit('STOCK_REVIEW_VARIANT_REPLACED', {
        orderNumber: order.orderNumber,
        replacements: diff,
        observationText: obsText,
        note,
        resolvedBy: actorName,
        resolvedAt,
      });
      return updated;
    }

    throw new BadRequestException(`INVALID_RESOLUTION: resolución no soportada (${resolution}).`);
  }

  /**
   * Re-emisión tras anulación en BSale (escenario post-emisión: BSale marcaba
   * stock pero en físico hubo robo/pérdida). Exige confirmación explícita de
   * que el comprobante previo ya fue anulado en BSale, cambia las líneas si
   * corresponde, registra automáticamente la observación con el N° de Shopify y
   * motivo para el comment de BSale, y genera un salesId de reemplazo (-R1).
   */
  @Post('orders/:shopifyOrderId/reissue-after-void')
  @HttpCode(HttpStatus.OK)
  async reissueAfterVoid(
    @Param('shopifyOrderId') shopifyOrderId: string,
    @Body()
    body: {
      reason?: string;
      replacements?: Array<{ lineId: string; newShopifyVariantId: string }>;
    },
    @CurrentUser() user?: AuthUser,
    @Req() req?: Request,
  ) {
    const trimmedReason = String(body?.reason ?? '').trim();
    if (!trimmedReason) {
      throw new BadRequestException(
        'REASON_REQUIRED: explica el motivo del cambio/anulación (viaja en el comentario de BSale).',
      );
    }

    // El parámetro conserva la ruta histórica, pero acepta Shopify Order ID,
    // salesId, número de pedido o UUID: la reemisión aplica igual a ventas
    // originadas en Shopify y a documentos que nacieron directamente en BSale.
    const order = await this.prisma.orderJournal.findFirst({
      where: {
        OR: [
          { shopifyOrderId },
          { salesId: shopifyOrderId },
          { orderNumber: shopifyOrderId },
          ...(/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(shopifyOrderId)
            ? [{ id: shopifyOrderId }]
            : []),
        ],
      },
      include: { lines: true },
    });
    if (!order) {
      throw new NotFoundException(`ORDER_NOT_FOUND: no existe la orden ${shopifyOrderId}`);
    }
    if (!order.bsaleDocumentId) {
      throw new BadRequestException(
        `ORDER_NOT_EMITTED: ${order.orderNumber} aún no tiene comprobante en BSale; usa el cambio de prenda previo a emisión.`,
      );
    }

    const voidOutcome = await this.resolveBsaleVoidForChange(order, trimmedReason);
    const previousDocId = voidOutcome.previousDocId ?? Number(order.bsaleDocumentId);

    const actorName = String(user?.fullName || user?.email || user?.role || 'Sistema');
    const actorRole = String(user?.role || 'Op');
    const resolvedAt = new Date().toISOString();
    const oldSalesId = String(order.salesId || `BSALE-${previousDocId}`);
    const rMatch = oldSalesId.match(/^(.*)-R(\d+)$/);
    const nextSalesId = rMatch
      ? `${rMatch[1]}-R${Number(rMatch[2]) + 1}`
      : `${oldSalesId}-R1`;

    const replacements = Array.isArray(body?.replacements) ? body.replacements : [];
    const lineById = new Map(order.lines.map((l) => [l.id, l]));
    const ops: any[] = [];
    const diff: Array<Record<string, unknown>> = [];

    if (replacements.length > 0) {
      const targetVariantIds = Array.from(
        new Set(replacements.map((r) => String(r.newShopifyVariantId || '').trim()).filter(Boolean)),
      );
      const targetMappings = await this.prisma.variantMapping.findMany({
        where: { shopifyVariantId: { in: targetVariantIds } },
      });
      const mappingByVariant = new Map(targetMappings.map((m) => [m.shopifyVariantId, m]));

      for (const item of replacements) {
        const line = lineById.get(item.lineId);
        if (!line) {
          throw new BadRequestException(
            `LINE_NOT_FOUND: la línea ${item.lineId} no pertenece a ${order.orderNumber}.`,
          );
        }
        const newVarId = String(item.newShopifyVariantId || '').trim();
        const target = mappingByVariant.get(newVarId);
        if (!target || !(target.bsaleVariantId > 0)) {
          throw new BadRequestException(
            `INVALID_REPLACEMENT_VARIANT: la variante ${newVarId} no está homologada en BSale.`,
          );
        }
        ops.push(
          this.prisma.orderLine.update({
            where: { id: line.id },
            data: {
              shopifyVariantId: target.shopifyVariantId,
              bsaleVariantId: target.bsaleVariantId,
              ...(target.imageUrl ? { imageUrl: target.imageUrl } : {}),
            },
          }),
        );
        diff.push({
          lineId: line.id,
          fromShopifyVariantId: line.shopifyVariantId,
          toShopifyVariantId: target.shopifyVariantId,
          toBsaleVariantId: target.bsaleVariantId,
          toProductName: target.productName,
          toSize: target.size,
        });
      }
    }

    const changeSummary =
      diff.length > 0
        ? ` · nuevo producto: ${diff.map((d) => `${d.toProductName} (${d.toSize})`).join(', ')}`
        : '';
    const obsText = `Viene de Shopify ${order.orderNumber} — reemplaza doc BSale ${this.bsaleDocRef(order, previousDocId)} anulado${changeSummary}: ${trimmedReason}`;

    ops.push(
      this.prisma.orderObservation.create({
        data: {
          orderId: order.id,
          authorName: actorName,
          authorRole: actorRole,
          kind: 'OTRO',
          text: obsText,
        },
      }),
    );

    ops.push(
      this.prisma.orderJournal.update({
        // La ruta acepta salesId/UUID/orderNumber además del Shopify ID: el
        // update va por el id de la orden ya resuelta, no por el parámetro
        // (con ventas BSale el parámetro nunca coincide con shopifyOrderId
        // y el update revienta P2025 después de anular en BSale).
        where: { id: order.id },
        data: {
          salesId: nextSalesId,
          bsaleDocumentId: null,
          bsaleSerialNumber: null,
          state: OrderState.VALIDATED,
          errorCode: null,
          reviewContext: {
            resolution: 'reissue_after_void',
            voidedBsaleDocumentId: previousDocId,
            bsaleVoid: voidOutcome.info,
            oldSalesId,
            nextSalesId,
            replacements: diff,
            reason: trimmedReason,
            resolvedBy: actorName,
            resolvedAt,
          } as any,
        },
      }),
    );

    const results = await this.prisma.$transaction(ops);
    const updated = results[results.length - 1];

    try {
      await this.prisma.auditLog.create({
        data: {
          userId: user?.id ?? null,
          actorRole,
          actionCode: 'ORDER_REISSUED_AFTER_VOID',
          targetRef: order.id,
          payloadDiff: {
            orderNumber: order.orderNumber,
            voidedBsaleDocumentId: previousDocId,
            bsaleVoid: voidOutcome.info,
            oldSalesId,
            nextSalesId,
            replacements: diff,
            observationText: obsText,
            reason: trimmedReason,
            resolvedBy: actorName,
            resolvedAt,
          } as any,
          ipAddress: req?.ip || '127.0.0.1',
        },
      });
    } catch {
      // Auditoría best-effort
    }

    let emission: any = null;
    if (typeof this.emitUseCase?.execute === 'function') {
      emission = await this.emitUseCase.execute({
        userId: user?.id,
        actorRole,
        ipAddress: req?.ip,
        manual: true,
      });
    }

    // The existing use case processes the pending queue. Select this rotated
    // order's actual outcome while preserving the complete queue result.
    const orderOutcome =
      emission?.results?.find((r: any) => r.orderId === order.id) ?? null;

    return {
      ...updated,
      order: updated,
      emission,
      orderOutcome,
    };
  }

  /**
   * Conversión de Recojo en Tienda (documento 49) a Envío (documento 50).
   * Si el pedido ya tenía comprobante BSale emitido, exige confirmación de
   * anulación en BSale, rota el salesId (-R1, -R2...) y limpia los datos del
   * comprobante previo para dejarlo listo (VALIDATED) para re-emisión.
   */
  @Post('orders/:shopifyOrderId/convert-to-shipping')
  @HttpCode(HttpStatus.OK)
  async convertToShipping(
    @Param('shopifyOrderId') shopifyOrderId: string,
    @Body()
    body: {
      reason?: string;
      shippingCarrier?: 'olva' | 'shalom';
      shippingAddress?: string;
      shippingDistrict?: string;
      shippingProvince?: string;
      shippingAmountPen?: number | null;
      zone?: 'lima' | 'provincia';
    },
    @CurrentUser() user?: AuthUser,
    @Req() req?: Request,
  ) {
    const trimmedReason = String(body?.reason ?? '').trim();
    if (!trimmedReason) {
      throw new BadRequestException(
        'REASON_REQUIRED: indica el motivo del cambio de recojo en tienda a envío.',
      );
    }

    const trimmedAddress = String(body?.shippingAddress ?? '').trim();
    if (!trimmedAddress) {
      throw new BadRequestException(
        'SHIPPING_ADDRESS_REQUIRED: la dirección de envío es obligatoria.',
      );
    }

    const order = await this.findOrderByAnyIdentifier(shopifyOrderId, true);
    if (!order) {
      throw new NotFoundException(`ORDER_NOT_FOUND: no existe la orden ${shopifyOrderId}`);
    }

    if (order.documentTypeId === 51) {
      throw new BadRequestException(
        `BSALE_REDES_USE_OPERATIONAL_SWITCH: la orden ${order.orderNumber} es de BSale Redes (doc 51) y FUSE Control solo re-emite documentos Web (49/50). Usa «Cambiar a Envío (Shalom / Olva)» sin anular en BSale, o emite el nuevo TK05 directamente en BSale.`,
      );
    }
    if (order.documentTypeId === 50 || order.documentTypeId === 45) {
      throw new BadRequestException(
        `ALREADY_SHIPPING: la orden ${order.orderNumber} ya es un envío (documento ${order.documentTypeId}).`,
      );
    }
    if (order.documentTypeId !== 49) {
      throw new BadRequestException(
        `INVALID_DOCUMENT_TYPE: la orden ${order.orderNumber} tiene tipo de documento ${order.documentTypeId}; solo los recojos Web (49) pueden re-emitirse como envío (50) desde FUSE Control.`,
      );
    }

    const voidOutcome = await this.resolveBsaleVoidForChange(order, trimmedReason);

    const actorName = String(user?.fullName || user?.email || user?.role || 'Sistema');
    const actorRole = String(user?.role || 'Op');
    const resolvedAt = new Date().toISOString();
    const shippingCarrier = body?.shippingCarrier ?? null;
    const trimmedDistrict = String(body?.shippingDistrict ?? '').trim() || null;
    const trimmedProvince = String(body?.shippingProvince ?? '').trim() || null;
    const zone = body?.zone === 'provincia' ? 'provincia' : 'lima';
    const parsedShippingAmount =
      body?.shippingAmountPen !== null && body?.shippingAmountPen !== undefined
        ? Number(body.shippingAmountPen)
        : null;
    const hasPositiveShipping =
      parsedShippingAmount !== null &&
      Number.isFinite(parsedShippingAmount) &&
      parsedShippingAmount > 0;
    const shippingAmountPen = hasPositiveShipping ? parsedShippingAmount : null;
    const shippingVariantId =
      zone === 'provincia'
        ? Number(process.env.BSALE_SHIPPING_VARIANT_PROV || 454)
        : Number(process.env.BSALE_SHIPPING_VARIANT_LIMA || 453);

    const previousDocId = voidOutcome.previousDocId;
    const oldSalesId = order.salesId;
    let nextSalesId = oldSalesId;
    if (previousDocId) {
      const rMatch = oldSalesId.match(/^(.*)-R(\d+)$/);
      nextSalesId = rMatch ? `${rMatch[1]}-R${Number(rMatch[2]) + 1}` : `${oldSalesId}-R1`;
    }

    const ops: any[] = [];
    const hasShippingLine =
      Array.isArray(order.lines) && order.lines.some((l: any) => l.isShippingService === true);

    if (hasPositiveShipping && shippingAmountPen !== null && !hasShippingLine) {
      const netUnitValue = Number((shippingAmountPen / 1.18).toFixed(12));
      ops.push(
        this.prisma.orderLine.create({
          data: {
            orderJournalId: order.id,
            shopifyVariantId: 'shipping-rt-conversion',
            bsaleVariantId: shippingVariantId,
            quantity: 1,
            shopifyUnitPricePen: shippingAmountPen,
            allocatedDiscountPen: 0,
            bsaleNetUnitValue: netUnitValue,
            bsaleDiscountPercent: 0,
            isShippingService: true,
          },
        }),
      );
    }

    // Simétrico a convertToPickup: si se agrega flete, el total del pedido debe
    // subir para que la emisión represente exactamente el monto cobrado.
    const addedShippingAmountPen =
      hasPositiveShipping && shippingAmountPen !== null && !hasShippingLine
        ? Number(shippingAmountPen.toFixed(2))
        : 0;
    const currentGross = Number(order.grossTotalPen ?? 0);
    const nextGrossTotalPen =
      addedShippingAmountPen > 0 && Number.isFinite(currentGross)
        ? Number((currentGross + addedShippingAmountPen).toFixed(2))
        : undefined;

    const shippingNote =
      addedShippingAmountPen > 0
        ? ` · Flete agregado: S/ ${addedShippingAmountPen.toFixed(2)}`
        : '';

    const obsText = `Cambio de RT a Envío (${shippingCarrier || 'courier'}) — ${
      previousDocId ? `reemplaza doc BSale ${this.bsaleDocRef(order, previousDocId)} anulado · ` : ''
    }Dirección: ${trimmedAddress} · Motivo: ${trimmedReason}${shippingNote}`;

    ops.push(
      this.prisma.orderObservation.create({
        data: {
          orderId: order.id,
          authorName: actorName,
          authorRole: actorRole,
          kind: 'OTRO',
          text: obsText,
        },
      }),
    );

    const updateData: Record<string, any> = {
      documentTypeId: 50,
      ...(hasPositiveShipping ? { shippingServiceVariantId: shippingVariantId } : {}),
      ...(nextGrossTotalPen !== undefined ? { grossTotalPen: nextGrossTotalPen } : {}),
      ...(previousDocId
        ? {
            salesId: nextSalesId,
            bsaleDocumentId: null,
            bsaleSerialNumber: null,
            state: OrderState.VALIDATED,
            errorCode: null,
          }
        : {}),
      reviewContext: {
        resolution: 'convert_rt_to_shipping',
        voidedBsaleDocumentId: previousDocId,
        bsaleVoid: voidOutcome.info,
        shippingCarrier,
        shippingAddress: trimmedAddress,
        shippingDistrict: trimmedDistrict,
        shippingProvince: trimmedProvince,
        shippingAmountPen,
        addedShippingAmountPen,
        reason: trimmedReason,
        resolvedBy: actorName,
        resolvedAt,
      } as any,
    };

    ops.push(
      this.prisma.orderJournal.update({
        where: { id: order.id },
        data: updateData,
      }),
    );

    const results = await this.prisma.$transaction(ops);
    const updated = results[results.length - 1];

    try {
      if (typeof (this.prisma as any).$executeRaw === 'function') {
        await (this.prisma as any).$executeRaw`
          UPDATE orders_journal
             SET customer_address = ${trimmedAddress},
                 customer_district = COALESCE(${trimmedDistrict}, customer_district),
                 customer_province = COALESCE(${trimmedProvince}, customer_province),
                 shipping_carrier = COALESCE(${shippingCarrier}, shipping_carrier)
           WHERE id = ${order.id}::uuid
        `;
      }
    } catch {
      // Columnas de envío opcionales
    }

    try {
      await this.prisma.auditLog.create({
        data: {
          userId: user?.id ?? null,
          actorRole,
          actionCode: 'ORDER_CONVERTED_RT_TO_SHIPPING',
          targetRef: order.id,
          payloadDiff: {
            orderNumber: order.orderNumber,
            previousDocumentTypeId: 49,
            nextDocumentTypeId: 50,
            voidedBsaleDocumentId: previousDocId,
            bsaleVoid: voidOutcome.info,
            oldSalesId,
            nextSalesId,
            shippingCarrier,
            shippingAddress: trimmedAddress,
            shippingDistrict: trimmedDistrict,
            shippingProvince: trimmedProvince,
            shippingAmountPen,
            addedShippingAmountPen,
            nextGrossTotalPen,
            observationText: obsText,
            reason: trimmedReason,
            resolvedBy: actorName,
            resolvedAt,
          } as any,
          ipAddress: req?.ip || '127.0.0.1',
        },
      });
    } catch {
      // Auditoría best-effort
    }

    return updated;
  }

  /**
   * Convierte una orden de Envío (doc 50) a Recojo en Tienda (doc 49),
   * eliminando la línea de envío y descontando el flete del total si fue pagado.
   * Si ya tenía comprobante emitido en BSale, exige confirmación de anulación
   * previa, genera salesId -R1 y deja la orden lista en VALIDATED para re-emitir.
   */
  @Post('orders/:shopifyOrderId/convert-to-pickup')
  @HttpCode(HttpStatus.OK)
  async convertToPickup(
    @Param('shopifyOrderId') shopifyOrderId: string,
    @Body()
    body: {
      reason?: string;
    },
    @CurrentUser() user?: AuthUser,
    @Req() req?: Request,
  ) {
    const trimmedReason = String(body?.reason ?? '').trim();
    if (!trimmedReason) {
      throw new BadRequestException(
        'REASON_REQUIRED: indica el motivo del cambio de envío a recojo en tienda.',
      );
    }

    const order = await this.findOrderByAnyIdentifier(shopifyOrderId, true);
    if (!order) {
      throw new NotFoundException(`ORDER_NOT_FOUND: no existe la orden ${shopifyOrderId}`);
    }

    if (order.documentTypeId === 45) {
      throw new BadRequestException(
        `BSALE_REDES_USE_OPERATIONAL_SWITCH: la orden ${order.orderNumber} es de BSale Redes (doc 45) y FUSE Control solo re-emite documentos Web (49/50). Usa «Cambiar a Recojo en tienda» sin anular en BSale, o emite el nuevo TK09 directamente en BSale.`,
      );
    }
    if (isPickupDocumentType(order.documentTypeId)) {
      throw new BadRequestException(
        `ALREADY_PICKUP: la orden ${order.orderNumber} ya es un recojo en tienda (documento RT 49/51).`,
      );
    }
    if (order.documentTypeId !== 50) {
      throw new BadRequestException(
        `INVALID_DOCUMENT_TYPE: la orden ${order.orderNumber} tiene tipo de documento ${order.documentTypeId}; solo los envíos Web (50) pueden re-emitirse como recojo en tienda (49) desde FUSE Control.`,
      );
    }

    const voidOutcome = await this.resolveBsaleVoidForChange(order, trimmedReason);

    const actorName = String(user?.fullName || user?.email || user?.role || 'Sistema');
    const actorRole = String(user?.role || 'Op');
    const resolvedAt = new Date().toISOString();

    const shippingLines = Array.isArray(order.lines)
      ? order.lines.filter((l: any) => l.isShippingService === true)
      : [];
    const removedShippingRaw = shippingLines.reduce((acc: number, l: any) => {
      const unit = Number(l.shopifyUnitPricePen ?? 0);
      const qty = Number(l.quantity ?? 1);
      const disc = Number(l.allocatedDiscountPen ?? 0);
      return acc + Math.max(0, unit * qty - disc);
    }, 0);
    const removedShippingAmountPen = Number(removedShippingRaw.toFixed(2));
    const currentGross = Number(order.grossTotalPen ?? 0);
    const nextGrossTotalPen =
      removedShippingAmountPen > 0 && Number.isFinite(currentGross)
        ? Number(Math.max(0, currentGross - removedShippingAmountPen).toFixed(2))
        : undefined;

    const previousDocId = voidOutcome.previousDocId;
    const oldSalesId = order.salesId;
    let nextSalesId = oldSalesId;
    if (previousDocId) {
      const rMatch = oldSalesId.match(/^(.*)-R(\d+)$/);
      nextSalesId = rMatch ? `${rMatch[1]}-R${Number(rMatch[2]) + 1}` : `${oldSalesId}-R1`;
    }

    const ops: any[] = [];
    if (shippingLines.length > 0 && this.prisma.orderLine?.deleteMany) {
      ops.push(
        this.prisma.orderLine.deleteMany({
          where: { orderJournalId: order.id, isShippingService: true },
        }),
      );
    }

    const shippingNote =
      removedShippingAmountPen > 0
        ? ` · Flete descontado: S/ ${removedShippingAmountPen.toFixed(2)}`
        : '';
    const obsText = `Cambio de Envío a RT (Recojo en Tienda) — ${
      previousDocId ? `reemplaza doc BSale ${this.bsaleDocRef(order, previousDocId)} anulado` : 'sin comprobante previo'
    }${shippingNote} · Motivo: ${trimmedReason}`;

    ops.push(
      this.prisma.orderObservation.create({
        data: {
          orderId: order.id,
          authorName: actorName,
          authorRole: actorRole,
          kind: 'OTRO',
          text: obsText,
        },
      }),
    );

    const updateData: Record<string, any> = {
      documentTypeId: 49,
      shippingServiceVariantId: null,
      ...(nextGrossTotalPen !== undefined ? { grossTotalPen: nextGrossTotalPen } : {}),
      ...(previousDocId
        ? {
            salesId: nextSalesId,
            bsaleDocumentId: null,
            bsaleSerialNumber: null,
            state: OrderState.VALIDATED,
            errorCode: null,
          }
        : {}),
      reviewContext: {
        resolution: 'convert_shipping_to_rt',
        voidedBsaleDocumentId: previousDocId,
        bsaleVoid: voidOutcome.info,
        removedShippingAmountPen,
        reason: trimmedReason,
        resolvedBy: actorName,
        resolvedAt,
      } as any,
    };

    ops.push(
      this.prisma.orderJournal.update({
        where: { id: order.id },
        data: updateData,
      }),
    );

    const results = await this.prisma.$transaction(ops);
    const updated = results[results.length - 1];

    try {
      if (typeof (this.prisma as any).$executeRaw === 'function') {
        await (this.prisma as any).$executeRaw`
          UPDATE orders_journal
             SET shipping_carrier = NULL
           WHERE id = ${order.id}::uuid
        `;
      }
    } catch {
      // Limpieza best-effort de columna SQL plana
    }

    try {
      await this.prisma.auditLog.create({
        data: {
          userId: user?.id ?? null,
          actorRole,
          actionCode: 'ORDER_CONVERTED_SHIPPING_TO_RT',
          targetRef: order.id,
          payloadDiff: {
            orderNumber: order.orderNumber,
            previousDocumentTypeId: 50,
            nextDocumentTypeId: 49,
            voidedBsaleDocumentId: previousDocId,
            bsaleVoid: voidOutcome.info,
            oldSalesId,
            nextSalesId,
            removedShippingAmountPen,
            nextGrossTotalPen: nextGrossTotalPen ?? currentGross,
            observationText: obsText,
            reason: trimmedReason,
            resolvedBy: actorName,
            resolvedAt,
          } as any,
          ipAddress: req?.ip || '127.0.0.1',
        },
      });
    } catch {
      // Auditoría best-effort
    }

    return updated;
  }

  /**
   * S5 — Completa o corrige el DNI/RUC y nombre del cliente en una orden
   * pendiente/en revisión, la marca como verificada manualmente (`VALIDATED` +
   * `reviewContext.manualCustomerVerified = true`) y dispara automáticamente
   * la emisión en BSale.
   */
  @Post('orders/:id/update-customer-and-emit')
  @HttpCode(HttpStatus.OK)
  async updateCustomerAndEmit(
    @Param('id') id: string,
    @Body()
    body: {
      customerDniRuc?: string;
      customerDocumentType?: CustomerDocumentType | string;
      customerName?: string;
    },
    @CurrentUser() user?: AuthUser,
    @Req() req?: Request,
  ) {
    const checkedDoc = validateCustomerDocument(body?.customerDniRuc, body?.customerDocumentType);
    if (!checkedDoc.valid) {
      throw new BadRequestException(`CLIENT_DNI_INVALID: ${checkedDoc.error}`);
    }
    const customerDniRuc = checkedDoc.documentNumber;
    const customerDocumentType = checkedDoc.documentType;

    const customerName = String(body?.customerName ?? '')
      .trim()
      .replace(/\s+/g, ' ');
    const nameWords = customerName.split(' ').filter(Boolean);
    if (
      !customerName ||
      /^\d+$/.test(customerName) ||
      !/[a-zA-ZÀ-ÿ]/.test(customerName) ||
      (nameWords.length < 2 && customerName.length < 3)
    ) {
      throw new BadRequestException(
        'CLIENT_NAME_MISSING: Ingresa los nombres y apellidos del cliente (mínimo 3 caracteres).',
      );
    }

    const trimmedId = String(id ?? '').trim();
    let order: any = null;
    if (typeof this.prisma.orderJournal.findFirst === 'function') {
      order = await this.prisma.orderJournal.findFirst({
        where: {
          OR: [{ id: trimmedId }, { shopifyOrderId: trimmedId }],
        },
      });
    } else if (typeof this.prisma.orderJournal.findUnique === 'function') {
      order =
        (await this.prisma.orderJournal.findUnique({ where: { id: trimmedId } })) ??
        (await this.prisma.orderJournal.findUnique({ where: { shopifyOrderId: trimmedId } }));
    }

    if (!order) {
      throw new NotFoundException(`ORDER_NOT_FOUND: no existe la orden ${trimmedId}`);
    }

    if (order.bsaleDocumentId) {
      throw new BadRequestException(
        `ORDER_ALREADY_EMITTED: la orden ${order.orderNumber} ya tiene comprobante BSale #${order.bsaleDocumentId}.`,
      );
    }

    const actorName = String(user?.fullName || user?.email || user?.role || 'Sistema');
    const actorRole = String(user?.role || 'Op');
    const updatedAt = new Date().toISOString();
    const prevReviewContext =
      order.reviewContext && typeof order.reviewContext === 'object'
        ? (order.reviewContext as Record<string, unknown>)
        : {};

    const updated = await this.prisma.orderJournal.update({
      where: { id: order.id },
      data: {
        customerDniRuc,
        customerDocumentType,
        customerDocumentNumber: customerDniRuc,
        customerName,
        state: OrderState.VALIDATED,
        errorCode: null,
        reviewContext: {
          ...(prevReviewContext.stockOverrideApproved ? { stockOverrideApproved: true } : {}),
          manualCustomerVerified: true,
          updatedBy: actorName,
          updatedAt,
        } as any,
      },
    });

    try {
      await this.prisma.auditLog.create({
        data: {
          userId: user?.id ?? null,
          actorRole,
          actionCode: 'CUSTOMER_DATA_UPDATED_FOR_EMISSION',
          targetRef: order.id,
          payloadDiff: {
            orderNumber: order.orderNumber,
            previousDniRuc: order.customerDniRuc,
            customerDniRuc,
            previousName: order.customerName,
            customerName,
            updatedBy: actorName,
            updatedAt,
          } as any,
          ipAddress: req?.ip || '127.0.0.1',
        },
      });
    } catch {
      // Auditoría best-effort
    }

    let emission: any = null;
    if (typeof this.emitUseCase?.execute === 'function') {
      emission = await this.emitUseCase.execute({
        userId: user?.id,
        actorRole,
        ipAddress: req?.ip,
        manual: true,
      });
    }

    const orderOutcome =
      emission?.results?.find((r: any) => r.orderId === order.id) ?? null;

    return {
      order: updated,
      emission,
      orderOutcome,
    };
  }

  /**
   * S4 — Cambia el DNI/RUC (y opcionalmente el nombre) de un pedido. Si ya hay
   * comprobante BSale emitido, exige anularlo (por API o confirmación manual),
   * rota el salesId (-R1…) y deja la orden lista en VALIDATED con el cliente
   * verificado para re-emitir con el nuevo documento. BSale NUNCA actualiza el
   * DNI/RUC de un comprobante ya emitido: la única vía es anular y re-emitir.
   */
  @Post('orders/:shopifyOrderId/change-customer-document')
  @HttpCode(HttpStatus.OK)
  async changeCustomerDocument(
    @Param('shopifyOrderId') shopifyOrderId: string,
    @Body()
    body: {
      customerDniRuc?: string;
      customerDocumentType?: CustomerDocumentType | string;
      customerName?: string;
      reason?: string;
    },
    @CurrentUser() user?: AuthUser,
    @Req() req?: Request,
  ) {
    const checkedDoc = validateCustomerDocument(body?.customerDniRuc, body?.customerDocumentType);
    if (!checkedDoc.valid) {
      throw new BadRequestException(`CLIENT_DNI_INVALID: ${checkedDoc.error}`);
    }
    const customerDniRuc = checkedDoc.documentNumber;
    const customerDocumentType = checkedDoc.documentType;

    let customerName: string | undefined;
    if (body?.customerName !== undefined) {
      customerName = String(body?.customerName ?? '')
        .trim()
        .replace(/\s+/g, ' ');
      const nameWords = customerName.split(' ').filter(Boolean);
      if (
        !customerName ||
        /^\d+$/.test(customerName) ||
        !/[a-zA-ZÀ-ÿ]/.test(customerName) ||
        (nameWords.length < 2 && customerName.length < 3)
      ) {
        throw new BadRequestException(
          'CLIENT_NAME_MISSING: Ingresa los nombres y apellidos del cliente (mínimo 3 caracteres).',
        );
      }
    }

    const trimmedReason = String(body?.reason ?? '').trim();
    if (!trimmedReason) {
      throw new BadRequestException(
        'REASON_REQUIRED: explica el motivo del cambio de DNI/RUC (viaja en el comentario de BSale).',
      );
    }

    const order = await this.findOrderByIdOrShopifyId(shopifyOrderId, true);
    if (!order) {
      throw new NotFoundException(`ORDER_NOT_FOUND: no existe la orden ${shopifyOrderId}`);
    }

    const previousCustomerDniRuc = String(order.customerDniRuc ?? '').trim() || null;
    const previousCustomerDocumentType =
      normalizeCustomerDocumentType((order as any).customerDocumentType) ||
      inferCustomerDocumentType(previousCustomerDniRuc);
    const sameNumber = Boolean(previousCustomerDniRuc && previousCustomerDniRuc === customerDniRuc);
    const sameType =
      previousCustomerDocumentType !== null &&
      customerDocumentType !== undefined &&
      previousCustomerDocumentType === customerDocumentType;
    if (sameNumber && sameType) {
      throw new BadRequestException(
        `SAME_CUSTOMER_DOCUMENT: la orden ${order.orderNumber} ya tiene el documento ${previousCustomerDocumentType} «${customerDniRuc}».`,
      );
    }

    const voidOutcome = await this.resolveBsaleVoidForChange(order, trimmedReason);
    const previousDocId = voidOutcome.previousDocId;
    const oldSalesId = order.salesId;
    let nextSalesId = oldSalesId;
    if (previousDocId) {
      const rMatch = oldSalesId.match(/^(.*)-R(\d+)$/);
      nextSalesId = rMatch ? `${rMatch[1]}-R${Number(rMatch[2]) + 1}` : `${oldSalesId}-R1`;
    }

    const actorName = String(user?.fullName || user?.email || user?.role || 'Sistema');
    const actorRole = String(user?.role || 'Op');
    const updatedAt = new Date().toISOString();
    const nameChange =
      customerName !== undefined &&
      customerName !== String(order.customerName ?? '').trim()
        ? ` · nombre: ${String(order.customerName ?? '').trim() || 'vacío'} → ${customerName}`
        : '';
    const prevDocLabel = previousCustomerDniRuc
      ? `${previousCustomerDocumentType ? `${previousCustomerDocumentType} ` : ''}${previousCustomerDniRuc}`
      : 'sin documento';
    const nextDocLabel = `${customerDocumentType ? `${customerDocumentType} ` : ''}${customerDniRuc}`;
    const obsText = `Cambio de documento del cliente — ${
      previousDocId ? `reemplaza doc BSale ${this.bsaleDocRef(order, previousDocId)} anulado · ` : ''
    }${prevDocLabel} → ${nextDocLabel}${nameChange} · Motivo: ${trimmedReason}`;

    const prevReviewContext =
      order.reviewContext && typeof order.reviewContext === 'object'
        ? (order.reviewContext as Record<string, unknown>)
        : {};

    const updated = await this.prisma.$transaction([
      this.prisma.orderObservation.create({
        data: {
          orderId: order.id,
          authorName: actorName,
          authorRole: actorRole,
          kind: 'OTRO',
          text: obsText,
        },
      }),
      this.prisma.orderJournal.update({
        // El front manda el UUID interno (order.id): actualizar por la orden
        // ya resuelta, no por el parámetro. Con shopifyOrderId el update no
        // encontraba la fila (P2025 → 500) DESPUÉS de anular en BSale,
        // dejando el comprobante anulado y la orden sin actualizar (TK08-1078).
        where: { id: order.id },
        data: {
          customerDniRuc,
          customerDocumentType,
          customerDocumentNumber: customerDniRuc,
          ...(customerName !== undefined ? { customerName } : {}),
          state: OrderState.VALIDATED,
          errorCode: null,
          ...(previousDocId
            ? {
                salesId: nextSalesId,
                bsaleDocumentId: null,
                bsaleSerialNumber: null,
              }
            : {}),
          reviewContext: {
            ...(prevReviewContext.stockOverrideApproved ? { stockOverrideApproved: true } : {}),
            resolution: 'change_customer_document',
            manualCustomerVerified: true,
            previousCustomerDniRuc,
            previousCustomerDocumentType,
            customerDniRuc,
            customerDocumentType,
            voidedBsaleDocumentId: previousDocId,
            bsaleVoid: voidOutcome.info,
            reason: trimmedReason,
            updatedBy: actorName,
            updatedAt,
          } as any,
        },
      }),
    ]);
    const updatedOrder = updated[updated.length - 1];

    try {
      await this.prisma.auditLog.create({
        data: {
          userId: user?.id ?? null,
          actorRole,
          actionCode: 'CUSTOMER_DOCUMENT_CHANGED',
          targetRef: order.id,
          payloadDiff: {
            orderNumber: order.orderNumber,
            previousDniRuc: previousCustomerDniRuc,
            previousDocumentType: previousCustomerDocumentType,
            customerDniRuc,
            customerDocumentType,
            previousName: order.customerName,
            customerName: customerName ?? order.customerName,
            voidedBsaleDocumentId: previousDocId,
            bsaleVoid: voidOutcome.info,
            oldSalesId,
            nextSalesId,
            observationText: obsText,
            reason: trimmedReason,
            updatedBy: actorName,
            updatedAt,
          } as any,
          ipAddress: req?.ip || '127.0.0.1',
        },
      });
    } catch {
      // Auditoría best-effort
    }

    let emission: any = null;
    if (typeof this.emitUseCase?.execute === 'function') {
      emission = await this.emitUseCase.execute({
        userId: user?.id,
        actorRole,
        ipAddress: req?.ip,
        manual: true,
      });
    }

    const orderOutcome =
      emission?.results?.find((r: any) => r.orderId === order.id) ?? null;

    return {
      order: updatedOrder,
      emission,
      orderOutcome,
    };
  }

  /**
   * T18 (S18) — Actualiza los datos editables del cliente/pedido en
   * `orders_journal` (nombre, DNI/RUC y contacto/dirección en columnas SQL
   * existentes), registra auditoría y devuelve los campos actualizados.
   */
  @Post('orders/:id/update-customer')
  @HttpCode(HttpStatus.OK)
  async updateCustomer(
    @Param('id') id: string,
    @Body()
    body: {
      customerName?: string;
      customerDniRuc?: string;
      customerDocument?: string;
      customerPhone?: string;
      customerAddress?: string;
      customerDistrict?: string;
      customerProvince?: string;
      salesChannel?: string;
      sellerName?: string;
    },
    @CurrentUser() user?: AuthUser,
    @Req() req?: Request,
  ) {
    const hasName = body?.customerName !== undefined;
    const hasDoc = body?.customerDniRuc !== undefined || body?.customerDocument !== undefined;
    const hasPhone = body?.customerPhone !== undefined;
    const hasAddress = body?.customerAddress !== undefined;
    const hasDistrict = body?.customerDistrict !== undefined;
    const hasProvince = body?.customerProvince !== undefined;
    const hasSalesChannel = body?.salesChannel !== undefined;
    const hasSellerName = body?.sellerName !== undefined;

    if (
      !hasName &&
      !hasDoc &&
      !hasPhone &&
      !hasAddress &&
      !hasDistrict &&
      !hasProvince &&
      !hasSalesChannel &&
      !hasSellerName
    ) {
      throw new BadRequestException(
        'NO_UPDATABLE_FIELDS: Indica al menos un campo del cliente para actualizar.',
      );
    }

    let normalizedName: string | undefined;
    if (hasName) {
      normalizedName = String(body?.customerName ?? '')
        .trim()
        .replace(/\s+/g, ' ');
      const nameWords = normalizedName.split(' ').filter(Boolean);
      if (
        !normalizedName ||
        /^\d+$/.test(normalizedName) ||
        !/[a-zA-ZÀ-ÿ]/.test(normalizedName) ||
        (nameWords.length < 2 && normalizedName.length < 3)
      ) {
        throw new BadRequestException(
          'CLIENT_NAME_MISSING: Ingresa los nombres y apellidos del cliente (mínimo 3 caracteres).',
        );
      }
    }

    let normalizedDoc: string | undefined;
    let normalizedDocType: CustomerDocumentType | undefined;
    if (hasDoc) {
      const checkedDoc = validateCustomerDocument(
        body?.customerDniRuc ?? body?.customerDocument,
        (body as any)?.customerDocumentType,
      );
      if (!checkedDoc.valid) {
        throw new BadRequestException(`CLIENT_DNI_INVALID: ${checkedDoc.error}`);
      }
      normalizedDoc = checkedDoc.documentNumber;
      normalizedDocType = checkedDoc.documentType;
    }

    let nextPhone: string | null = null;
    if (hasPhone) {
      const trimmedPhone = String(body?.customerPhone ?? '').trim();
      if (trimmedPhone) {
        const phoneDigits = trimmedPhone.replace(/\D/g, '');
        if (/[a-zA-ZÀ-ÿ]/.test(trimmedPhone) || phoneDigits.length < 7 || phoneDigits.length > 15) {
          throw new BadRequestException(
            'INVALID_CUSTOMER_PHONE: Ingresa un número telefónico válido.',
          );
        }
        nextPhone = trimmedPhone;
      }
    }

    const nextAddress = hasAddress ? String(body?.customerAddress ?? '').trim() || null : null;
    const nextDistrict = hasDistrict ? String(body?.customerDistrict ?? '').trim() || null : null;
    const nextProvince = hasProvince ? String(body?.customerProvince ?? '').trim() || null : null;
    const nextSalesChannel = hasSalesChannel
      ? String(body?.salesChannel ?? '').trim() || null
      : null;
    const nextSellerName = hasSellerName ? String(body?.sellerName ?? '').trim() || null : null;

    const order = await this.findOrderByIdOrShopifyId(id, false);
    if (!order) {
      throw new NotFoundException(`ORDER_NOT_FOUND: no existe la orden ${String(id ?? '').trim()}`);
    }

    if (
      normalizedDoc !== undefined &&
      order.bsaleDocumentId &&
      normalizedDoc !== String(order.customerDniRuc ?? '').trim()
    ) {
      throw new ConflictException(
        `CUSTOMER_DOCUMENT_LOCKED_BY_BSALE_DOCUMENT: la orden ${order.orderNumber} ya tiene comprobante BSale ${this.bsaleDocRef(order, Number(order.bsaleDocumentId))}; cambia el DNI/RUC con anulación y re-emisión.`,
      );
    }

    let prevContact: Record<string, any> = {};
    if (typeof (this.prisma as any).$queryRaw === 'function') {
      try {
        const rows = await (this.prisma as any).$queryRaw`
          SELECT customer_phone, customer_address, customer_district, customer_province,
                 sales_channel, seller_name
            FROM orders_journal
           WHERE id = ${order.id}::uuid
           LIMIT 1
        `;
        if (Array.isArray(rows) && rows[0]) prevContact = rows[0];
      } catch {
        prevContact = {};
      }
    }

    const prismaData: Record<string, any> = {};
    if (normalizedName !== undefined) prismaData.customerName = normalizedName;
    if (normalizedDoc !== undefined) {
      prismaData.customerDniRuc = normalizedDoc;
      prismaData.customerDocumentNumber = normalizedDoc;
      if (normalizedDocType) prismaData.customerDocumentType = normalizedDocType;
    }

    const updatedOrder =
      Object.keys(prismaData).length > 0
        ? await this.prisma.orderJournal.update({
            where: { id: order.id },
            data: prismaData,
          })
        : order;

    if (
      (hasPhone || hasAddress || hasDistrict || hasProvince || hasSalesChannel || hasSellerName) &&
      typeof (this.prisma as any).$executeRaw === 'function'
    ) {
      await (this.prisma as any).$executeRaw`
        UPDATE orders_journal
           SET customer_phone = CASE WHEN ${hasPhone} THEN ${nextPhone} ELSE customer_phone END,
               customer_address = CASE WHEN ${hasAddress} THEN ${nextAddress} ELSE customer_address END,
               customer_district = CASE WHEN ${hasDistrict} THEN ${nextDistrict} ELSE customer_district END,
               customer_province = CASE WHEN ${hasProvince} THEN ${nextProvince} ELSE customer_province END,
               sales_channel = CASE WHEN ${hasSalesChannel} THEN ${nextSalesChannel} ELSE sales_channel END,
               seller_name = CASE WHEN ${hasSellerName} THEN ${nextSellerName} ELSE seller_name END
         WHERE id = ${order.id}::uuid
      `;
    }

    const resolvedPhone = hasPhone ? nextPhone : (prevContact.customer_phone ?? null);
    const resolvedAddress = hasAddress ? nextAddress : (prevContact.customer_address ?? null);
    const resolvedDistrict = hasDistrict ? nextDistrict : (prevContact.customer_district ?? null);
    const resolvedProvince = hasProvince ? nextProvince : (prevContact.customer_province ?? null);
    const resolvedSalesChannel = hasSalesChannel
      ? nextSalesChannel
      : (prevContact.sales_channel ?? null);
    const resolvedSellerName = hasSellerName
      ? nextSellerName
      : (prevContact.seller_name ?? null);

    const actorName = String(user?.fullName || user?.email || user?.role || 'Sistema');
    const actorRole = String(user?.role || 'Op');
    const updatedAt = new Date().toISOString();

    if (typeof this.prisma.auditLog?.create === 'function') {
      try {
        await this.prisma.auditLog.create({
          data: {
            userId: user?.id ?? null,
            actorRole,
            actionCode: 'CUSTOMER_DATA_UPDATED',
            targetRef: order.id,
            payloadDiff: {
              orderNumber: order.orderNumber,
              previous: {
                customerName: order.customerName,
                customerDniRuc: order.customerDniRuc,
                customerPhone: prevContact.customer_phone ?? null,
                customerAddress: prevContact.customer_address ?? null,
                customerDistrict: prevContact.customer_district ?? null,
                customerProvince: prevContact.customer_province ?? null,
                salesChannel: prevContact.sales_channel ?? null,
                sellerName: prevContact.seller_name ?? null,
              },
              updated: {
                customerName: updatedOrder.customerName,
                customerDniRuc: updatedOrder.customerDniRuc,
                customerPhone: resolvedPhone,
                customerAddress: resolvedAddress,
                customerDistrict: resolvedDistrict,
                customerProvince: resolvedProvince,
                salesChannel: resolvedSalesChannel,
                sellerName: resolvedSellerName,
              },
              updatedBy: actorName,
              updatedAt,
            } as any,
            ipAddress: req?.ip || '127.0.0.1',
          },
        });
      } catch {
        // Auditoría best-effort
      }
    }

    return {
      id: updatedOrder.id,
      orderNumber: updatedOrder.orderNumber,
      customerName: updatedOrder.customerName,
      customerDniRuc: updatedOrder.customerDniRuc,
      customerDocument: updatedOrder.customerDniRuc,
      customerPhone: resolvedPhone,
      customerAddress: resolvedAddress,
      customerDistrict: resolvedDistrict,
      customerProvince: resolvedProvince,
      salesChannel: resolvedSalesChannel,
      sellerName: resolvedSellerName,
      updatedAt,
    };
  }
}
