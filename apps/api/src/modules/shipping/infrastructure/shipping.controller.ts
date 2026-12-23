import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  HttpException,
  Inject,
  Logger,
  NotFoundException,
  Optional,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { IsBoolean, IsInt, IsOptional, IsString, Min } from 'class-validator';
import { AuthUser, UserRole } from '@fuse/shared-types';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/infrastructure/guards/roles.guard';
import { Roles } from '../../auth/infrastructure/decorators/roles.decorator';
import { CurrentUser } from '../../auth/infrastructure/decorators/current-user.decorator';
import { ShipmentMapperService, resolveShalomOriginAgencyId, courierDisplayName } from './shipment-mapper.service';
import { isOperationalPickup } from '../../../shared/utils/bsale-document-type';
import {
  ShalomPortalQueryService,
  normalizeShalomRastreaEstados,
  normalizeShalomTracking,
} from './shalom-portal-query.service';
import { EmitGuideFlowAction } from '../flow-actions/emit-guide.flow-action';
import { RegisterGuideFlowAction } from '../flow-actions/register-guide.flow-action';
import { RegisterGuideDto } from '../flow-actions/register-guide.dto';
import { EmitGuideDto } from '../flow-actions/emit-guide.dto';
import { ShalomHttpClient } from '../../../shared/adapters/shalom/shalom-http.client';
import {
  SHALOM_PACKAGE,
  allowedCategoryIds,
  checkAgencyPackageRestriction,
  containsPackage,
  describeShape,
  isValidShalomPin,
  parseShalomMeasurements,
  selectShalomProduct,
} from '../../../shared/adapters/shalom/shalom-shipping.adapter';
import {
  normalizeShalomTierKey,
  resolveShalomPackageForTier,
} from '../../../shared/adapters/shalom/shalom-package-tiers';
import {
  ShalomPackageFitService,
  computeShalomRouteBoxFit,
} from './shalom-package-fit.service';
import { OlvaRegistryClient, resolveUbigeoFromCatalog } from '../../../shared/adapters/olva/olva-registry.client';
import {
  OlvaWafBlockedError,
  normalizeOlvaTracking,
  parseRemitoAnio,
} from '../../../shared/adapters/olva/olva-shipping.adapter';
import {
  FUSE_OLVA_ORIGIN_UBIGEO,
  quoteOlvaOfficial,
} from '../../../shared/adapters/olva/olva-official-quote';
import { ShalomSessionService } from './shalom-session.service';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import {
  findOrderInWindow,
  persistGuideRecord,
} from '../flow-actions/guide-persistence';
import {
  EMISSION_DETAILS_PROVIDER,
  EmissionDeliveryDetails,
  EmissionDetailsProvider,
} from '../flow-actions/emission-details.provider';
import { resolveSenderIdentity } from '../../../shared/config/fuse-sender-identity';
import {
  OLVA_SHIPPING_PORT,
  SHIPPING_PORT,
  PickupCodeContext,
} from '../../../shared/ports/shipping.port';
import {
  EVIDENCE_MAX_BYTES,
  EVIDENCE_MAX_FILES,
  EVIDENCE_STORAGE,
  EvidenceStorage,
  LocalFsEvidenceStorage,
  computeSha256Hex,
  detectImageMagicBytes,
  parseMultipartFiles,
} from './evidence-storage';

/** Subconjunto del adaptador Shalom que usa el diagnóstico de catálogo (T21) y autogestión de clave (T29). */
export interface ShalomCatalogReadPort {
  getProductCatalog(): Promise<{ success: boolean; products: any[]; message?: string }>;
  getAgencyRestrictions(): Promise<Record<string, any> | null>;
  updatePickupCode?(
    guideNumber: string,
    securityCode: string,
    newPin: string,
    context?: PickupCodeContext,
  ): Promise<boolean>;
}

/** Subconjunto del adaptador Olva que usa el seguimiento (fácil de mockear). */
export interface OlvaTrackingPort {
  trackShipment(trackingCode: string, orderCode?: string): Promise<any>;
}

export interface ShipmentTrackingResponse {
  available: boolean;
  orderNumber: string;
  carrier?: string;
  guideNumber?: string;
  trackingUrl?: string;
  reason?: string;
  status?: string | null;
  statusLabel?: string | null;
  estimatedDelivery?: string | null;
  events?: Array<{ at: string | null; description: string; location: string | null }>;
  source?: string;
  syncedAt?: string | null;
  /**
   * Diagnóstico SOLO con la FORMA de la respuesta del portal (claves/tipos,
   * jamás valores ni datos personales) — para operar sin exponer nada.
   */
  diagnostics?: {
    source: string;
    sourcesTried?: string[];
    matched?: boolean;
    shape?: unknown;
  };
}

/** S11 — Failure reason for courier document status. */
export type CourierDocumentFailureReason =
  | 'sin_guia'
  | 'documento_expirado'
  | 'documento_no_disponible'
  | 'pedido_no_encontrado';

export interface CourierDocumentStatusResponse {
  orderNumber: string;
  carrier: string | null;
  guideNumber: string | null;
  available: boolean;
  reason: 'ok' | CourierDocumentFailureReason;
  message?: string;
}

type CourierDocumentPlan =
  | { kind: 'olva_data'; body: Buffer; contentType: string }
  | { kind: 'olva_url'; url: string }
  | { kind: 'shalom'; target: string; oseId: number };

type CourierDocumentResolution =
  | { ok: true; carrier: string; guideNumber: string; plan: CourierDocumentPlan }
  | {
      ok: false;
      carrier: string | null;
      guideNumber: string | null;
      reason: CourierDocumentFailureReason;
      error: unknown;
      message: string;
    };

const COURIER_DOCUMENT_EXPIRED_RE = /expir|expired|vencid|caduc/i;

function isExplicitCourierDocumentExpiry(status: unknown, texts: unknown[]): boolean {
  if (Number(status) === 410) return true;
  return texts.some((t) => typeof t === 'string' && COURIER_DOCUMENT_EXPIRED_RE.test(t));
}

/** Estados de la courier → etiqueta de negocio (es-PE). */
const TRACKING_STATUS_LABELS: Record<string, string> = {
  registered: 'Registrado en la courier',
  at_origin: 'En la agencia de origen',
  in_transit: 'En camino al destino',
  at_destination: 'Llegó a la agencia de destino',
  out_for_delivery: 'En reparto',
  delivered: 'Entregado',
  returned: 'Devuelto al remitente',
  held: 'Retenido en la courier',
};

/**
 * Estado en TEXTO del portal Shalom (es-PE, p. ej. «EN TRÁNSITO», «LLEGO A
 * AGENCIA DESTINO») → etiqueta de negocio. Es una traducción del texto REAL
 * de la courier: jamás un estado inventado.
 */
const SHALOM_STATUS_LABELS: Array<[RegExp, string]> = [
  [/ENTREGADO|ENTREGA EXITOSA|ENTREGA CONFORME/i, 'Entregado'],
  [/RETEN|BLOQUE|ANULAD|CANCELAD/i, 'Retenido en la courier'],
  [/REPARTO|PARA ENTREGA/i, 'En reparto'],
  [/EN.?RUTA|TR[AÁ]NSITO|DESPACHAD|EN CAMINO|TRASLADO/i, 'En camino al destino'],
  [/LLEG[OÓ]|LLEGADA|AGENCIA DESTINO|DESTINO/i, 'Llegó a la agencia de destino'],
  [/ORIGEN|RECEPCI[OÓ]N|INGRESO|RECOJO/i, 'En la agencia de origen'],
  [/REGISTR|EMITID|CREAD|INGRESADO/i, 'Registrado en la courier'],
];

function shalomStatusLabel(
  status: string | null,
  events: Array<{ description: string }>,
): string | null {
  const raw = String(status ?? '').trim();
  if (raw) {
    const hit = SHALOM_STATUS_LABELS.find(([re]) => re.test(raw));
    if (hit) return hit[1];
  }
  if (raw) return raw;
  return events.length > 0 ? events[events.length - 1].description : null;
}

class EmitGuideRequestDto extends EmitGuideDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  originAgencyId?: number;
  @IsOptional()
  @IsString()
  declare shalomClave?: string;
  @IsOptional()
  @IsBoolean()
  payAtDestination?: boolean;
}

@Controller('shipping')
@UseGuards(JwtAuthGuard)
export class ShippingController {
  private readonly logger = new Logger(ShippingController.name);
  private olvaUbigeosCache: { at: number; data: any[] } | null = null;
  private olvaOfficesCache: { at: number; data: any[] } | null = null;

  constructor(
    private readonly mapper: ShipmentMapperService,
    private readonly emitGuide: EmitGuideFlowAction,
    private readonly registerGuide: RegisterGuideFlowAction,
    private readonly shalomHttp: ShalomHttpClient,
    private readonly olvaRegistry: OlvaRegistryClient,
    private readonly shalomSessions: ShalomSessionService,
    private readonly prisma: PrismaService,
    @Inject(OLVA_SHIPPING_PORT) private readonly olvaTracking: OlvaTrackingPort,
    /** Consultas de LECTURA al portal Shalom (tracking en tránsito, catálogo). */
    private readonly shalomPortal: ShalomPortalQueryService,
    /** Catálogo de categorías + restricciones por agencia (solo lectura). */
    @Inject(SHIPPING_PORT) private readonly shalomPort: ShalomCatalogReadPort,
    /** Bulto por envío + advertencia de ruta (T26). */
    private readonly packageFit: ShalomPackageFitService,
    /** Auditoría del cambio de courier (T28). Opcional: sin ella la acción
     *  sigue funcionando y solo se pierde el registro en el historial. */
    @Optional() private readonly audit?: AuditLogWriter,
    @Optional() @Inject(EVIDENCE_STORAGE) private readonly evidenceStorage?: EvidenceStorage,
    @Optional()
    @Inject(EMISSION_DETAILS_PROVIDER)
    private readonly emissionDetailsProvider?: EmissionDetailsProvider,
  ) {}

  private getEvidenceStorage(): EvidenceStorage {
    return this.evidenceStorage ?? new LocalFsEvidenceStorage();
  }

  private async ensureEvidenceTable(): Promise<void> {
    if (typeof (this.prisma as any).$executeRawUnsafe !== 'function') return;
    await (this.prisma as any).$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS delivery_evidence (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL,
        file_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        storage_key TEXT NOT NULL,
        uploaded_by TEXT NOT NULL,
        uploaded_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        deleted_at TIMESTAMP(3)
      )
    `);
    await (this.prisma as any).$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS delivery_evidence_order_id_idx ON delivery_evidence(order_id)`,
    );
  }

  @Get('shipments')
  async listShipments(@Query('orderNumber') orderNumber?: string) {
    const list = await this.mapper.listShipments(orderNumber);
    const items = await this.withRouteBoxFit(list.items);
    return {
      total: list.total,
      items,
    };
  }

  /**
   * T28 — cotizador REAL de Olva en la superficie que el cliente web ya
   * tiene (`shippingApi.quoteTariff` → POST /api/shipping/quote, antes 404).
   *
   * · El destino se resuelve desde los ubigeos REALES (la ciudad/provincia
   *   de la orden contra el catálogo oficial de Olva) o se recibe ya
   *   resuelto; sin destino único → 400 honesto (nunca un ubigeo inventado).
   * · El precio sale del cotizador OFICIAL de Olva
   *   (olvacourier.com/cotizar → olva_calculate_shipping). El endpoint
   *   documentado `POST /v1/shipments/quote` de api.tracking-peru.com
   *   responde 401 «falta X-API-Key» y FUSE no tiene clave: jamás se
   *   sustituye por una tarifa interna.
   * · Si la courier no responde → 502 con su error VERBATIM: la cotización
   *   queda pendiente, no inventada.
   */
  @Post('quote')
  async quote(
    @Body()
    body: {
      carrier?: string;
      originUbigeo?: string;
      destinationUbigeo?: string;
      addressCard?: string;
      city?: string;
      province?: string;
      weightKg?: number;
      lengthCm?: number;
      widthCm?: number;
      heightCm?: number;
      deliveryType?: 'D' | 'O';
      officeId?: string;
      shipmentType?: '1' | '2';
      partnerRate?: boolean;
    },
  ) {
    const carrier = String(body?.carrier ?? 'olva').trim().toLowerCase();
    if (carrier !== 'olva') {
      throw new BadRequestException(
        `El cotizador oficial de ${courierDisplayName(carrier)} no está expuesto en esta ruta: ` +
          'POST /api/shipping/quote cotiza OLVA con su tarifario oficial.',
      );
    }

    let destinationUbigeo = String(body?.destinationUbigeo ?? '').trim();
    if (!destinationUbigeo) {
      let catalog: any[] = [];
      try {
        catalog = ((await this.olvaRegistry.ubigeos())?.data ?? []) as any[];
      } catch (err: any) {
        throw new HttpException(
          `OLVA_QUOTE_UNREACHABLE: catálogo de ubigeos de Olva → ${err?.message ?? err}`,
          502,
        );
      }
      const hit = resolveUbigeoFromCatalog(catalog, {
        addressCard: body?.addressCard,
        city: body?.city,
        province: body?.province,
      });
      if (!hit) {
        const where = [body?.city, body?.province].filter(Boolean).join(' · ');
        throw new BadRequestException(
          where
            ? `OLVA_QUOTE_NO_DESTINO: el destino real «${where}» no coincide de forma única en el catálogo de ubigeos de Olva; sin ubigeo real no se cotiza (FUSE no inventa tarifas).`
            : 'OLVA_QUOTE_NO_DESTINO: falta la ciudad/provincia reales del destino (o su ubigeo) para cotizar.',
        );
      }
      destinationUbigeo = hit.ubigeo_code;
    }

    const resolvedOriginUbigeo =
      String(body?.originUbigeo ?? '').trim() || FUSE_OLVA_ORIGIN_UBIGEO;
    const cleanOfficeId = String(body?.officeId ?? '').trim();
    const quoteParams = {
      originUbigeo: resolvedOriginUbigeo,
      destinationUbigeo,
      ...(typeof body?.weightKg === 'number' ? { weightKg: body.weightKg } : {}),
      ...(typeof body?.lengthCm === 'number' ? { lengthCm: body.lengthCm } : {}),
      ...(typeof body?.widthCm === 'number' ? { widthCm: body.widthCm } : {}),
      ...(typeof body?.heightCm === 'number' ? { heightCm: body.heightCm } : {}),
      ...(body?.deliveryType === 'O' ? { deliveryType: 'O' as const } : {}),
      ...(body?.shipmentType === '1' || body?.shipmentType === '2'
        ? { shipmentType: body.shipmentType }
        : {}),
      ...(typeof body?.partnerRate === 'boolean' ? { partnerRate: body.partnerRate } : {}),
    };

    try {
      // Opción A: cotizar directamente contra la API del Registro de Envíos de
      // Olva (sin sgcaptcha en VPS, con RUC FUSE + SEDE LIMA / Independencia).
      const quote =
        typeof this.olvaRegistry?.quoteViaRegistry === 'function'
          ? await this.olvaRegistry.quoteViaRegistry({
              ...quoteParams,
              ...(body?.deliveryType === 'O' && cleanOfficeId ? { officeId: cleanOfficeId } : {}),
            })
          : await quoteOlvaOfficial(quoteParams);
      return { success: true, carrier: 'olva', ...quote };
    } catch (err: any) {
      throw new HttpException(String(err?.message ?? err), 502);
    }
  }

  /**
   * T26 — bulto por envío + ADVERTENCIA de ruta en la ficha que el equipo ya
   * ve (GET /shipping/shipments): la caja de la tier cotizada, la categoría
   * MÁXIMA que la ruta admite y el veredicto honesto cuando el bulto no es
   * enviado por ESA ruta. La decisión (otra sucursal / otra courier /
   * registro manual) es del EQUIPO: FUSE jamás cambia agencia ni courier.
   * Solo Shalom tiene catálogo de categorías → en Olva `boxFit` es null.
   */
  private async withRouteBoxFit(items: any[]): Promise<any[]> {
    if (!Array.isArray(items) || items.length === 0) return items;

    // Tier cotizada de cada pedido (quote_bulto, columna añadida con SQL plano)
    let tiers = new Map<string, string | null>();
    try {
      const rows: any[] = await this.prisma.$queryRaw`
        SELECT id, quote_bulto FROM orders_journal
      `;
      tiers = new Map((rows ?? []).map((r) => [String(r.id), r.quote_bulto ?? null]));
    } catch {
      tiers = new Map();
    }

    // El catálogo/restricciones solo se piden si hay alguna ficha Shalom
    // (Olva no tiene catálogo de categorías → cero llamadas de más al portal).
    const needsRoute = items.some((item) => item?.carrier === 'shalom');
    const { products, restrictions } = needsRoute
      ? await this.packageFit.snapshot()
      : { products: [] as any[], restrictions: null };
    return items.map((item) => {
      const quoteBulto = tiers.get(String(item?.id)) ?? null;
      const tierKey = normalizeShalomTierKey(quoteBulto);
      const box =
        resolveShalomPackageForTier(quoteBulto) ?? this.packageFit.defaultPackage();
      const base = {
        ...item,
        packageTier: this.packageFit.tierLabel(quoteBulto),
        boxFit: null as unknown,
      };
      if (item?.carrier !== 'shalom') return base;
      return {
        ...base,
        boxFit: computeShalomRouteBoxFit({
          products,
          restrictions,
          originAgencyId: Number(item?.originAgencyId) || resolveShalomOriginAgencyId(),
          destinationAgencyId: Number(item?.destinationAgencyId) || null,
          box,
          boxSource: tierKey ? 'quoted_tier' : 'default_package',
          tierKey,
        }),
      };
    });
  }

  /**
   * Seguimiento REAL de la courier para UN pedido (solo con guía emitida).
   *
   * · Olva → registro/extranet + portal público de tracking (Remito-Año).
   * · Shalom → lista real del portal
   *   (`GET /api/v1/service-orders/shipments/tracking`, sesión del servidor).
   * Si la courier no tiene datos para la guía → `available:false` con el
   * motivo honesto: la tarjeta solo se muestra con datos reales (nunca un
   * placeholder ni un evento inventado).
   */
  @Get('shipments/:orderNumber/tracking')
  async trackingForOrder(@Param('orderNumber') orderNumber: string): Promise<ShipmentTrackingResponse> {
    let rows: any[] = [];
    try {
      rows = await this.prisma.$queryRaw`
        SELECT shipping_carrier, shipping_guide_number, shipping_ose_id, shipping_tracking_snapshot
          FROM orders_journal
         WHERE "orderNumber" = ${orderNumber}
            OR "bsaleSerialNumber" = ${orderNumber}
         ORDER BY "createdAt" DESC
         LIMIT 1
      `;
    } catch {
      try {
        rows = await this.prisma.$queryRaw`
          SELECT shipping_carrier, shipping_guide_number, shipping_ose_id
            FROM orders_journal
           WHERE "orderNumber" = ${orderNumber}
              OR "bsaleSerialNumber" = ${orderNumber}
           ORDER BY "createdAt" DESC
           LIMIT 1
        `;
      } catch {
        rows = [];
      }
    }
    const order = rows?.[0];
    const guideNumber = String(order?.shipping_guide_number || '').trim();
    const carrier = String(order?.shipping_carrier || '').trim();

    if (!order) return { available: false, orderNumber, reason: 'pedido_no_encontrado' };
    if (!guideNumber) return { available: false, orderNumber, reason: 'sin_guia' };

    if (carrier === 'shalom') {
      return this.shalomTracking(orderNumber, guideNumber, order?.shipping_ose_id);
    }
    if (carrier !== 'olva') {
      return { available: false, orderNumber, carrier, guideNumber, reason: 'courier_sin_seguimiento' };
    }

    const formattedGuide = parseRemitoAnio(guideNumber).formattedCode || guideNumber;
    const trackingUrl = `https://tracking.olvacourier.com/?q=${encodeURIComponent(formattedGuide)}`;

    let tracking: any = null;
    let wafBlocked = false;
    try {
      tracking = await this.olvaTracking.trackShipment(guideNumber);
    } catch (err: any) {
      if (
        err instanceof OlvaWafBlockedError ||
        err?.name === 'OlvaWafBlockedError' ||
        /OLVA_WAF_BLOCKED/i.test(String(err?.message ?? ''))
      ) {
        wafBlocked = true;
      }
      tracking = null;
    }

    const rawEvents: any[] = Array.isArray(tracking?.events) ? tracking.events : [];
    const status: string | null =
      (typeof tracking?.status === 'string' && tracking.status) ||
      (typeof tracking?.status_raw === 'string' && tracking.status_raw) ||
      null;
    if (!tracking || (rawEvents.length === 0 && !status)) {
      const snapshot = parsePersistedOlvaSnapshot(order?.shipping_tracking_snapshot);
      if (snapshot) {
        return {
          available: true,
          orderNumber,
          carrier: 'olva',
          guideNumber: snapshot.trackingNumber || formattedGuide,
          trackingUrl,
          status: snapshot.status,
          statusLabel: snapshot.statusLabel,
          estimatedDelivery: snapshot.estimatedDelivery,
          events: snapshot.events,
          source: snapshot.source,
          syncedAt: snapshot.syncedAt,
        };
      }
      return {
        available: false,
        orderNumber,
        carrier,
        guideNumber: formattedGuide,
        trackingUrl,
        reason: wafBlocked ? 'bloqueado_por_waf' : 'sin_datos_de_la_courier',
      };
    }

    const statusKey = String(tracking?.status || '').toLowerCase();
    const statusLabel =
      TRACKING_STATUS_LABELS[statusKey] ||
      (typeof tracking?.status_raw === 'string' ? tracking.status_raw : status);

    return {
      available: true,
      orderNumber,
      carrier: 'olva',
      guideNumber: String(tracking?.tracking_number || formattedGuide),
      trackingUrl,
      status,
      statusLabel,
      estimatedDelivery:
        typeof tracking?.estimated_delivery === 'string' ? tracking.estimated_delivery : null,
      events: rawEvents
        .map((e) => ({
          at: typeof e?.timestamp === 'string' ? e.timestamp : null,
          description: String(e?.description || '').trim(),
          location: typeof e?.location === 'string' && e.location ? e.location : null,
        }))
        .filter((e) => e.description),
    };
  }

  /**
   * Seguimiento Shalom: lista real de envíos en tránsito del portal con la
   * sesión del servidor. La guía ausente de la lista → vacío honesto
   * (`available:false`); el `diagnostics.shape` solo describe CLAVES/TIPOS de
   * la respuesta (nunca valores personales ni el contenido de otras guías).
   */
  private async shalomTracking(
    orderNumber: string,
    guideNumber: string,
    persistedOseId?: unknown,
  ): Promise<ShipmentTrackingResponse> {
    const sourceTransit = 'GET /api/v1/service-orders/shipments/tracking';
    const sourceHistory = 'GET /api/v1/service-orders/shipments/history';
    const sourceRastrea = 'POST https://shalom.com.pe/api/v1/web/rastrea/estados';
    let portal: any = null;
    try {
      portal = await this.shalomPortal.fetchInTransitTracking();
    } catch {
      portal = null;
    }

    let source = sourceTransit;
    const sourcesTried: string[] = [sourceTransit];
    let normalized = portal ? normalizeShalomTracking(portal, guideNumber) : null;

    // Las guías ENTREGADAS no aparecen en la lista «en tránsito»: se consultan
    // también el historial real del portal (segunda fuente, misma sesión).
    if (normalized && !normalized.found) {
      let history: any = null;
      try {
        history = await this.shalomPortal.fetchShipmentsHistory();
      } catch {
        history = null;
      }
      sourcesTried.push(sourceHistory);
      const fromHistory = history ? normalizeShalomTracking(history, guideNumber) : null;
      if (fromHistory?.found) {
        source = sourceHistory;
        normalized = fromHistory;
      }
    }

    // T26 (S22) — Tracking autenticado vía /api/v1/web/rastrea/estados por ose_id
    if ((!normalized || !normalized.found) && typeof this.shalomPortal?.fetchRastreaEstados === 'function') {
      let oseId = Number(String(persistedOseId ?? '').trim());
      if (!Number.isFinite(oseId) || oseId <= 0) {
        oseId =
          (typeof this.shalomPortal.findOseIdByGuide === 'function'
            ? await this.shalomPortal.findOseIdByGuide(guideNumber).catch(() => null)
            : null) ?? Number.NaN;
      }
      if (Number.isFinite(oseId) && oseId > 0) {
        sourcesTried.push(sourceRastrea);
        const rastrea = await this.shalomPortal.fetchRastreaEstados(oseId).catch(() => null);
        const fromRastrea = rastrea ? normalizeShalomRastreaEstados(rastrea) : null;
        if (fromRastrea?.found) {
          source = sourceRastrea;
          normalized = fromRastrea;
        }
      }
    }

    const diagnostics = {
      source,
      sourcesTried,
      matched: Boolean(normalized?.found),
      shape: normalized?.shape ?? null,
    };

    if (!normalized || !normalized.found || (normalized.events.length === 0 && !normalized.status)) {
      return {
        available: false,
        orderNumber,
        carrier: 'shalom',
        guideNumber,
        reason: 'sin_datos_de_la_courier',
        diagnostics,
      };
    }

    const events = normalized.events.map(({ at, description, location }) => ({
      at,
      description,
      location,
    }));

    return {
      available: true,
      orderNumber,
      carrier: 'shalom',
      guideNumber,
      status: normalized.status,
      statusLabel: shalomStatusLabel(normalized.status, events),
      events,
      diagnostics,
    };
  }

  /**
   * Catálogo REAL de categorías Shalom + restricciones POR AGENCIA, con la
   * selección para el bulto del envío sobre una RUTA concreta
   * (`?origin=&destiny=`). El bulto sale de la TIER cotizada (`?bulto=caja_m`
   * / `?bulto=Caja M`; sin tier → la constante actual 25 × 8 × 30 cm/0.8 kg).
   * Evidencia operativa: límites de cada categoría en cm/kg, si contiene el
   * bulto, si las agencias la admiten, la categoría elegida (o el motivo
   * honesto por el que no la hay) y `boxFit`: la categoría MÁXIMA que la ruta
   * admite + el veredicto cuando el bulto NO es enviado por esa ruta (la
   * decisión es del equipo; FUSE jamás propone otra agencia ni courier).
   * Solo lectura; el catálogo y las agencias no contienen datos personales.
   */
  @Get('couriers/shalom-products')
  async shalomProducts(
    @Query('origin') origin?: string,
    @Query('destiny') destiny?: string,
    @Query('show') show?: string,
    @Query('bulto') bulto?: string,
  ) {
    const [catalog, restrictions] = await Promise.all([
      this.shalomPort.getProductCatalog(),
      this.shalomPort.getAgencyRestrictions(),
    ]);
    const products = catalog.products ?? [];

    const originId = Number(origin) > 0 ? Number(origin) : resolveShalomOriginAgencyId();
    const destinyId = Number(destiny) > 0 ? Number(destiny) : null;
    const route =
      restrictions && destinyId !== null
        ? allowedCategoryIds(restrictions, originId, destinyId)
        : null;

    // Bulto POR ENVÍO (T26): tier cotizada → su caja; sin tier → constante actual
    const tierKey = normalizeShalomTierKey(bulto);
    const tierBox = resolveShalomPackageForTier(bulto);
    const pkg = tierBox ?? SHALOM_PACKAGE;
    const agencyCheck =
      restrictions && destinyId !== null
        ? (product: { id: number }, limits: ReturnType<typeof parseShalomMeasurements>) => {
            const dimsM = limits
              ? { width: limits.widthCm / 100, height: limits.heightCm / 100, length: limits.lengthCm / 100 }
              : { width: pkg.width / 100, height: pkg.height / 100, length: pkg.length / 100 };
            const weightKg = limits ? limits.weightKg : pkg.weight;
            const from = checkAgencyPackageRestriction(restrictions, originId, 'origen', dimsM, weightKg);
            if (!from.ok) return from;
            return checkAgencyPackageRestriction(restrictions, destinyId, 'destino', dimsM, weightKg);
          }
        : undefined;

    const selection =
      products.length > 0
        ? selectShalomProduct(products, pkg, process.env.SHALOM_PRODUCT_ID, {
            allowedIds: route?.ids ?? null,
            ...(agencyCheck ? { agencyCheck: (p, l) => agencyCheck(p as any, l) } : {}),
          })
        : {
            product: null as null,
            error: 'SHALOM_PRODUCTS_UNAVAILABLE: el catálogo no devolvió productos',
          };

    return {
      success: products.length > 0,
      ...(catalog.message ? { message: catalog.message } : {}),
      package: pkg,
      /** Tier cotizada de la que salió la caja (null → constante actual). */
      packageTier: tierKey ? `Caja ${tierKey.toUpperCase()}` : null,
      /** T26 — categoría máxima de la ruta + veredicto del bulto (equipo decide). */
      boxFit: computeShalomRouteBoxFit({
        products,
        restrictions,
        originAgencyId: originId,
        destinationAgencyId: destinyId,
        box: pkg,
        boxSource: tierBox ? 'quoted_tier' : 'default_package',
        tierKey,
      }),
      route: {
        origin: originId,
        destiny: destinyId,
        restrictionsFound: Boolean(restrictions),
        originAllowedIds: route?.originIds ?? null,
        destinationAllowedIds: route?.destinationIds ?? null,
        allowedIds: route?.ids ?? null,
        // Evidencia de la RUTA (solo datos de agencias del catálogo, sin
        // datos personales): qué ve el portal para estas dos agencias.
        originEntry: agencyEntryEvidence(restrictions, originId),
        destinationEntry: agencyEntryEvidence(restrictions, destinyId),
        // Claves del mapa de restricciones (ids de agencia del catálogo) +
        // forma de la primera entrada: diagnóstico sin datos personales.
        restrictionsKeys: restrictions ? Object.keys(restrictions).slice(0, 60) : null,
        restrictionsCount: restrictions ? Object.keys(restrictions).length : 0,
        restrictionsShape: restrictions
          ? describeShape(
              restrictions[Object.keys(restrictions)[0]] ??
                restrictions,
            )
          : null,
        // Evidencia opcional de agencias concretas (?show=405,417)
        showEntries: show
          ? String(show)
              .split(',')
              .map((value) => Number(value.trim()))
              .filter((value) => Number.isFinite(value))
              .map((value) => ({ agency: value, entry: agencyEntryEvidence(restrictions, value) }))
          : null,
        agenciesWithPackages: restrictions
          ? Object.keys(restrictions).filter((key) => {
              const p = restrictions[key]?.paquetes;
              return (
                (Array.isArray(p?.envia) && p.envia.length > 0) ||
                (Array.isArray(p?.recibe) && p.recibe.length > 0)
              );
            })
          : null,
      },
      products: products.map((p: any) => {
        const limits = parseShalomMeasurements(p.measurements);
        const id = Number(p.id);
        return {
          id,
          title: String(p.title || ''),
          content: p.content ? String(p.content) : undefined,
          measurements: p.measurements,
          limitsCmKg: limits,
          containsPackage: limits ? containsPackage(limits, pkg) : false,
          allowedByRoute: route ? route.ids.includes(id) : null,
          agencyVerdict: agencyCheck
            ? agencyCheck(p, limits)
            : null,
        };
      }),
      selection,
    };
  }

  /**
   * F4 — documento REAL de la courier (PDF) de la guía del pedido: es la URL
   * que guarda la emisión (`shipping_document_url`) resuelta aquí, así el
   * botón «Descargar documento de la courier (PDF)» descarga el documento
   * VERDADERO de la courier sin exponer tokens ni cookies.
   *
   * · Olva → el PDF/data-URI que devolvió la courier (o su URL real).
   * · Shalom → OSE id real + `POST /rotulo/token` → `GET /rotulo/pdf/{ose}?
   *   token=…` (o la URL firmada que devuelva el portal), descargado con la
   *   sesión del servidor.
   * Sin documento real → 404/502 honesto: jamás un PDF inventado.
   */
  @Get('shipments/:orderNumber/courier-document')
  async courierDocument(
    @Param('orderNumber') orderNumber: string,
    @Res() res: Response,
  ): Promise<void> {
    const resolved = await this.resolveCourierDocument(orderNumber);
    if (resolved.ok !== true) {
      throw (resolved as Extract<CourierDocumentResolution, { ok: false }>).error;
    }

    const { plan, guideNumber } = resolved;
    if (plan.kind === 'olva_data') {
      this.serveDocument(res, plan.body, plan.contentType, `olva-${guideNumber}.pdf`);
      return;
    }

    if (plan.kind === 'olva_url') {
      const doc = await this.fetchPublicDocument(plan.url);
      this.logger.log(
        `[OLVA] documento ${guideNumber} → HTTP ${doc.status} ${doc.contentType} ${doc.body.length} bytes`,
      );
      if (doc.status < 200 || doc.status >= 300 || doc.body.length === 0) {
        throw new HttpException(
          `OLVA_DOCUMENT_UNAVAILABLE: la courier no devolvió el documento de ${guideNumber} (HTTP ${doc.status}).`,
          502,
        );
      }
      this.serveDocument(res, doc.body, doc.contentType, `olva-${guideNumber}.pdf`);
      return;
    }

    const doc = await this.shalomHttp.getBinary(plan.target);
    // El token firmado JAMÁS se registra: solo estado, tipo y tamaño.
    this.logger.log(
      `[SHALOM] rótulo OSE ${plan.oseId} (${guideNumber}) → HTTP ${doc.status} ${doc.contentType} ${doc.body.length} bytes`,
    );
    if (doc.status < 200 || doc.status >= 300 || doc.body.length === 0) {
      throw new HttpException(
        `SHALOM_LABEL_UNAVAILABLE: el portal devolvió HTTP ${doc.status} para el rótulo de ${guideNumber} (OSE ${plan.oseId}).`,
        502,
      );
    }
    this.serveDocument(res, doc.body, doc.contentType, `shalom-${guideNumber}.pdf`);
  }

  /**
   * S11 — Read-only courier document status: reports whether the document is
   * available and, if not, why, reusing the exact same resolution logic as the
   * bytes endpoint without downloading label bytes.
   */
  @Get('shipments/:orderNumber/courier-document/status')
  async courierDocumentStatus(
    @Param('orderNumber') orderNumber: string,
  ): Promise<CourierDocumentStatusResponse> {
    const resolved = await this.resolveCourierDocument(orderNumber);
    if (resolved.ok === true) {
      return {
        orderNumber,
        carrier: resolved.carrier,
        guideNumber: resolved.guideNumber,
        available: true,
        reason: 'ok',
      };
    }
    const failed = resolved as Extract<CourierDocumentResolution, { ok: false }>;
    return {
      orderNumber,
      carrier: failed.carrier,
      guideNumber: failed.guideNumber,
      available: false,
      reason: failed.reason,
      message: failed.message,
    };
  }

  /**
   * Single source of truth for courier document availability: returns a
   * download plan (without downloading bytes) or the failure reason alongside
   * the exact error the bytes endpoint must throw.
   */
  private async resolveCourierDocument(orderNumber: string): Promise<CourierDocumentResolution> {
    const fail = (
      carrier: string | null,
      guideNumber: string | null,
      reason: CourierDocumentFailureReason,
      error: unknown,
      message: string,
    ): CourierDocumentResolution => ({
      ok: false,
      carrier,
      guideNumber,
      reason,
      error,
      message,
    });

    let order: any;
    try {
      ({ order } = await findOrderInWindow(this.prisma, orderNumber));
    } catch (err) {
      if (err instanceof NotFoundException) {
        return fail(null, null, 'pedido_no_encontrado', err, 'El pedido no existe.');
      }
      throw err;
    }

    let row: any = null;
    try {
      const rows: any[] = await this.prisma.$queryRaw`
        SELECT shipping_carrier, shipping_guide_number, shipping_ose_id, shipping_document_url
          FROM orders_journal
         WHERE id = ${order.id}::uuid
      `;
      row = rows?.[0] ?? null;
    } catch {
      row = null;
    }

    const guideNumber = String(row?.shipping_guide_number || '').trim();
    const carrier = String(row?.shipping_carrier || '').trim();
    const carrierOrNull = carrier || null;

    if (!guideNumber) {
      return fail(
        carrierOrNull,
        null,
        'sin_guia',
        new BadRequestException(
          `${orderNumber} no tiene guía emitida todavía: no hay documento de courier que descargar.`,
        ),
        'El pedido no tiene guía emitida.',
      );
    }

    const documentUrl = String(row?.shipping_document_url || '').trim();

    // --- Olva: el documento que devolvió la courier en la emisión ----------
    if (carrier === 'olva') {
      if (documentUrl.startsWith('data:')) {
        const comma = documentUrl.indexOf(',');
        const header = comma > 0 ? documentUrl.slice(0, comma) : documentUrl;
        const base64 = comma > 0 ? documentUrl.slice(comma + 1) : '';
        const contentType = /^data:([^;,]+)/.exec(header)?.[1] || 'application/pdf';
        const body = Buffer.from(base64, 'base64');
        if (body.length === 0) {
          return fail(
            carrier,
            guideNumber,
            'documento_no_disponible',
            new NotFoundException(
              `OLVA_DOCUMENT_EMPTY: la courier no devolvió bytes del documento para ${guideNumber}.`,
            ),
            'La courier no devolvió el documento de la guía.',
          );
        }
        return { ok: true, carrier, guideNumber, plan: { kind: 'olva_data', body, contentType } };
      }
      if (/^https?:\/\//i.test(documentUrl)) {
        return { ok: true, carrier, guideNumber, plan: { kind: 'olva_url', url: documentUrl } };
      }
      if (isExplicitCourierDocumentExpiry(undefined, [documentUrl])) {
        return fail(
          carrier,
          guideNumber,
          'documento_expirado',
          new NotFoundException(
            `OLVA_DOCUMENT_UNAVAILABLE: la guía ${guideNumber} no tiene documento persistido de la courier.`,
          ),
          'El documento de la guía expiró.',
        );
      }
      return fail(
        carrier,
        guideNumber,
        'documento_no_disponible',
        new NotFoundException(
          `OLVA_DOCUMENT_UNAVAILABLE: la guía ${guideNumber} no tiene documento persistido de la courier.`,
        ),
        'La guía no tiene documento persistido de la courier.',
      );
    }

    // --- Shalom: OSE id real + rótulo del portal ---------------------------
    if (carrier === 'shalom') {
      try {
        let oseId = Number(String(row?.shipping_ose_id ?? '').trim());
        if (!Number.isFinite(oseId) || oseId <= 0) {
          oseId = (await this.shalomPortal.findOseIdByGuide(guideNumber)) ?? Number.NaN;
          if (Number.isFinite(oseId) && oseId > 0) {
            // Sanidad: se guarda para no repetir la búsqueda (columna es TEXT)
            try {
              await this.prisma.$executeRaw`
                UPDATE orders_journal SET shipping_ose_id = ${String(oseId)} WHERE id = ${order.id}::uuid
              `;
            } catch {
              /* best-effort: el rótulo no depende de esta escritura */
            }
          }
        }
        if (!Number.isFinite(oseId) || oseId <= 0) {
          return fail(
            carrier,
            guideNumber,
            'documento_no_disponible',
            new NotFoundException(
              `SHALOM_OSE_ID_UNAVAILABLE: la guía ${guideNumber} no aparece en los listados del portal ` +
                '(voucher/tracking/history/account/orders) y no tiene OSE id persistido: no se pide ' +
                'un rótulo con un id inventado.',
            ),
            'No se pudo resolver el identificador del envío en el portal.',
          );
        }

        const tokenRes = await this.shalomHttp.post<any>('/rotulo/token', { ose_id: oseId });
        const payload = tokenRes?.data && typeof tokenRes.data === 'object' ? tokenRes.data : {};
        const url = String(payload?.url || tokenRes?.url || '').trim();
        const token = String(payload?.token || (tokenRes as any)?.token || '').trim();
        const target =
          url || (token ? `/rotulo/pdf/${oseId}?token=${encodeURIComponent(token)}` : null);
        if (!target) {
          const expired = isExplicitCourierDocumentExpiry((tokenRes as any)?.status, [
            tokenRes?.message,
            payload?.message,
            payload?.status,
            payload?.estado,
            (tokenRes as any)?.statusText,
          ]);
          return fail(
            carrier,
            guideNumber,
            expired ? 'documento_expirado' : 'documento_no_disponible',
            new NotFoundException(
              `SHALOM_LABEL_TOKEN_UNAVAILABLE: el portal no devolvió token/URL del rótulo para el OSE ${oseId} de la guía ${guideNumber}` +
                (tokenRes?.message ? ` (${tokenRes.message})` : ''),
            ),
            expired
              ? 'El documento de la guía expiró.'
              : 'El portal no entregó el rótulo de la guía.',
          );
        }
        return { ok: true, carrier, guideNumber, plan: { kind: 'shalom', target, oseId } };
      } catch (err) {
        const status =
          typeof err === 'object' && err !== null && 'getStatus' in err && typeof (err as any).getStatus === 'function'
            ? (err as any).getStatus()
            : (err as any)?.status ?? (err as any)?.response?.status;
        const resp = (err as any)?.response;
        const expired = isExplicitCourierDocumentExpiry(status, [
          (err as any)?.message,
          typeof resp === 'string' ? resp : resp?.message,
          resp?.status,
          resp?.estado,
        ]);
        return fail(
          carrier,
          guideNumber,
          expired ? 'documento_expirado' : 'documento_no_disponible',
          err,
          expired
            ? 'El documento de la guía expiró.'
            : 'El portal no entregó el rótulo de la guía.',
        );
      }
    }

    return fail(
      carrierOrNull,
      guideNumber,
      'documento_no_disponible',
      new NotFoundException(
        `No hay documento de courier para ${orderNumber} (courier «${carrier || 'desconocida'}»).`,
      ),
      'No hay documento de courier para este pedido.',
    );
  }

  /** Sirve bytes como documento (usa los magic bytes %PDF si el tipo duda). */
  private serveDocument(
    res: Response,
    body: Buffer,
    contentType: string,
    filename: string,
  ): void {
    const isPdfMagic = body.length > 4 && body.subarray(0, 5).toString('latin1') === '%PDF-';
    const type =
      isPdfMagic && !/pdf/i.test(contentType)
        ? 'application/pdf'
        : contentType || 'application/octet-stream';
    res.status(200);
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(body);
  }

  /** Descarga pública (URL real de la courier) con timeout honesto. */
  private async fetchPublicDocument(url: string): Promise<{
    status: number;
    contentType: string;
    body: Buffer;
  }> {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      return {
        status: r.status,
        contentType: r.headers.get('content-type') || 'application/octet-stream',
        body: Buffer.from(await r.arrayBuffer()),
      };
    } catch {
      return { status: 0, contentType: 'application/octet-stream', body: Buffer.alloc(0) };
    }
  }

  /**
   * HU-007 CA-5 — RETENCIÓN POR CONTRACARGO persistida (columna añadida con
   * SQL plano `fraud_hold`). Acción de OWNER/SUPER_ADMIN/OPERATOR, auditada con quién
   * y cuándo. Mientras el pedido esté retenido NO se emite guía ni se
   * despacha (guards en emit-guide/register-guide/dispatch/emisión).
   */
  @Post('shipments/:id/hold-fraud')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR)
  async holdFraud(
    @Param('id') id: string,
    @Body() body: { reason?: string },
    @CurrentUser() user?: AuthUser,
  ) {
    return this.applyFraudHold(id, true, body?.reason, user);
  }

  /** HU-007 CA-5 — liberación de la retención (OWNER/SUPER_ADMIN/OPERATOR, auditada). */
  @Post('shipments/:id/release-fraud')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR)
  async releaseFraud(@Param('id') id: string, @CurrentUser() user?: AuthUser) {
    return this.applyFraudHold(id, false, undefined, user);
  }

  /** Escribe fraud_hold + quién/cuándo y devuelve lo PERSISTIDO (nunca el eco). */
  private async applyFraudHold(
    id: string,
    held: boolean,
    reason: string | undefined,
    user?: AuthUser,
  ) {
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const rows: any[] = isUuid
      ? await this.prisma.$queryRaw`
          SELECT id, "orderNumber" FROM orders_journal WHERE id = ${id}::uuid
        `
      : await this.prisma.$queryRaw`
          SELECT id, "orderNumber" FROM orders_journal WHERE "orderNumber" = ${id}
        `;
    const order = rows?.[0];
    if (!order) {
      throw new NotFoundException(`${id}: pedido no encontrado.`);
    }

    const actor = String(user?.fullName || user?.role || 'Sistema');
    const cleanReason = held ? String(reason ?? '').trim() || null : null;

    if (held) {
      await this.prisma.$executeRaw`
        UPDATE orders_journal
           SET fraud_hold = TRUE,
               fraud_hold_reason = ${cleanReason},
               fraud_hold_by = ${actor},
               fraud_hold_at = NOW(),
               fraud_hold_released_by = NULL,
               fraud_hold_released_at = NULL,
               "updatedAt" = NOW()
         WHERE id = ${order.id}::uuid
      `;
    } else {
      await this.prisma.$executeRaw`
        UPDATE orders_journal
           SET fraud_hold = FALSE,
               fraud_hold_released_by = ${actor},
               fraud_hold_released_at = NOW(),
               "updatedAt" = NOW()
         WHERE id = ${order.id}::uuid
      `;
    }

    const persistedRows: any[] = await this.prisma.$queryRaw`
      SELECT fraud_hold, fraud_hold_reason, fraud_hold_by, fraud_hold_at,
             fraud_hold_released_by, fraud_hold_released_at
        FROM orders_journal
       WHERE id = ${order.id}::uuid
    `;
    const persisted = persistedRows?.[0] ?? {};

    await this.audit?.write({
      userId: user?.id ?? null,
      actorRole: user?.role || 'Sistema',
      actionCode: held ? 'ORDER_FRAUD_HELD' : 'ORDER_FRAUD_RELEASED',
      targetRef: order.id,
      payloadDiff: {
        orderNumber: order.orderNumber,
 ...(held
          ? {
              reason: cleanReason,
              text: `Retención por contracargo aplicada${cleanReason ? ` — ${cleanReason}` : ''}`,
            }
          : { text: 'Retención por contracargo liberada — el pedido vuelve a su flujo normal' }),
      },
    });

    this.logger.log(
      `[ANTIFRAUDE] ${held ? 'RETENCIÓN' : 'LIBERACIÓN'} de contracargo en ${
        order.orderNumber
      } por ${user?.email || 'sistema'}.`,
    );

    return {
      success: true,
      id: order.id,
      orderNumber: order.orderNumber,
      fraudHold: persisted.fraud_hold === true,
      fraudHoldReason: persisted.fraud_hold_reason ?? null,
      fraudHoldBy: persisted.fraud_hold_by ?? null,
      fraudHoldAt: persisted.fraud_hold_at ?? null,
      fraudHoldReleasedBy: persisted.fraud_hold_released_by ?? null,
      fraudHoldReleasedAt: persisted.fraud_hold_released_at ?? null,
      message: held
        ? 'Pedido en retención por contracargo: no se emite guía ni se despacha hasta liberarlo.'
        : 'Retención por contracargo liberada: el pedido vuelve a su flujo normal.',
    };
  }

  /**
   * T28 — cambio de courier ANTES de emitir la guía (solo envíos pendientes).
   *
   * Antes devolvía `{success:true}` SIN escribir nada: el listado seguía con
   * la courier anterior y el panel fabricated un número de guía nuevo — la
   * divergencia que reportó el usuario con #1731. Ahora:
   *   · persiste `shipping_carrier` en orders_journal (fuente única),
   *   · lo deja auditado en el historial de la venta,
   *   · con guía ya emitida / recojo / courier inválido → 400 honesto:
   *     FUSE jamás cambia la courier de una guía que ya existe.
   */
  @Post('shipments/:id/switch-carrier')
  async switchCarrier(
    @Param('id') id: string,
    @Body() body: { carrier?: 'shalom' | 'olva' },
    @CurrentUser() user?: AuthUser,
  ) {
    const carrier = String(body?.carrier ?? '').trim().toLowerCase();
    if (carrier !== 'shalom' && carrier !== 'olva') {
      throw new BadRequestException("carrier inválido: use 'shalom' u 'olva'.");
    }

    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const rows: any[] = isUuid
      ? await this.prisma.$queryRaw`
          SELECT id, "orderNumber", "documentTypeId", delivery_mode, shipping_carrier, shipping_guide_number
            FROM orders_journal
           WHERE id = ${id}::uuid
        `
      : await this.prisma.$queryRaw`
          SELECT id, "orderNumber", "documentTypeId", delivery_mode, shipping_carrier, shipping_guide_number
            FROM orders_journal
           WHERE "orderNumber" = ${id}
        `;
    const order = rows?.[0];
    if (!order) {
      throw new NotFoundException(`${id}: pedido no encontrado.`);
    }
    if (isOperationalPickup(Number(order.documentTypeId), order.delivery_mode)) {
      throw new BadRequestException(
        `${order.orderNumber} es recojo en tienda: no lleva courier de paquetería.`,
      );
    }
    const currentGuide = String(order.shipping_guide_number ?? '').trim();
    if (currentGuide) {
      throw new BadRequestException(
        `${order.orderNumber} ya tiene la guía ${currentGuide} emitida con ` +
          `${courierDisplayName(order.shipping_carrier)}: FUSE no cambia la courier de una guía existente.`,
      );
    }

    await this.prisma.$executeRaw`
      UPDATE orders_journal
         SET shipping_carrier = ${carrier},
             "updatedAt" = NOW()
       WHERE id = ${order.id}::uuid
    `;

    await this.audit?.write({
      userId: user?.id ?? null,
      actorRole: user?.role || 'Sistema',
      actionCode: 'CARRIER_SWITCHED',
      targetRef: order.id,
      payloadDiff: {
        orderNumber: order.orderNumber,
        carrier,
        previousCarrier: order.shipping_carrier ?? null,
        text: `Courier cambiada a ${courierDisplayName(carrier)} — guía pendiente de emisión`,
      },
    });

    return {
      success: true,
      id: order.id,
      orderNumber: order.orderNumber,
      carrier,
      message: `Transportista cambiado exitosamente a ${courierDisplayName(carrier)}`,
    };
  }

  /**
   * Emisión REAL de guía contra la courier resuelta por la regla T19b
   * (courier persistida del pedido → la que pide `body.carrier` → modalidad
   * real; conflicto → 400). Régimen PREPAGADO (el flete ya lo cobró la
   * tienda; jamás en destino). Devuelve { guideNumber, securityCode/PIN,
   * documentUrl? } de la courier.
   */
  /**
   * Catálogo oficial de distritos/ubigeos de Olva (1876 entradas, cacheado 12h)
   * + sugerencia automática para una ciudad/provincia dada (confirmación humana
   * antifallos antes de emitir guía Olva a domicilio).
   */
  @Get('couriers/olva-ubigeos')
  async getOlvaUbigeos(
    @Query('city') city?: string,
    @Query('province') province?: string,
    @Query('addressCard') addressCard?: string,
  ) {
    const TTL_MS = 12 * 60 * 60 * 1000;
    let raw: any[] = [];
    if (this.olvaUbigeosCache && Date.now() - this.olvaUbigeosCache.at < TTL_MS) {
      raw = this.olvaUbigeosCache.data;
    } else {
      const res = await this.olvaRegistry.ubigeos();
      raw = Array.isArray(res?.data) ? res.data : [];
      if (raw.length > 0) {
        this.olvaUbigeosCache = { at: Date.now(), data: raw };
      }
    }

    const suggested =
      addressCard || city || province
        ? resolveUbigeoFromCatalog(raw, { addressCard, city, province })
        : null;

    const items = raw
      .filter((u: any) => u?.ubigeo_id && u?.district)
      .map((u: any) => ({
        ubigeoId: String(u.ubigeo_id),
        ubigeoCode: String(u.ubigeo_code || ''),
        department: String(u.department || ''),
        province: String(u.province || ''),
        district: String(u.district || ''),
        label: `${u.district} · ${u.province} · ${u.department} (${u.ubigeo_code})`,
      }))
      .sort((a, b) => a.label.localeCompare(b.label, 'es'));

    return {
      total: items.length,
      suggestedUbigeoId: suggested ? String(suggested.ubigeo_id) : null,
      suggestedLabel: suggested
        ? `${suggested.district} · ${suggested.province} · ${suggested.department} (${suggested.ubigeo_code})`
        : null,
      items,
    };
  }

  /**
   * Catálogo oficial de tiendas y agentes Olva (~428 oficinas en todo el Perú,
   * cacheado 12h) para envíos en modalidad Tienda/Agente (`delivery_type: 'O'`).
   */
  @Get('couriers/olva-offices')
  async getOlvaOffices(
    @Query('query') query?: string,
    @Query('ubigeoCode') ubigeoCode?: string,
  ) {
    const TTL_MS = 12 * 60 * 60 * 1000;
    let raw: any[] = [];
    if (this.olvaOfficesCache && Date.now() - this.olvaOfficesCache.at < TTL_MS) {
      raw = this.olvaOfficesCache.data;
    } else {
      const res = await this.olvaRegistry.stores();
      raw = Array.isArray(res?.data) ? res.data : [];
      if (raw.length > 0) {
        this.olvaOfficesCache = { at: Date.now(), data: raw };
      }
    }

    const norm = (value: unknown): string =>
      String(value ?? '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();

    const cleanUbigeo = String(ubigeoCode ?? '').trim();
    const queryTokens = norm(query)
      .split(/\s+/)
      .filter(Boolean);

    const items = raw
      .filter(
        (o: any) =>
          Boolean(String(o?.office_id ?? '').trim()) && o?.pickup_shipment !== false,
      )
      .map((o: any) => {
        const officeId = String(o.office_id).trim();
        const officeCode = String(o.office_code ?? '').trim();
        const name = String(o.office_name ?? '').trim();
        const address = String(o.office_address ?? '').trim();
        const ubigeoId = String(o.ubigeo_id ?? '').trim();
        const officeUbigeoCode = String(o.ubigeo_code ?? '').trim();
        const department = String(o.department ?? '').trim();
        const province = String(o.province ?? '').trim();
        const district = String(o.district ?? '').trim();
        const officeType = String(o.office_type ?? '').trim();
        const location = [district, department].filter(Boolean).join(', ');
        const label = location ? `${name} · ${location}` : name;
        const searchKey = norm(
          [name, address, district, province, department, officeCode, officeUbigeoCode]
            .filter(Boolean)
            .join(' '),
        );
        return {
          officeId,
          officeCode,
          name,
          address,
          ubigeoId,
          ubigeoCode: officeUbigeoCode,
          department,
          province,
          district,
          officeType,
          label,
          searchKey,
        };
      })
      .filter((item) => (!cleanUbigeo ? true : item.ubigeoCode === cleanUbigeo))
      .filter((item) =>
        queryTokens.length === 0
          ? true
          : queryTokens.every((token) => item.searchKey.includes(token)),
      )
      .sort((a, b) => a.label.localeCompare(b.label, 'es'));

    return {
      total: items.length,
      items,
    };
  }

  @Post('shipments/:orderNumber/emit-guide')
  async emitGuideForOrder(
    @Param('orderNumber') orderNumber: string,
    @CurrentUser() user: AuthUser,
    @Body() body?: EmitGuideRequestDto,
  ) {
    return this.emitGuide.execute(orderNumber, user, body?.carrier, {
      ubigeoId: body?.ubigeoId,
      cargoFlag: body?.cargoFlag,
      originAgencyId: body?.originAgencyId,
      destinationAgencyId: body?.destinationAgencyId,
      destinationAddress: body?.destinationAddress,
      shalomClave: body?.shalomClave,
      payAtDestination: body?.payAtDestination,
    });
  }

  /**
   * T29 (S25) — Cambiar la clave manual de 4 dígitos en Shalom Y en FUSE.
   * Valida formato de 4 dígitos, verifica orden/courier Shalom/guía/código,
   * llama primero a `this.shalomPort.updatePickupCode(guideNumber, securityCode, newPin)`
   * y solo si Shalom confirma éxito persiste `shipping_shalom_clave` en `orders_journal`.
   */
  @Post('shipments/:orderNumber/update-shalom-clave')
  async updateShalomClave(
    @Param('orderNumber') orderNumber: string,
    @CurrentUser() user: AuthUser,
    @Body() body: { shalomClave?: string },
  ) {
    const shalomClave = String(body?.shalomClave ?? '').trim();
    if (!/^\d{4}$/.test(shalomClave)) {
      throw new BadRequestException(
        'SHALOM_CLAVE_INVALID: la clave Shalom debe tener exactamente 4 dígitos numéricos.',
      );
    }

    const rows: any[] = await this.prisma.$queryRaw`
      SELECT id, "orderNumber", shipping_carrier, shipping_guide_number, shipping_security_code,
             "customerDniRuc", "customer_phone", "shipping_emitted_at", "delivery_branch_id"
        FROM orders_journal
       WHERE "orderNumber" = ${orderNumber}
          OR "bsaleSerialNumber" = ${orderNumber}
       ORDER BY "createdAt" DESC
       LIMIT 1
    `;
    const order = rows?.[0];
    if (!order) {
      throw new NotFoundException(`Orden ${orderNumber} no encontrada`);
    }

    const carrier = String(order.shipping_carrier ?? '').trim().toLowerCase();
    if (carrier !== 'shalom') {
      throw new BadRequestException(
        `NO_SHALOM_COURIER: la clave solo puede actualizarse para guías Shalom, no ${order.shipping_carrier ?? 'desconocida'}`,
      );
    }

    const guideNumber = String(order.shipping_guide_number ?? '').trim();
    const securityCode = String(order.shipping_security_code ?? '').trim();
    if (!guideNumber || !securityCode) {
      throw new BadRequestException(
        `SHALOM_GUIDE_OR_CODE_MISSING: el pedido ${orderNumber} debe tener número de guía y código Shalom antes de cambiar la clave.`,
      );
    }

    if (typeof this.shalomPort?.updatePickupCode !== 'function') {
      throw new BadGatewayException(
        'SHALOM_PORT_UNAVAILABLE: el adaptador Shalom no soporta actualización de clave.',
      );
    }

    let updated = false;
    try {
      // Contexto de identidad: la courier valida remitente/destinatario,
      // agencias y fecha antes de aceptar la nueva clave (ver flujo real en
      // el adaptador). Lo que no sepamos lo completa el eco del portal.
      const emissionDate = order.shipping_emitted_at
        ? new Date(order.shipping_emitted_at).toISOString().slice(0, 10)
        : null;
      updated = await this.shalomPort.updatePickupCode(guideNumber, securityCode, shalomClave, {
        emissionDate,
        destinatarioDocument: order.customerDniRuc ?? null,
        destinatarioPhone: order.customer_phone ?? null,
        destinationAgencyId: order.delivery_branch_id ?? null,
        remitenteDocument: process.env.FUSE_SENDER_DOCUMENT ?? null,
        remitentePhone: process.env.FUSE_SENDER_PHONE ?? null,
      });
    } catch (err: any) {
      throw new BadGatewayException(
        `SHALOM_CLAVE_UPDATE_FAILED: error comunicando con Shalom (${err?.message || err}); no se modificó la base de datos.`,
      );
    }

    if (!updated) {
      if (!isValidShalomPin(shalomClave)) {
        throw new BadRequestException(
          `SHALOM_CLAVE_INVALID: la clave «${shalomClave}» no cumple la regla de Shalom (4 dígitos, no todos iguales, no consecutivos, no año 1900-2100).`,
        );
      }
      throw new BadGatewayException(
        `SHALOM_CLAVE_UPDATE_FAILED: Shalom no confirmó el cambio de clave para la guía ${guideNumber}; no se modificó la base de datos.`,
      );
    }

    await this.prisma.$executeRaw`
      UPDATE orders_journal
         SET shipping_shalom_clave = ${shalomClave}
       WHERE id = ${order.id}::uuid
    `;

    await this.audit?.write({
      userId: user?.id ?? null,
      actorRole: user?.role || 'Sistema',
      actionCode: 'SHALOM_CLAVE_UPDATED',
      targetRef: order.id,
      payloadDiff: {
        orderNumber,
        guideNumber,
        carrier: 'shalom',
      },
    });

    return {
      success: true,
      guideNumber,
      carrier: 'shalom',
      shalomClave,
      message: 'Clave Shalom actualizada exitosamente en Shalom y FUSE',
    };
  }

  /**
   * Fallback honesto: el operador registra la guía y el PIN que le devolvió
   * el portal de la courier cuando la API no permite emitir (p. ej. CAPTCHA).
   * Queda auditada como GUIDE_REGISTERED_MANUALLY.
   */
  @Post('shipments/:orderNumber/register-guide')
  async registerGuideForOrder(
    @Param('orderNumber') orderNumber: string,
    @Body() body: RegisterGuideDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.registerGuide.execute(orderNumber, body, user);
  }

  /**
   * S8 (T8a) — Datos saneados del pedido para autocompletar el registro de
   * envío en registrodeenvios.olvacourier.com desde la extensión `fuse-x-olva`
   * (SEDE LIMA / Independencia).
   */
  @Get('shipments/:orderNumber/olva-prefill')
  async getOlvaPrefill(@Param('orderNumber') orderNumber: string) {
    const { order } = await findOrderInWindow(this.prisma, orderNumber);

    const { identity } = resolveSenderIdentity();
    const senderFromEnv = Boolean(identity);
    const senderDocumentNumber = (identity?.document || '20611213388').trim();
    const senderFirstNames = (identity?.name || 'FUSE APPAREL S.A.C.').trim();
    const senderPhone = (identity?.phone || '997556605').trim();
    const senderDocumentType = /^\d{8}$/.test(senderDocumentNumber) ? 'DNI' : 'RUC';

    let extraRow: any = null;
    try {
      if (typeof (this.prisma as any)?.$queryRaw === 'function') {
        const rows: any[] = await this.prisma.$queryRaw`
          SELECT shipping_guide_number, customer_address, customer_district, customer_province, customer_phone, quote_bulto,
                 delivery_mode, delivery_branch_id, delivery_branch_name, delivery_branch_address, shipping_security_code
            FROM orders_journal
           WHERE id = ${order.id}::uuid
        `;
        extraRow = rows?.[0] ?? null;
      }
    } catch {
      extraRow = null;
    }

    let deliveryDetails: EmissionDeliveryDetails | null = null;
    if (this.emissionDetailsProvider) {
      try {
        deliveryDetails = await this.emissionDetailsProvider.getDetails({
          id: order.id,
          orderNumber: order.orderNumber,
          customerName: order.customerName ?? '',
          customerDniRuc: order.customerDniRuc ?? '',
        });
      } catch (err: any) {
        this.logger.warn(
          `[OLVA_PREFILL] detalles Shopify no disponibles para ${order.orderNumber}: ${err?.message ?? err}`,
        );
        deliveryDetails = null;
      }
    }

    const receiverDocClean = String(order.customerDniRuc ?? '').replace(/\D/g, '');
    const receiverDocumentType =
      receiverDocClean.length === 11
        ? 'RUC'
        : receiverDocClean.length === 8 || receiverDocClean.length === 0
          ? 'DNI'
          : 'CE';
    const fullName = String(order.customerName ?? '').trim();
    const nameParts = fullName.split(/\s+/).filter(Boolean);
    let receiverFirstNames = fullName;
    let receiverLastName = '';
    if (nameParts.length === 2) {
      receiverFirstNames = nameParts[0];
      receiverLastName = nameParts[1];
    } else if (nameParts.length >= 3) {
      receiverFirstNames = nameParts.slice(0, -2).join(' ');
      receiverLastName = nameParts.slice(-2).join(' ');
    }

    const rawPhone = String(
      extraRow?.customer_phone || order.customerPhone || deliveryDetails?.receiverPhone || '',
    ).trim();
    // Shalom espera teléfono sin prefijo +51 (solo 9 dígitos)
    const receiverPhone = rawPhone.replace(/^\+51\s*/, '');
    const destinationAddress = String(
      extraRow?.customer_address || order.customerAddress || deliveryDetails?.street || '',
    ).trim();
    const destinationReference = String(deliveryDetails?.reference ?? '').trim();
    const destinationDistrict = String(
      extraRow?.customer_district || order.customerDistrict || deliveryDetails?.city || '',
    ).trim();
    const destinationProvince = String(
      extraRow?.customer_province || (order as any).customerProvince || deliveryDetails?.province || '',
    ).trim();

    const rawBulto = String(extraRow?.quote_bulto ?? order.quoteBulto ?? '').trim();
    const rawDeclared = Number(order.grossTotalPen ?? order.totalAmount ?? 0);
    const declaredValuePen =
      Number.isFinite(rawDeclared) && rawDeclared > 0
        ? Math.round(rawDeclared * 100) / 100
        : 0;

    const rawExistingGuide = String(
      order.shippingGuideNumber ?? extraRow?.shipping_guide_number ?? '',
    ).trim();
    const existingGuideNumber = rawExistingGuide || null;

    const deliveryType: 'O' | 'D' =
      extraRow?.delivery_mode === 'courier_branch' ? 'O' : 'D';
    const officeId = String(extraRow?.delivery_branch_id ?? '').trim() || null;
    const officeName = String(extraRow?.delivery_branch_name ?? '').trim() || null;
    const officeAddress = String(extraRow?.delivery_branch_address ?? '').trim() || null;
    const includeOffice = deliveryType === 'O' || Boolean(officeId);
    const rawSecurityCode = String(extraRow?.shipping_security_code ?? '').trim();
    const pickupPin =
      deliveryType === 'O' && /^\d{4}$/.test(rawSecurityCode) ? rawSecurityCode : null;

    return {
      success: true,
      orderId: order.id,
      orderNumber: order.orderNumber,
      salesId: order.salesId ?? null,
      senderFromEnv,
      sender: {
        documentType: senderDocumentType,
        documentNumber: senderDocumentNumber,
        firstNames: senderFirstNames,
        phone: senderPhone,
      },
      origin: {
        headquarterId: '43',
        headquarterName: 'SEDE LIMA',
        ubigeoCode: '150112',
        ubigeoId: '1403',
        label: 'OLVA LIMA (Independencia)',
      },
      receiver: {
        documentType: receiverDocumentType,
        documentNumber: receiverDocClean,
        firstNames: receiverFirstNames,
        lastName: receiverLastName,
        phone: receiverPhone,
      },
      destination: {
        address: destinationAddress,
        reference: destinationReference,
        district: destinationDistrict,
        province: destinationProvince,
        deliveryType,
        ...(includeOffice ? { officeId, officeName, officeAddress } : {}),
      },
      ...(pickupPin ? { pickupPin } : {}),
      package: {
        bulto: rawBulto || null,
        declaredValuePen,
        articleId: 227,
      },
      alreadyEmitted: Boolean(existingGuideNumber),
      existingGuideNumber,
    };
  }

  /**
   * S8 (T8a) — Adjunta guía Olva y rótulo PDF capturados post-pago desde la
   * extensión Chrome `fuse-x-olva`.
   */
  @Post('shipments/:orderNumber/attach-olva-guide')
  @HttpCode(HttpStatus.OK)
  async attachOlvaGuideFromExtension(
    @Param('orderNumber') orderNumber: string,
    @Body()
    body: {
      guideNumber: string;
      costPen?: number | null;
      pdfBase64?: string | null;
      filename?: string | null;
      presaleId?: string | number | null;
      originLabel?: string | null;
      /** Destinatario real del carrito Olva (lo aporta la extensión). */
      receiverPhone?: string | null;
      receiverDocument?: string | null;
      receiverName?: string | null;
      /** PIN de recojo (4 dígitos) y metadatos de oficina cuando deliveryType === 'O'. */
      pickupPin?: string | null;
      deliveryType?: 'D' | 'O' | null;
      officeId?: string | null;
      officeName?: string | null;
      officeAddress?: string | null;
    },
    @CurrentUser() user?: AuthUser,
  ) {
    const cleanGuide =
      typeof body?.guideNumber === 'string' ? body.guideNumber.trim() : '';
    if (!cleanGuide) {
      throw new BadRequestException(
        'guideNumber es obligatorio y debe ser un texto no vacío.',
      );
    }

    const { order } = await findOrderInWindow(this.prisma, orderNumber);

    let documentUrl: string | null = null;
    if (typeof body?.pdfBase64 === 'string' && body.pdfBase64.trim()) {
      const cleanBase64 = body.pdfBase64
        .trim()
        .replace(/^data:application\/pdf;base64,/i, '')
        .trim();
      if (cleanBase64) {
        documentUrl = `data:application/pdf;base64,${cleanBase64}`;
      }
    }

    const parsedCostPen =
      typeof body?.costPen === 'number' &&
      Number.isFinite(body.costPen) &&
      body.costPen > 0
        ? body.costPen
        : null;

    const cleanOriginLabel =
      typeof body?.originLabel === 'string' && body.originLabel.trim()
        ? body.originLabel.trim()
        : 'OLVA LIMA (Independencia)';

    const rawPickupPin = String(body?.pickupPin ?? '').trim();
    const cleanPin = /^\d{4}$/.test(rawPickupPin) ? rawPickupPin : null;
    const cleanOfficeId = String(body?.officeId ?? '').trim();
    const cleanOfficeName = String(body?.officeName ?? '').trim();
    const cleanOfficeAddress = String(body?.officeAddress ?? '').trim();
    const isStoreBranch = body?.deliveryType === 'O' && Boolean(cleanOfficeId);

    // --- Destinatario real del carrito Olva vs. pedido activo ---------------
    // La extensión pega la guía en el pedido que esté ACTIVO en FUSE; si el
    // operador estaba registrando a otro cliente, el rótulo caía en el pedido
    // equivocado (incidente 21/12: rótulo de Patrick sobre #1772).
    // Regla: jamás se pierde el PDF. Se rutea al pedido que corresponde, o si
    // no hay coincidencia única, va a la bandeja `olva_label_staging`.
    const digitsOnly = (value: unknown): string => String(value ?? '').replace(/\D/g, '');
    const last9 = (value: string): string => value.slice(-9);
    const receiverPhone = digitsOnly(body?.receiverPhone);
    const receiverDocument = digitsOnly(body?.receiverDocument);
    const receiverName =
      typeof body?.receiverName === 'string' ? body.receiverName.trim() : '';
    const activePhone = digitsOnly((order as any).customer_phone);
    const activeDocument = digitsOnly((order as any).customerDniRuc);
    const phoneMismatch =
      receiverPhone.length >= 8 && activePhone.length >= 8 && last9(receiverPhone) !== last9(activePhone);
    const docMismatch =
      receiverDocument.length >= 6 && activeDocument.length >= 6 && receiverDocument !== activeDocument;

    let targetOrder: { id: string; orderNumber: string } = order;
    let redirectedFrom: string | null = null;
    let staged = false;

    if (phoneMismatch || docMismatch) {
      const candidates: Array<{ id: string; orderNumber: string }> =
        receiverPhone.length >= 8
          ? ((await this.prisma.$queryRaw`
              SELECT id, "orderNumber" FROM orders_journal
               WHERE id <> ${order.id}::uuid
                 AND shipping_guide_number IS NULL
                 AND state <> 'FAILED'
                 AND right(regexp_replace(COALESCE("customer_phone", ''), '[^0-9]', '', 'g'), 9) = ${last9(receiverPhone)}
               ORDER BY "createdAt" DESC
               LIMIT 5`) as any[])
          : [];

      if (candidates.length === 1) {
        targetOrder = candidates[0];
        redirectedFrom = order.orderNumber;
      } else if (documentUrl) {
        // Sin coincidencia única: el PDF se guarda para asignarlo después.
        staged = true;
        await this.prisma.$executeRaw`
          INSERT INTO olva_label_staging
            (guide_number, order_hint, receiver_document, receiver_phone, receiver_name,
             cost_pen, filename, document_url)
          VALUES (${cleanGuide}, ${order.orderNumber}, ${receiverDocument || null},
                  ${receiverPhone || null}, ${receiverName || null},
                  ${parsedCostPen !== null ? parsedCostPen.toFixed(2) : null},
                  ${typeof body?.filename === 'string' ? body.filename : null},
                  ${documentUrl})`;
      } else {
        throw new BadRequestException(
          `OLVA_LABEL_RECIPIENT_MISMATCH: el destinatario del rótulo no corresponde al pedido ${orderNumber}. ` +
            'No se adjuntó nada; vuelve a intentarlo cuando llegue el PDF para guardarlo sin asignar.',
        );
      }
    }

    if (!staged) {
      await persistGuideRecord(this.prisma, {
        orderId: targetOrder.id,
        carrier: 'olva',
        guideNumber: cleanGuide,
        securityCode: cleanPin,
        documentUrl,
        source: 'olva_extension' as any,
        oseId: null,
      });

      if (isStoreBranch) {
        await this.prisma.$executeRaw`
          UPDATE orders_journal
             SET shipping_security_code = COALESCE(${cleanPin}, shipping_security_code),
                 delivery_mode = 'courier_branch',
                 delivery_courier = 'olva',
                 delivery_branch_id = ${cleanOfficeId},
                 delivery_branch_name = ${cleanOfficeName || null},
                 delivery_branch_address = ${cleanOfficeAddress || null}
           WHERE id = ${targetOrder.id}::uuid
        `;
      } else if (cleanPin !== null) {
        await this.prisma.$executeRaw`
          UPDATE orders_journal
             SET shipping_security_code = COALESCE(${cleanPin}, shipping_security_code)
           WHERE id = ${targetOrder.id}::uuid
        `;
      }

      if (parsedCostPen !== null) {
        try {
          await this.prisma.$executeRaw`
            UPDATE orders_journal
               SET quote_tariff_pen = ${parsedCostPen.toFixed(2)}
             WHERE id = ${targetOrder.id}::uuid
               AND (quote_tariff_pen IS NULL OR TRIM(quote_tariff_pen) = '')
          `;
        } catch {
          // best-effort: no bloquear la captura de guía si falla la tarifa
        }
      }
    }

    await this.audit?.write({
      userId: user?.id ?? null,
      actorRole: user?.role || 'Sistema',
      actionCode: staged ? 'OLVA_LABEL_STAGED' : 'OLVA_GUIDE_ATTACHED_FROM_EXTENSION',
      targetRef: staged ? order.id : targetOrder.id,
      payloadDiff: {
        orderNumber: staged ? order.orderNumber : targetOrder.orderNumber,
        guideNumber: cleanGuide,
        costPen: parsedCostPen,
        hasPdf: Boolean(documentUrl),
        ...(!staged ? { hasPickupPin: Boolean(cleanPin) } : {}),
        originLabel: cleanOriginLabel,
        ...(redirectedFrom ? { redirectedFrom } : {}),
        ...(staged
          ? { staged: true, receiver: receiverName || receiverDocument || receiverPhone }
          : {}),
      },
    });

    return {
      success: true,
      carrier: 'olva',
      orderId: staged ? order.id : targetOrder.id,
      orderNumber: staged ? null : targetOrder.orderNumber,
      guideNumber: cleanGuide,
      hasPdf: Boolean(documentUrl),
      pickupPin: cleanPin,
      ...(redirectedFrom ? { redirected: true, redirectedFrom } : {}),
      ...(staged
        ? {
            staged: true,
            message:
              'Rótulo guardado en la bandeja de rótulos sin asignar: el destinatario no coincide con ningún pedido abierto.',
          }
        : {}),
    };
  }

  /**
   * S35-API — Persiste un snapshot real de seguimiento Olva enviado desde la
   * extensión residencial `FUSE × Olva` cuando la VPS sufre bloqueo WAF (202 sgcaptcha).
   */
  @Post('shipments/:orderNumber/olva-tracking-snapshot')
  @HttpCode(HttpStatus.OK)
  async saveOlvaTrackingSnapshot(
    @Param('orderNumber') orderNumber: string,
    @Body()
    body: {
      rawPayload?: unknown;
      trackingNumber?: string;
      status?: string | null;
      statusLabel?: string | null;
      estimatedDelivery?: string | null;
      events?: Array<{
        at?: string | null;
        timestamp?: string | null;
        description?: string;
        location?: string | null;
      }>;
    },
    @CurrentUser() user?: AuthUser,
  ) {
    const { order } = await findOrderInWindow(this.prisma, orderNumber);

    let guideRow: any = null;
    try {
      const rows: any[] = await this.prisma.$queryRaw`
        SELECT shipping_guide_number, shipping_carrier
          FROM orders_journal
         WHERE id = ${order.id}::uuid
      `;
      guideRow = rows?.[0] ?? null;
    } catch {
      guideRow = null;
    }

    const guideSeed = String(body?.trackingNumber || guideRow?.shipping_guide_number || '').trim();
    const parsed = parseRemitoAnio(guideSeed);
    const formattedGuide = parsed.formattedCode || guideSeed;

    let trackingNumber = formattedGuide;
    let status: string | null = null;
    let statusLabel: string | null = null;
    let estimatedDelivery: string | null = null;
    let events: Array<{ at: string | null; description: string; location: string | null }> = [];

    if (body?.rawPayload !== undefined && body?.rawPayload !== null) {
      const normalized = normalizeOlvaTracking(
        body.rawPayload,
        formattedGuide,
        parsed.remito,
        parsed.anio.slice(-2),
      );
      if (!normalized) {
        throw new BadRequestException(
          'OLVA_TRACKING_SNAPSHOT_INVALID: el payload de Olva no contiene estado ni eventos reales.',
        );
      }
      trackingNumber = normalized.tracking_number || formattedGuide;
      status = normalized.status ?? normalized.status_raw ?? null;
      const statusKey = String(status || '').toLowerCase();
      statusLabel =
        TRACKING_STATUS_LABELS[statusKey] || normalized.status || normalized.status_raw || null;
      estimatedDelivery = normalized.estimated_delivery ?? null;
      events = normalized.events
        .map((e) => ({
          at: typeof e.timestamp === 'string' ? e.timestamp : null,
          description: String(e.description || '').trim(),
          location: typeof e.location === 'string' && e.location ? e.location : null,
        }))
        .filter((e) => e.description);
    } else {
      status = body?.status ? String(body.status).trim() : null;
      statusLabel = body?.statusLabel ? String(body.statusLabel).trim() : status;
      estimatedDelivery =
        typeof body?.estimatedDelivery === 'string' ? body.estimatedDelivery : null;
      events = (Array.isArray(body?.events) ? body.events : [])
        .map((e) => ({
          at:
            typeof e?.at === 'string'
              ? e.at
              : typeof e?.timestamp === 'string'
                ? e.timestamp
                : null,
          description: String(e?.description ?? '').trim(),
          location: typeof e?.location === 'string' && e.location.trim() ? e.location.trim() : null,
        }))
        .filter((e) => e.description);
      if (events.length === 0 && !status && !statusLabel) {
        throw new BadRequestException(
          'OLVA_TRACKING_SNAPSHOT_INVALID: debe enviar rawPayload válido o status/events reales.',
        );
      }
    }

    const syncedAt = new Date().toISOString();
    const snapshot = {
      trackingNumber,
      status,
      statusLabel,
      estimatedDelivery,
      events,
      source: 'fuse_x_olva_extension',
      syncedAt,
    };

    await this.prisma.$executeRaw`
      UPDATE orders_journal
         SET shipping_tracking_snapshot = ${JSON.stringify(snapshot)}::jsonb,
             "updatedAt" = NOW()
       WHERE id = ${order.id}::uuid
    `;

    await this.audit?.write({
      userId: user?.id ?? null,
      actorRole: user?.role || 'Sistema',
      actionCode: 'OLVA_TRACKING_SNAPSHOT_SAVED',
      targetRef: order.id,
      payloadDiff: {
        orderNumber: order.orderNumber ?? orderNumber,
        trackingNumber,
        status,
        eventsCount: events.length,
        source: 'fuse_x_olva_extension',
      },
    });

    return {
      ok: true,
      orderNumber: order.orderNumber ?? orderNumber,
      trackingNumber,
      status,
      eventsCount: events.length,
      syncedAt,
    };
  }

  /**
   * T8 (S13) — Carga de evidencia de entrega para recojo en tienda.
   * Multipart campo `files`: máx 3 archivos por pedido, 5 MB c/u, solo image/*
   * validado por magic bytes. Persiste en $EVIDENCE_DIR/{orderId}/{sha256}.ext
   * y registra metadata en delivery_evidence.
   */
  @Post('shipments/:orderNumber/evidence')
  async uploadEvidence(
    @Param('orderNumber') orderNumber: string,
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
  ) {
    const { order } = await findOrderInWindow(this.prisma, orderNumber);
    await this.ensureEvidenceTable();

    const parsedFiles = await parseMultipartFiles(req as any);
    const files = parsedFiles.filter((f) => f.fieldName === 'files');
    if (files.length === 0) {
      throw new BadRequestException(
        'EVIDENCE_REQUIRED: debe adjuntar al menos un archivo en el campo "files".',
      );
    }
    if (files.length > EVIDENCE_MAX_FILES) {
      throw new BadRequestException(
        `Máximo ${EVIDENCE_MAX_FILES} archivos de evidencia por pedido.`,
      );
    }

    const existingCount = await this.prisma.deliveryEvidence.count({
      where: { orderId: order.id, deletedAt: null },
    });
    if (existingCount + files.length > EVIDENCE_MAX_FILES) {
      throw new BadRequestException(
        `Máximo ${EVIDENCE_MAX_FILES} archivos de evidencia por pedido (actuales: ${existingCount}).`,
      );
    }

    const validated = files.map((file) => {
      if (file.data.length === 0) {
        throw new BadRequestException(`El archivo "${file.fileName}" está vacío.`);
      }
      if (file.data.length > EVIDENCE_MAX_BYTES) {
        throw new BadRequestException(
          `El archivo "${file.fileName}" supera el tamaño máximo de 5 MB.`,
        );
      }
      if (!file.contentType.startsWith('image/')) {
        throw new BadRequestException(
          `Tipo de archivo no permitido (${file.contentType}): solo se aceptan imágenes.`,
        );
      }
      const detected = detectImageMagicBytes(file.data);
      if (!detected) {
        throw new BadRequestException(
          `El contenido binario de "${file.fileName}" no corresponde a una imagen válida (JPEG, PNG, WEBP o GIF).`,
        );
      }
      const sha256 = computeSha256Hex(file.data);
      const storageKey = `${order.id}/${sha256}.${detected.ext}`;
      return {
        fileName: file.fileName,
        mimeType: detected.mimeType,
        sizeBytes: file.data.length,
        sha256,
        storageKey,
        data: file.data,
      };
    });

    const storage = this.getEvidenceStorage();
    const writtenKeys: string[] = [];
    try {
      for (const item of validated) {
        await storage.put(item.storageKey, item.data, item.mimeType);
        writtenKeys.push(item.storageKey);
      }
    } catch (err: any) {
      for (const key of writtenKeys) {
        await storage.delete(key).catch(() => undefined);
      }
      this.logger.error(
        `[EVIDENCE] fallo escribiendo en storage para ${order.orderNumber}: ${err?.message || err}`,
      );
      throw new ServiceUnavailableException(
        'EVIDENCE_STORAGE_UNAVAILABLE: el almacenamiento de evidencias no está disponible.',
      );
    }

    const uploadedBy = user?.id || user?.email || 'sistema';
    const uploaded: Array<{ fileId: string; fileName: string; size: number }> = [];
    for (const item of validated) {
      const created = await this.prisma.deliveryEvidence.create({
        data: {
          orderId: order.id,
          fileName: item.fileName,
          mimeType: item.mimeType,
          sizeBytes: item.sizeBytes,
          sha256: item.sha256,
          storageKey: item.storageKey,
          uploadedBy,
        },
      });
      uploaded.push({
        fileId: created.id,
        fileName: created.fileName,
        size: created.sizeBytes,
      });
    }

    if (this.audit) {
      await this.audit.write({
        userId: user?.id ?? null,
        actorRole: user?.role || 'Sistema',
        actionCode: 'DELIVERY_EVIDENCE_UPLOADED',
        targetRef: order.id,
        payloadDiff: {
          orderNumber: order.orderNumber,
          files: uploaded,
        },
      });
    }

    return { uploaded };
  }

  /**
   * T8 (S13) — Lista evidencias de entrega persistidas para un pedido.
   */
  @Get('shipments/:orderNumber/evidence')
  async listEvidence(@Param('orderNumber') orderNumber: string) {
    const { order } = await findOrderInWindow(this.prisma, orderNumber);
    await this.ensureEvidenceTable();

    const rows = await this.prisma.deliveryEvidence.findMany({
      where: { orderId: order.id, deletedAt: null },
      orderBy: { uploadedAt: 'desc' },
    });

    return {
      items: rows.map((r) => ({
        fileId: r.id,
        fileName: r.fileName,
        mimeType: r.mimeType,
        size: r.sizeBytes,
        uploadedAt: r.uploadedAt.toISOString(),
        uploadedBy: r.uploadedBy,
      })),
    };
  }

  /**
   * T8 (S13) — Descarga autenticada de evidencia validando pertenencia al pedido.
   */
  @Get('shipments/:orderNumber/evidence/:fileId')
  async downloadEvidence(
    @Param('orderNumber') orderNumber: string,
    @Param('fileId') fileId: string,
    @Res() res: Response,
  ): Promise<void> {
    const { order } = await findOrderInWindow(this.prisma, orderNumber);
    await this.ensureEvidenceTable();

    const record = await this.prisma.deliveryEvidence.findFirst({
      where: {
        id: fileId,
        orderId: order.id,
        deletedAt: null,
      },
    });

    if (!record) {
      throw new NotFoundException('Evidencia no encontrada para este pedido.');
    }

    const storage = this.getEvidenceStorage();
    let bytes: Buffer | null = null;
    try {
      bytes = await storage.get(record.storageKey);
    } catch (err: any) {
      this.logger.error(
        `[EVIDENCE] fallo leyendo storage ${record.storageKey}: ${err?.message || err}`,
      );
      throw new ServiceUnavailableException(
        'EVIDENCE_STORAGE_UNAVAILABLE: el almacenamiento de evidencias no está disponible.',
      );
    }

    if (!bytes) {
      throw new NotFoundException('El archivo de evidencia no se encuentra en el almacenamiento.');
    }

    this.serveDocument(res, bytes, record.mimeType, record.fileName);
  }

  /**
   * Importación manual de la sesión Shalom (ruta «SI» del usuario — cero
   * inversión para desbloquear la emisión de guías): el operador inicia
   * sesión a mano en pro.shalom.pe (resuelve el CAPTCHA como humano), copia
   * el encabezado Cookie del navegador y lo pega aquí. Se guarda en
   * courier_sessions, se inyecta en el cliente y se valida con el probe real.
   * El valor de la cookie NUNCA se registra en logs ni en la auditoría.
   */
  @Post('couriers/shalom-session')
  @HttpCode(HttpStatus.OK)
  async importShalomSession(
    @Body() body: { cookie?: string },
    @CurrentUser() user: AuthUser,
  ) {
    return this.shalomSessions.importSession(body?.cookie, user);
  }

  /**
   * Verificación de credenciales con una llamada inocua autenticada por
   * courier (estado HTTP exacto): Shalom GET /auth/me · Olva POST /v1/token
   * (registro oficial) y login de extranet con OLVA_USER/OLVA_PASSWORD.
   * El bloque shalom incluye manualSession {importedAt, valid} de la ruta manual.
   */
  @Get('couriers/session')
  async couriersSession() {
    const [shalom, registryToken, extranet] = await Promise.all([
      this.shalomHttp.probeSession(),
      this.olvaRegistry.probeToken(),
      this.olvaRegistry.probeExtranet(),
    ]);
    const manualSession = await this.shalomSessions.getManualInfo(shalom.ok);
    const shopifyConfigured = Boolean(
      process.env.SHOPIFY_SHOP_DOMAIN &&
        (process.env.SHOPIFY_ADMIN_TOKEN ||
          (process.env.SHOPIFY_CLIENT_ID && process.env.SHOPIFY_CLIENT_SECRET)),
    );
    return {
      shalom: { ...shalom, manualSession },
      olva: { registryToken, extranet },
      shopify: { configured: shopifyConfigured },
    };
  }
}


function agencyEntryEvidence(
  restrictions: Record<string, any> | null,
  agencyId: number,
): Record<string, unknown> | null {
  if (!restrictions) return null;
  const entry = restrictions[String(Number(agencyId))];
  if (!entry || typeof entry !== 'object') return { present: false };
  const listish = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map((v) => (v && typeof v === 'object' ? { keys: Object.keys(v) } : v))
      : value && typeof value === 'object'
        ? describeShape(value)
        : value ?? null;
  return {
    present: true,
    enviaNombre: entry?.envia?.nombre ?? null,
    recibeNombre: entry?.recibe?.nombre ?? null,
    paquetesEnvia: listish(entry?.paquetes?.envia),
    paquetesRecibe: listish(entry?.paquetes?.recibe),
    desdeHasta: { envia: entry?.envia ?? null, recibe: entry?.recibe ?? null },
    dimensiones: entry?.dimensiones ?? null,
    shape: describeShape(entry),
  };
}

function parsePersistedOlvaSnapshot(raw: unknown): {
  trackingNumber: string | null;
  status: string | null;
  statusLabel: string | null;
  estimatedDelivery: string | null;
  events: Array<{ at: string | null; description: string; location: string | null }>;
  source: string;
  syncedAt: string | null;
} | null {
  if (!raw) return null;
  let obj: any = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const events = (Array.isArray(obj.events) ? obj.events : [])
    .map((e: any) => ({
      at:
        typeof e?.at === 'string'
          ? e.at
          : typeof e?.timestamp === 'string'
            ? e.timestamp
            : null,
      description: String(e?.description ?? '').trim(),
      location: typeof e?.location === 'string' && e.location.trim() ? e.location.trim() : null,
    }))
    .filter((e: any) => e.description);
  const status = typeof obj.status === 'string' && obj.status.trim() ? obj.status.trim() : null;
  const statusLabel =
    typeof obj.statusLabel === 'string' && obj.statusLabel.trim()
      ? obj.statusLabel.trim()
      : status;
  if (events.length === 0 && !status && !statusLabel) return null;
  return {
    trackingNumber:
      typeof obj.trackingNumber === 'string' && obj.trackingNumber.trim()
        ? obj.trackingNumber.trim()
        : null,
    status,
    statusLabel,
    estimatedDelivery:
      typeof obj.estimatedDelivery === 'string' ? obj.estimatedDelivery : null,
    events,
    source:
      typeof obj.source === 'string' && obj.source.trim()
        ? obj.source.trim()
        : 'fuse_x_olva_extension',
    syncedAt: typeof obj.syncedAt === 'string' ? obj.syncedAt : null,
  };
}
