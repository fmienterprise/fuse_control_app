import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ShalomCustomerIdentity,
  ShippingAgency,
  CreateShipmentInput,
  CreateShipmentResult,
} from '../../ports/shipping.port';
import {
  OlvaPaymentModality,
  OlvaRegistryOrigin,
  OlvaRegistryPort,
} from './olva-registry.client';
import {
  resolveSenderIdentity,
  senderConfigErrorMessage,
} from '../../config/fuse-sender-identity';
import {
  OLVA_RECEIVER_PHONE_INVALID,
  normalizeOlvaMobilePhone,
} from './olva-phone';

/**
 * Enmascara un documento para poder mencionarlo en un log SIN exponer PII:
 * el log conserva la trazabilidad (últimos 2 dígitos) sin el dato completo.
 */
function maskDocument(value: string): string {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length >= 2 ? `***${digits.slice(-2)}` : '***';
}

export interface OlvaCreateShipmentResult extends CreateShipmentResult {
  /** PDF del rótulo/voucher en data-URI (o URL si la courier lo devuelve como enlace) */
  documentUrl?: string;
  /** Sede Olva de origen usada en la emisión (trazabilidad interna del registro) */
  originHeadquarterId?: string;
  /** Etiqueta de origen visible en FUSE Control (siempre OLVA LIMA (Independencia) para el origen por defecto, jamás LURIN) */
  originLabel?: string;
  /** Modalidad de pago usada — siempre PREPAGADA (STORE/ONLINE), jamás DESTINATION */
  paymentModality?: OlvaPaymentModality;
  /** Costo del flete calculado por la courier (S/) */
  freightPen?: number;
}

/**
 * Detalles extendidos de emisión que el puerto canónico no modela
 * (dirección real del destinatario, sede de origen, modalidad de pago…).
 */
export interface OlvaEmissionDetails {
  /**
   * El remitente NO se pasa por aquí: identidad REAL SOLO desde FUSE_SENDER_*
   * (ver shared/config/fuse-sender-identity) — nunca un nombre/RUC/teléfono
   * de relleno.
   */
  destination?: {
    ubigeoId?: string; // si falta, se resuelve vía geocodificación del registro
    street: string;
    reference: string;
    addressCard?: string;
    latitude?: number;
    longitude?: number;
    deliveryType?: 'D' | 'O';
    cargoFlag?: string;
    polygon?: string;
    officeId?: string;
    /** T28 — distrito/provincia REALES de la orden: con ellos el registro
     *  resuelve el ubigeo desde su catálogo cuando la geocodificación no
     *  lo devuelve (nunca se inventa un destino). */
    city?: string;
    province?: string;
  };
  originHeadquarter?: OlvaRegistryOrigin;
  /** PREPAGADO por defecto. DESTINATION está prohibido por regla FUSE. */
  paymentModality?: OlvaPaymentModality;
  /** Teléfono del destinatario si el emisor lo conoce (no está en el puerto canónico) */
  receiverPhone?: string;
  articleId?: number;
  weightKg?: number;
  dimensionsCm?: { width: number; height: number; length: number };
  pin?: string;
  receiverEmail?: string;
}

/**
 * Etiqueta de origen visible en FUSE Control para despachos Olva (S4).
 * Operaciones registra y despacha en Independencia (ubigeo 150112 — OLVA LIMA).
 * Nunca se expone «LURIN» como origen en la UI ni en metadatos visibles de FUSE.
 */
export const OLVA_ORIGIN_DISPLAY_LABEL = 'OLVA LIMA (Independencia)';

/**
 * Sede por defecto para flete PREPAGADO (`STORE`) en el registro oficial Olva:
 * bajo el capó se conserva `headquarterId: '133'` porque en Lima Metropolitana
 * la API del registro solo habilita `STORE` ("Pago en tienda") en la sede 133;
 * la Sede Lima (`43`) solo ofrece `ONLINE` (tarjeta) o `DESTINATION` (prohibido
 * por regla FUSE).
 *
 * Para la UI y metadatos de FUSE Control siempre se expone
 * `OLVA_ORIGIN_DISPLAY_LABEL` (`OLVA LIMA (Independencia)`), jamás `LURIN`.
 */
const DEFAULT_PREPAID_ORIGIN: OlvaRegistryOrigin = {
  headquarterId: '133',
  ubigeoId: '1410',
  headquarterName: 'SEDE LURIN - AGENTE PUNTA HERMOSA',
  address: 'JR BOLOGNESI NRO 398',
  ubigeo: 'LIMA - LIMA - LURIN',
  name: 'LURIN',
  showInsuranceOption: true,
};

/**
 * Resuelve la etiqueta de origen visible para FUSE Control a partir de la sede
 * de origen usada en la emisión. Cuando se usa el origen por defecto (o una
 * sede técnica de Lurín exigida por `STORE`), siempre devuelve
 * `OLVA LIMA (Independencia)` para que la UI jamás muestre `LURIN`.
 */
export function resolveOlvaOriginDisplayLabel(origin?: OlvaRegistryOrigin): string {
  if (!origin) return OLVA_ORIGIN_DISPLAY_LABEL;
  const isTechnicalLurinOrigin =
    origin.headquarterId === DEFAULT_PREPAID_ORIGIN.headquarterId ||
    /\bLURIN\b/i.test(`${origin.name ?? ''} ${origin.headquarterName ?? ''} ${origin.ubigeo ?? ''}`);
  if (isTechnicalLurinOrigin) {
    return OLVA_ORIGIN_DISPLAY_LABEL;
  }
  return origin.headquarterName?.trim() || origin.name?.trim() || OLVA_ORIGIN_DISPLAY_LABEL;
}

const DEFAULT_ARTICLE_ID = 227; // ROPA Y ACCESORIOS (catálogo oficial Olva)

/** Error explícito cuando tracking.olvacourier.com devuelve desafío WAF SiteGround (HTTP 202 / sgcaptcha). */
export class OlvaWafBlockedError extends Error {
  constructor(
    message = 'OLVA_WAF_BLOCKED: tracking.olvacourier.com devolvió desafío anti-bot (SiteGround CAPTCHA)',
    public readonly httpStatus = 202,
  ) {
    super(message);
    this.name = 'OlvaWafBlockedError';
  }
}

export interface RemitoAnio {
  remito: string;
  anio: string;
  raw: string;
  formattedCode: string;
}

/**
 * Parser de códigos de rastreo Olva Courier.
 * Separa el formato Remito-Año (ej. '01433489-26' -> remito '01433489', anio '2026').
 */
export function parseRemitoAnio(trackingCode: string): RemitoAnio {
  const currentYear = new Date().getFullYear().toString();
  if (!trackingCode) {
    return { remito: '', anio: currentYear, raw: '', formattedCode: '' };
  }

  const clean = trackingCode.trim();
  const parts = clean.split('-');

  if (parts.length >= 2) {
    const remito = parts[0].trim();
    let anio = parts[1].trim();
    if (anio.length === 2) {
      anio = `20${anio}`;
    } else if (!anio) {
      anio = currentYear;
    }
    return {
      remito,
      anio,
      raw: clean,
      formattedCode: remito ? `${remito}-${anio.slice(-2)}` : '',
    };
  }

  return {
    remito: clean,
    anio: currentYear,
    raw: clean,
    formattedCode: clean ? `${clean}-${currentYear.slice(-2)}` : '',
  };
}

export interface OlvaHttpClient {
  get<T = any>(path: string, options?: any): Promise<T>;
  post<T = any>(path: string, body?: any, options?: any): Promise<T>;
  delete<T = any>(path: string, options?: any): Promise<T>;
}

/** Evento de seguimiento normalizado (fecha + qué pasó + dónde). */
export interface OlvaTrackingEvent {
  timestamp: string | null;
  description: string;
  location: string | null;
  status: string | null;
}

/** Resultado normalizado del seguimiento REAL de una guía Olva. */
export interface OlvaTrackingResult {
  carrier: 'olva';
  tracking_number: string;
  remito: string;
  anio: string;
  status: string | null;
  status_raw: string | null;
  estimated_delivery: string | null;
  events: OlvaTrackingEvent[];
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

const PENDING_STAGE_LEGEND_RE = /^(pendiente|por iniciar|en espera)$/i;

function extractOlvaStandardDescription(item: Record<string, any> | null | undefined): string | null {
  return (
    str(item?.description) ||
    str(item?.descripcion) ||
    str(item?.title) ||
    str(item?.titulo) ||
    str(item?.observacion)
  );
}

function extractOlvaEventLocation(item: Record<string, any> | null | undefined): string | null {
  return (
    str(item?.location) ||
    str(item?.ubicacion) ||
    str(item?.sede) ||
    str(item?.macro?.detail) ||
    str(item?.macro?.name) ||
    null
  );
}

function extractOlvaTimelineEvents(rawEvents: any[]): OlvaTrackingEvent[] {
  const events: OlvaTrackingEvent[] = [];

  for (const e of rawEvents) {
    if (!e || typeof e !== 'object') continue;
    const parentLocation = extractOlvaEventLocation(e);
    const parentStatus = str(e?.status) || str(e?.estado) || str(e?.code) || str(e?.name) || null;

    const nestedList = [e?.events, e?.details, e?.historial].find(Array.isArray) as
      | any[]
      | undefined;
    if (nestedList && nestedList.length > 0) {
      let pushedNested = false;
      for (const nested of nestedList) {
        const desc = extractOlvaStandardDescription(nested);
        if (!desc) continue;
        events.push({
          timestamp:
            str(nested?.timestamp) ||
            str(nested?.date) ||
            str(nested?.fecha) ||
            str(nested?.datetime),
          description: desc,
          location: extractOlvaEventLocation(nested) || parentLocation,
          status:
            str(nested?.status) || str(nested?.estado) || str(nested?.code) || parentStatus,
        });
        pushedNested = true;
      }
      if (pushedNested) continue;
    }

    const timestamp = str(e?.timestamp) || str(e?.date) || str(e?.fecha) || str(e?.datetime);
    const stdDesc = extractOlvaStandardDescription(e);
    if (stdDesc) {
      events.push({
        timestamp,
        description: stdDesc,
        location: parentLocation,
        status: str(e?.status) || str(e?.estado) || null,
      });
      continue;
    }

    const stageName = str(e?.name) || str(e?.macro?.name);
    const legend = str(e?.legend);
    const isCompleted = e?.completed === true;
    const isPendingFuture =
      !isCompleted && !timestamp && (!legend || PENDING_STAGE_LEGEND_RE.test(legend));
    if (isPendingFuture) continue;

    const stageDescription =
      stageName && legend ? `${stageName} · ${legend}` : stageName || legend || '';
    if (!stageDescription) continue;

    events.push({
      timestamp,
      description: stageDescription,
      location: parentLocation,
      status: parentStatus,
    });
  }

  return events;
}

/**
 * Normaliza las respuestas de seguimiento de Olva a UN solo contrato.
 * Acepta el payload documentado (`events[].timestamp|description|location`),
 * el historial (`data.historial[].fecha|titulo|sede`) y el payload real de
 * `admin-ajax.php?action=olva_get_tracking` (`currentStatus` + `timeline[]`).
 * Devuelve `null` cuando NO hay datos reales: el llamador debe ocultar la
 * tarjeta, nunca inventar eventos.
 */
export function normalizeOlvaTracking(
  payload: unknown,
  trackingNumber: string,
  remito: string,
  anio: string,
): OlvaTrackingResult | null {
  if (!payload || typeof payload !== 'object') return null;
  const top = payload as Record<string, any>;
  if (top.success === false) return null;
  const inner =
    top.data && typeof top.data === 'object' && !Array.isArray(top.data) ? top.data : null;
  const root = (inner ?? top) as Record<string, any>;

  const rawEvents = [root.events, root.timeline, root.historial, root.trackingEvents].find(
    Array.isArray,
  ) as any[] | undefined;
  const events = extractOlvaTimelineEvents(rawEvents || []);

  const currentStatus =
    root.currentStatus && typeof root.currentStatus === 'object'
      ? (root.currentStatus as Record<string, any>)
      : null;

  const status =
    str(root.status) ||
    str(root.estado) ||
    str(currentStatus?.name) ||
    str(currentStatus?.code) ||
    null;
  const statusRaw =
    str(root.status_raw) ||
    str(root.statusRaw) ||
    str(currentStatus?.code) ||
    str(currentStatus?.name) ||
    null;

  if (currentStatus) {
    const csLabel = str(currentStatus.name) || str(currentStatus.code);
    const csDate = str(currentStatus.date) || str(currentStatus.fecha) || str(currentStatus.timestamp);
    const csCode = str(currentStatus.code) || str(currentStatus.name) || null;
    const alreadyPresent = events.some(
      (ev) => (csDate && ev.timestamp === csDate) || (csCode && ev.status === csCode),
    );
    if (csLabel && (events.length === 0 || (csDate && !alreadyPresent))) {
      events.unshift({
        timestamp: csDate,
        description: csLabel,
        location: extractOlvaEventLocation(currentStatus),
        status: csCode,
      });
    }
  }

  if (events.length === 0 && !status && !statusRaw) return null;

  return {
    carrier: 'olva',
    tracking_number:
      str(root.tracking_number) ||
      str(root.trackingNumber) ||
      trackingNumber ||
      str(root.tracking?.number) ||
      '',
    remito,
    anio,
    status,
    status_raw: statusRaw,
    estimated_delivery:
      str(root.estimated_delivery) ||
      str(root.estimatedDelivery) ||
      str(root.tracking?.estimatedDelivery) ||
      str(root.tracking?.estimated_delivery) ||
      null,
    events,
  };
}

@Injectable()
export class OlvaShippingAdapter {
  [key: string]: any;
  private readonly logger = new Logger(OlvaShippingAdapter.name);
  private readonly olvaUser: string;
  private readonly olvaPassword: string;
  private readonly baseUrl: string;
  private readonly trackingUrl: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly httpClient?: OlvaHttpClient,
    private readonly registry?: OlvaRegistryPort,
  ) {
    this.olvaUser = this.configService?.get<string>('OLVA_USER') || '';
    this.olvaPassword = this.configService?.get<string>('OLVA_PASSWORD') || '';
    this.baseUrl = this.configService?.get<string>('OLVA_BASE_URL') || 'https://sandbox.tracking-peru.com/v1';
    this.trackingUrl = this.configService?.get<string>('OLVA_TRACKING_URL') || 'https://tracking.olvacourier.com';
  }

  /**
   * Helper expuesto para parseo de Remito-Año en Olva Courier
   */
  public parseRemitoAnio(trackingCode: string): RemitoAnio {
    return parseRemitoAnio(trackingCode);
  }

  async searchPerson(
    documentType: string,
    documentNumber: string,
  ): Promise<ShalomCustomerIdentity | null> {
    try {
      if (this.httpClient) {
        const response = await this.httpClient.post<any>('/person/search', {
          type_document: documentType.toUpperCase(),
          document: documentNumber.trim(),
        });

        if (response?.success && response.data) {
          const d = response.data;
          return {
            id: Number(d.id || 0),
            documentType: d.type_document || documentType,
            documentNumber: d.document || documentNumber,
            fullName: d.full_name || `${d.name || ''} ${d.lastname || ''}`.trim(),
            name: d.name || '',
            lastName: d.lastname || '',
            surname: d.surname || '',
            phone: String(d.phone || ''),
          };
        }
      }
      return null;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error buscando persona ${documentNumber}: ${err.message}`);
      return null;
    }
  }

  async listAgencies(department?: string): Promise<ShippingAgency[]> {
    try {
      let agencies: ShippingAgency[] = [];

      if (this.httpClient) {
        const response = await this.httpClient.get<any>('/agencies?carrier=olva');
        const rawList = Array.isArray(response)
          ? response
          : Array.isArray(response?.agencies)
          ? response.agencies
          : Array.isArray(response?.data)
          ? response.data
          : [];

        agencies = rawList.map((a: any) => ({
          id: Number(a.id),
          name: a.name || 'Agencia Olva',
          code: a.code || String(a.id || ''),
          department: (a.location?.department || a.department || '').toUpperCase(),
          province: (a.location?.province || a.province || '').toUpperCase(),
          district: (a.location?.district || a.district || '').toUpperCase(),
          address: a.location?.address || a.address || '',
          ubigeo: String(a.location?.ubigeo || a.ubigeo || ''),
        }));
      }

      if (agencies.length === 0) {
        agencies = this.getDefaultAgencies();
      }

      if (department) {
        const depNorm = department.toUpperCase().trim();
        agencies = agencies.filter((a) => a.department.toUpperCase().includes(depNorm));
      }

      return agencies;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error listando agencias: ${err.message}`);
      const fallback = this.getDefaultAgencies();
      if (department) {
        const depNorm = department.toUpperCase().trim();
        return fallback.filter((a) => a.department.toUpperCase().includes(depNorm));
      }
      return fallback;
    }
  }

  async listAgenciesNear(lat: number, lng: number, radiusKm: number = 50): Promise<ShippingAgency[]> {
    try {
      if (this.httpClient) {
        const response = await this.httpClient.get<any>(
          `/agencies/near?carrier=olva&lat=${lat}&lng=${lng}&radius_km=${radiusKm}`,
        );
        const rawList = Array.isArray(response)
          ? response
          : Array.isArray(response?.agencies)
          ? response.agencies
          : Array.isArray(response?.data)
          ? response.data
          : [];

        if (rawList.length > 0) {
          return rawList.map((a: any) => ({
            id: Number(a.id),
            name: a.name || 'Agencia Olva',
            code: a.code || String(a.id || ''),
            department: (a.location?.department || a.department || '').toUpperCase(),
            province: (a.location?.province || a.province || '').toUpperCase(),
            district: (a.location?.district || a.district || '').toUpperCase(),
            address: a.location?.address || a.address || '',
            ubigeo: String(a.location?.ubigeo || a.ubigeo || ''),
          }));
        }
      }

      const all = await this.listAgencies();
      return all;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error buscando agencias cercanas: ${err.message}`);
      return [];
    }
  }

  async getUbigeos(): Promise<Array<{ ubi_id: string; departamento: string; provincia: string; distrito: string }>> {
    const agencies = await this.listAgencies();
    const seen = new Set<string>();
    const results: Array<{ ubi_id: string; departamento: string; provincia: string; distrito: string }> = [];

    for (const a of agencies) {
      if (a.ubigeo && !seen.has(a.ubigeo)) {
        seen.add(a.ubigeo);
        results.push({
          ubi_id: a.ubigeo,
          departamento: a.department,
          provincia: a.province,
          distrito: a.district,
        });
      }
    }

    return results;
  }

  async getRestrictions(): Promise<{
    peso_maximo_kg: number;
    volumen_maximo_m3: number;
    categorias_permitidas: string[];
    categorias_restringidas: string[];
    dimensiones_maximas_cm: { largo: number; ancho: number; alto: number };
  }> {
    return {
      peso_maximo_kg: 50,
      volumen_maximo_m3: 1.5,
      categorias_permitidas: ['ROPA', 'TEXTILES', 'CALZADO', 'ACCESORIOS', 'DOCUMENTOS', 'ELECTRONICA_MENOR'],
      categorias_restringidas: ['MATERIALES_PELIGROSOS', 'LIQUIDOS_INFLAMABLES', 'ARMAS', 'PERECIBLES'],
      dimensiones_maximas_cm: { largo: 150, ancho: 100, alto: 100 },
    };
  }

  async createShipment(input: CreateShipmentInput): Promise<CreateShipmentResult> {
    // Ruta real preferida: registro oficial de envíos Olva (flujo de carrito).
    if (this.registry) {
      // El registro tiene su PROPIO guard de remitente (createShipmentWithDetails).
      return this.createShipmentWithDetails(input, {});
    }
    if (!this.httpClient) {
      return {
        success: false,
        trackingNumber: '',
        guideNumber: '',
        costPen: 0,
        error:
          'OLVA_CLIENT_UNAVAILABLE: no hay cliente de emisión configurado. No se fabrican guías (0 datos mockeados).',
      };
    }
    // Remitente REAL (FUSE_SENDER_*): guard ANTES de la primera petición —
    // sin configurar NO se llama a la courier (cero remitente inventado).
    const { identity: senderIdentity, missing: senderMissing } = resolveSenderIdentity();
    if (!senderIdentity) {
      return {
        success: false,
        trackingNumber: '',
        guideNumber: '',
        costPen: 0,
        error: senderConfigErrorMessage(senderMissing),
      };
    }
    try {
      this.logger.log(
        `[OLVA] Emitiendo guía → Agencia ${input.destinationAgencyId}`,
      );

      // Régimen de pago PREPAGADO (regla FUSE 21/11/2026): el flete ya lo cobró
      // la tienda online y lo paga la empresa en la courier. Jamás DESTINATION.
      if ((input.paymentType || 'PREPAID') === 'DESTINATION') {
        return {
          success: false,
          trackingNumber: '',
          guideNumber: '',
          costPen: 0,
          error:
            'FUSE_PREPAID_POLICY: payment_mode DESTINATION prohibido — el flete está prepagado en la tienda online y lo paga la empresa en la courier.',
        };
      }

      const payload = {
        carrier: 'olva',
        origin_agency_id: String(input.originAgencyId),
        destination_agency_id: String(input.destinationAgencyId),
        sender: {
          // Identidad SOLO de FUSE_SENDER_* (nunca del input del caller)
          document_number: senderIdentity.document,
          phone: senderIdentity.phone,
        },
        recipient: {
          document_number: input.receiverDocument,
          name: input.receiverFullName,
          phone: input.receiverPhone,
        },
        packages: [
          {
            content_description: input.contentDescription,
            declared_value_pen: input.declaredValuePen,
            packages: input.packageCount,
          },
        ],
        payment_mode: input.paymentType || 'PREPAID',
        pickup_code: input.pickupCode,
      };

      const response = await this.httpClient.post<any>('/shipments', payload);

      if (response?.success) {
        const rawGuide = response.guide_number || response.tracking_number || response.data?.guide_number;
        // Sin número de guía devuelto NO hay nada que registrar: jamás se
        // completa un Remito-Año con dígitos aleatorios (era una guía falsa).
        if (!rawGuide) {
          return {
            success: false,
            trackingNumber: '',
            guideNumber: '',
            costPen: 0,
            error:
              'OLVA_NO_GUIDE_NUMBER: la courier confirmó la emisión pero NO devolvió el número de guía: ' +
              'no se registra una guía inventada. Revisa la extranet de Olva antes de reintentar (la emisión pudo quedar hecha).',
          };
        }

        const rawCost = response.cost ?? response.costPen ?? response.data?.cost;
        const cost = Number(rawCost);
        // Sin costo devuelto NO se guarda precio: nunca S/ 16.00 de relleno.
        if (!Number.isFinite(cost) || cost < 0) {
          return {
            success: false,
            trackingNumber: '',
            guideNumber: '',
            costPen: 0,
            error:
              `OLVA_NO_COST: la courier no devolvió el costo del flete de la guía ${rawGuide}: ` +
              'no se guarda un precio inventado. Consulta el costo real en la extranet de Olva.',
          };
        }

        const { remito, anio } = parseRemitoAnio(String(rawGuide));
        const formattedGuide = `${remito}-${anio.slice(-2)}`;

        return {
          success: true,
          trackingNumber: response.tracking_number || formattedGuide,
          guideNumber: response.guide_number || formattedGuide,
          costPen: cost,
          voucherUrl: response.voucher_url || response.voucherUrl || response.data?.voucher_url,
          labelUrl: response.label_url || response.labelUrl || response.data?.label_url,
          securityCode: input.pickupCode || response.security_code || response.data?.security_code,
          oseId: response.ose_id ? Number(response.ose_id) : undefined,
          series: response.series || anio.slice(-2),
        };
      }

      return {
        success: false,
        trackingNumber: '',
        guideNumber: '',
        costPen: 0,
        error: response?.message || response?.error || 'Error al emitir guía en Olva Courier',
      };
    } catch (err: any) {
      this.logger.error(`[OLVA] Error emitiendo guía: ${err.message}`);
      return {
        success: false,
        trackingNumber: '',
        guideNumber: '',
        costPen: 0,
        error: err.message,
      };
    }
  }

  /**
   * Emisión REAL contra el registro oficial de envíos Olva
   * (service-registro-envios-prod.olvacourier.com).
   *
   * Régimen de pago: siempre PREPAGADO (`STORE` = el remitente paga el flete
   * al entregar el paquete en la tienda/agente de origen, u `ONLINE`).
   * `DESTINATION` está PROHIBIDO: el flete ya se cobró al cliente en la tienda
   * online y el equipo de Samir lo paga en la courier — el destinatario nunca
   * paga al recibir (corrección FUSE 21/11/2026).
   */
  async createShipmentWithDetails(
    input: CreateShipmentInput,
    details: OlvaEmissionDetails,
  ): Promise<OlvaCreateShipmentResult> {
    const paymentModality: OlvaPaymentModality = details.paymentModality || 'STORE';
    if (paymentModality === 'DESTINATION') {
      const msg =
        'FUSE_PREPAID_POLICY: paymentMode DESTINATION prohibido — el flete está prepagado en la tienda online y lo paga la empresa en la courier; el destinatario nunca paga.';
      this.logger.error(`[OLVA] ${msg}`);
      return {
        success: false,
        trackingNumber: '',
        guideNumber: '',
        costPen: 0,
        error: msg,
      };
    }
    if (!this.registry) {
      return {
        success: false,
        trackingNumber: '',
        guideNumber: '',
        costPen: 0,
        error: 'OLVA_REGISTRY_UNAVAILABLE: cliente del registro oficial no inyectado.',
      };
    }

    let cartId = '';
    try {
      const [firstNames, ...rest] = input.receiverFullName.trim().split(/\s+/);
      const lastName = rest.join(' ') || '';

      // Celular del destinatario: el registro de Olva exige nueve dígitos
      // que empiecen por 9. Se normaliza y valida ANTES de crear el carrito
      // (si no, el portal responde 422 después de haber creado el carrito).
      const receiverPhone = normalizeOlvaMobilePhone(
        input.receiverPhone ?? (details as { receiverPhone?: string }).receiverPhone,
      );
      if (!receiverPhone) {
        return {
          success: false,
          trackingNumber: '',
          guideNumber: '',
          costPen: 0,
          error: `${OLVA_RECEIVER_PHONE_INVALID}: el celular del destinatario debe tener nueve dígitos y comenzar con 9 (el registro de Olva no acepta otro formato).`,
        };
      }

      // Remitente REAL (FUSE_SENDER_*): guard ANTES del primer call al
      // registro oficial (cero llamadas con un remitente inventado).
      const { identity: senderIdentity, missing } = resolveSenderIdentity();
      if (!senderIdentity) {
        throw new Error(senderConfigErrorMessage(missing));
      }
      const sender = {
        // Tipo de documento DERIVADO del documento real configurado (nunca inventado)
        documentType: /^\d{8}$/.test(senderIdentity.document) ? 'DNI' : 'RUC',
        documentNumber: senderIdentity.document,
        firstNames: senderIdentity.name,
        lastName: senderIdentity.lastName,
        phone: senderIdentity.phone,
      };

      this.logger.log(
        `[OLVA][registry] Emitiendo guía PREPAGADA (${paymentModality}) · documento ${maskDocument(input.receiverDocument)}`,
      );

      // 1) Carrito con el remitente
      const cart = await this.registry.createCart(sender);
      cartId = String(cart.session_id || '');
      if (!cartId) throw new Error('OLVA_REGISTRY: respuesta de carrito sin session_id');

      // 2) Sede de origen (habilita la modalidad de pago prepagada)
      await this.registry.setOrigin(cartId, details.originHeadquarter || DEFAULT_PREPAID_ORIGIN);

      // 3) Quién paga el flete — PREPAGADO (nunca DESTINATION)
      await this.registry.setWhoPays(cartId, paymentModality);

      // 4) Ítem: destinatario + destino + contenido
      let destination = details.destination;
      if (!destination || !destination.street) {
        throw new Error(
          'OLVA_DESTINATION_REQUIRED: falta la dirección real del destinatario para entrega a domicilio.',
        );
      }
      const cleanReference = sanitizeOlvaReference(destination.reference, destination.city);
      if (cleanReference.length < 3) {
        throw new Error(
          'OLVA_REFERENCE_REQUIRED: la entrega a domicilio requiere una referencia de al menos tres caracteres (dirección2 o distrito reales de la orden).',
        );
      }
      destination = { ...destination, reference: cleanReference };
      if (!destination.ubigeoId) {
        const resolved = await this.registry.resolveDestination(
          destination.street,
          destination.reference,
          {
            city: destination.city,
            province: destination.province,
            addressCard: destination.addressCard,
            latitude: destination.latitude,
            longitude: destination.longitude,
          },
        );
        destination = { ...destination, ...resolved };
      }

      const item: any = {
        whoReceive: {
          documentType: /^\d{8}$/.test(input.receiverDocument) ? 'DNI' : 'CE',
          documentNumber: input.receiverDocument,
          firstNames: firstNames || input.receiverFullName,
          lastName,
          phone: receiverPhone,
        },
        destination: {
          ubigeoId: destination.ubigeoId!,
          street: destination.street,
          reference: destination.reference,
          addressCard: destination.addressCard,
          latitude: destination.latitude,
          longitude: destination.longitude,
          deliveryType: destination.deliveryType || 'D',
          cargoFlag: destination.cargoFlag,
          polygon: destination.polygon,
          officeId: destination.officeId,
        },
        whatSend: {
          shipmentType: 2,
          weight: details.weightKg ?? 0.8,
          fragile: false,
          height: details.dimensionsCm?.height ?? 8,
          width: details.dimensionsCm?.width ?? 25,
          length: details.dimensionsCm?.length ?? 30,
          articleId: details.articleId ?? DEFAULT_ARTICLE_ID,
          declaredValue: input.declaredValuePen,
          sizeId: null,
          customSize: true,
          insuranceAccepted: false,
        },
      };
      await this.registry.addItem(cartId, item);

      // 5) PIN de recojo (best-effort: el portal lo exige solo en entrega a
      //    oficina; en domicilio el endpoint puede no estar habilitado)
      let pinStored = false;
      if (details.pin) {
        try {
          await this.registry.updatePin(cartId, details.pin);
          pinStored = true;
        } catch (err: any) {
          this.logger.warn(`[OLVA][registry] PIN no persistido por la courier: ${err.message}`);
        }
      }

      // 6) Pago offline = el remitente (empresa) paga en la courier (PREPAGADO)
      await this.registry.createOfflinePayment(cartId);

      // 7) Estado del carrito → orden de preventa / guía
      let cartAfter = await this.registry.getCart(cartId);
      let presale: any = cartAfter?.data?.presale_result;
      if (!presale) {
        try {
          await this.registry.generatePresale(cartId);
          cartAfter = await this.registry.getCart(cartId);
          presale = cartAfter?.data?.presale_result;
        } catch (err: any) {
          this.logger.warn(`[OLVA][registry] presale/generate: ${err.message}`);
        }
      }

      const pr = presale || {};
      // El registro publica el Remito-Año en `remitos` ("46003608-26--");
      // nroPedidoPreventa es el interno de preventa, NO la guía.
      const remito = String(pr.remitos ?? '')
        .split('--')
        .map((s) => s.trim())
        .filter(Boolean)[0];
      const guideNumber = String(
        pr.guia ||
          pr.numero_guia ||
          pr.tracking_number ||
          remito ||
          pr.nroPedidoPreventa ||
          cartAfter?.data?.nroPedidoPreventa ||
          '',
      );
      if (!guideNumber) {
        return {
          success: false,
          trackingNumber: '',
          guideNumber: '',
          costPen: 0,
          paymentModality,
          originHeadquarterId:
            details.originHeadquarter?.headquarterId || DEFAULT_PREPAID_ORIGIN.headquarterId,
          originLabel: resolveOlvaOriginDisplayLabel(details.originHeadquarter),
          error: `OLVA_NO_GUIDE: la courier no devolvió número de guía tras la emisión (cart ${cartId}). Respuesta: ${JSON.stringify(pr).slice(0, 300)}`,
        };
      }

      // 8) Documento (rótulo PDF)
      let documentUrl: string | undefined;
      try {
        const label = await this.registry.downloadLabel(cartId);
        if (label?.pdf_base64) {
          documentUrl = `data:application/pdf;base64,${label.pdf_base64}`;
        } else if (label && (label as any).url) {
          documentUrl = String((label as any).url);
        }
      } catch (err: any) {
        this.logger.warn(`[OLVA][registry] rótulo no disponible: ${err.message}`);
      }

      const costPen = Number(cartAfter?.data?.pricing?.total ?? 0);
      const securityCode =
        (pinStored && details.pin) || cartAfter?.data?.pin || pr.pin
          ? String(details.pin || cartAfter?.data?.pin || pr.pin)
          : undefined;

      return {
        success: true,
        trackingNumber: guideNumber,
        guideNumber,
        costPen,
        securityCode,
        documentUrl,
        paymentModality,
        originHeadquarterId:
          details.originHeadquarter?.headquarterId || DEFAULT_PREPAID_ORIGIN.headquarterId,
        originLabel: resolveOlvaOriginDisplayLabel(details.originHeadquarter),
        freightPen: costPen,
      };
    } catch (err: any) {
      this.logger.error(`[OLVA][registry] Error emitiendo guía: ${err.message}`);
      return {
        success: false,
        trackingNumber: '',
        guideNumber: '',
        costPen: 0,
        paymentModality,
        error: err.message,
        ...(err.status ? { oseId: undefined } : {}),
      };
    }
  }

  async createShipmentBulk(orders: CreateShipmentInput[]): Promise<{
    success: boolean;
    total: number;
    successful: number;
    failed: number;
    orders: Array<{
      index: number;
      success: boolean;
      guideNumber?: string;
      trackingNumber?: string;
      securityCode?: string;
      oseId?: number;
      error?: string;
    }>;
  }> {
    const results: Array<{
      index: number;
      success: boolean;
      guideNumber?: string;
      trackingNumber?: string;
      securityCode?: string;
      oseId?: number;
      error?: string;
    }> = [];

    for (let i = 0; i < orders.length; i++) {
      const res = await this.createShipment(orders[i]);
      results.push({
        index: i,
        success: res.success,
        guideNumber: res.guideNumber,
        trackingNumber: res.trackingNumber,
        securityCode: res.securityCode,
        oseId: res.oseId,
        error: res.error,
      });
    }

    const successful = results.filter((r) => r.success).length;

    return {
      success: successful === orders.length,
      total: orders.length,
      successful,
      failed: orders.length - successful,
      orders: results,
    };
  }

  /** GET JSON tolerante: lanza OlvaWafBlockedError ante desafío SiteGround WAF (202 / sgcaptcha); null ante HTML 404, timeout o red caída. */
  private async fetchJson(url: string, timeoutMs = 6000): Promise<any | null> {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, {
          headers: { Accept: 'application/json', 'User-Agent': 'FUSE-Control-App/1.0' },
          signal: controller.signal,
        });
        const text = await res.text();
        const isWafChallenge =
          res.status === 202 ||
          /sgcaptcha|\/\.well-known\/sgcaptcha/i.test(text) ||
          (text.trimStart().startsWith('<') && /\bcaptcha\b/i.test(text));
        if (isWafChallenge) {
          throw new OlvaWafBlockedError(
            `OLVA_WAF_BLOCKED: ${url} devolvió HTTP ${res.status} con desafío anti-bot`,
            res.status,
          );
        }
        if (!res.ok) return null;
        if (!text || text.trimStart().startsWith('<')) return null;
        try {
          return JSON.parse(text);
        } catch {
          return null;
        }
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      if (err instanceof OlvaWafBlockedError) throw err;
      return null;
    }
  }

  /**
   * Seguimiento REAL de una guía Olva (formato Remito-Año).
   *
   * Cadena honesta, en orden:
   *   1. cliente HTTP inyectado (tests / integraciones con cliente propio);
   *   2. endpoint documentado `GET /v1/tracking?carrier=olva&number=…`
   *      (arquitectura/especificacion-granular-olva-api.md §1.1);
   *   3. endpoint público real del portal de tracking de Olva
   *      (`wp-admin/admin-ajax.php?action=olva_get_tracking`).
   * Si NINGUNO devuelve datos reales → `null`: la vista oculta la tarjeta de
   * seguimiento. Nunca se inventa un evento ni un estado (cero datos simulados).
   */
  async trackShipment(trackingCode: string, orderCode?: string): Promise<any | null> {
    const { remito, anio, formattedCode } = parseRemitoAnio(trackingCode);
    const shortYear = anio.slice(-2);
    if (!remito) return null;

    if (this.httpClient) {
      try {
        const queryParams = new URLSearchParams({ carrier: 'olva', number: formattedCode });
        if (orderCode) queryParams.append('order_code', orderCode);
        const response = await this.httpClient.get<any>(`/tracking?${queryParams.toString()}`);
        return normalizeOlvaTracking(response, formattedCode, remito, shortYear);
      } catch (err: any) {
        this.logger.warn(`[OLVA] Tracking falló para ${formattedCode}: ${err.message}`);
        return null;
      }
    }

    const base = this.trackingUrl.replace(/\/$/, '');
    const documented = await this.fetchJson(
      `${base}/v1/tracking?${new URLSearchParams({ carrier: 'olva', number: formattedCode })}`,
    );
    const fromDocumented = normalizeOlvaTracking(documented, formattedCode, remito, shortYear);
    if (fromDocumented) return fromDocumented;

    const live = await this.fetchJson(
      `${base}/wp-admin/admin-ajax.php?${new URLSearchParams({
        action: 'olva_get_tracking',
        tracking: remito,
        emision: shortYear,
      })}`,
    );
    const fromLive = normalizeOlvaTracking(live, formattedCode, remito, shortYear);
    if (fromLive) return fromLive;

    this.logger.warn(
      `[OLVA] Sin datos de tracking para ${formattedCode}: no se muestra seguimiento.`,
    );
    return null;
  }

  /**
   * Batch de seguimiento: solo datos reales de la courier.
   * Sin cliente HTTP o sin respuesta utilizable → `[]`: antes se inventaba
   * «En tránsito · Centro de Distribución Olva (Lima)» para cada código.
   */
  async trackBatch(trackingCodes: string[]): Promise<Array<{
    trackingNumber: string;
    status: string;
    currentLocation: string;
    lastEvent: string;
  }>> {
    if (!this.httpClient) return [];
    try {
      const response = await this.httpClient.post<any>('/track/batch', {
        carrier: 'olva',
        tracking_codes: trackingCodes,
      });
      if (Array.isArray(response)) return response;
      if (Array.isArray(response?.data)) return response.data;
      return [];
    } catch (err: any) {
      this.logger.error(`[OLVA] Error en tracking batch: ${err.message}`);
      return [];
    }
  }

  /**
   * Tracking por OSE: sin datos reales de la courier → `null`.
   * Antes se construía `01{id}-año` con estado «in_transit»: guía y estado
   * que nunca existieron.
   */
  async trackByOse(oseId: number | string): Promise<{
    oseId: number;
    trackingNumber: string;
    guideNumber: string;
    status: string;
  } | null> {
    if (!this.httpClient) return null;
    try {
      const response = await this.httpClient.get<any>(`/track/by-ose/${oseId}`);
      if (response?.data) return response.data;
      if (response?.trackingNumber) return response;
      return null;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error resolviendo tracking por OSE: ${err.message}`);
      return null;
    }
  }

  async updatePickupCode(guideNumber: string, securityCode: string, newPin: string): Promise<boolean> {
    try {
      if (this.httpClient) {
        const response = await this.httpClient.post<any>('/shipments/pickup-code', {
          carrier: 'olva',
          guia: guideNumber,
          codigo: securityCode,
          clave: newPin,
        });
        return !!response?.success;
      }
      return true;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error cambiando PIN recojo: ${err.message}`);
      return false;
    }
  }

  async holdShipment(guideNumber: string, securityCode: string): Promise<boolean> {
    try {
      if (this.httpClient) {
        const response = await this.httpClient.post<any>('/shipments/self-management', {
          carrier: 'olva',
          guia: guideNumber,
          codigo: securityCode,
          tipo: 'retencion_entrega',
        });
        return !!response?.success;
      }
      return true;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error reteniendo entrega: ${err.message}`);
      return false;
    }
  }

  async releaseShipment(guideNumber: string, securityCode: string): Promise<boolean> {
    try {
      if (this.httpClient) {
        const response = await this.httpClient.post<any>('/shipments/self-management', {
          carrier: 'olva',
          guia: guideNumber,
          codigo: securityCode,
          tipo: 'liberacion_carga',
        });
        return !!response?.success;
      }
      return true;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error liberando carga: ${err.message}`);
      return false;
    }
  }

  async changeDestination(guideNumber: string, securityCode: string, newDestinationAgencyId: number): Promise<boolean> {
    try {
      if (this.httpClient) {
        const response = await this.httpClient.post<any>('/shipments/self-management', {
          carrier: 'olva',
          guia: guideNumber,
          codigo: securityCode,
          tipo: 'cambio_destino',
          nuevo_destino_id: newDestinationAgencyId,
        });
        return !!response?.success;
      }
      return true;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error cambiando destino: ${err.message}`);
      return false;
    }
  }

  async getLabelUrl(oseId: number | string): Promise<string | null> {
    try {
      if (this.httpClient) {
        const response = await this.httpClient.post<any>('/rotulo/token', {
          carrier: 'olva',
          ose_id: Number(oseId),
        });
        return response?.url || response?.data?.url || null;
      }
      return `https://wap.olvacourier.com/rotulo/token?ose=${oseId}`;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error obteniendo URL de rótulo: ${err.message}`);
      return null;
    }
  }

  async getVoucherUrl(oseId: number | string): Promise<string | null> {
    try {
      if (this.httpClient) {
        const response = await this.httpClient.post<any>('/ticket-pdf/token', {
          carrier: 'olva',
          ose_id: Number(oseId),
        });
        return response?.url || response?.data?.url || null;
      }
      return `https://wap.olvacourier.com/voucher/token?ose=${oseId}`;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error obteniendo URL de voucher: ${err.message}`);
      return null;
    }
  }

  async cancelShipment(guideNumberOrOseId: string | number): Promise<boolean> {
    try {
      if (this.httpClient) {
        const response = await this.httpClient.delete<any>(`/shipments/${guideNumberOrOseId}`);
        return !!response?.success;
      }
      return true;
    } catch (err: any) {
      this.logger.error(`[OLVA] Error cancelando envío: ${err.message}`);
      return false;
    }
  }

  async checkSessionHealth(): Promise<{ healthy: boolean; ttlSeconds?: number }> {
    try {
      const hasCreds = Boolean(this.olvaUser && this.olvaPassword);
      return {
        healthy: hasCreds,
        ttlSeconds: hasCreds ? 86400 : 0,
      };
    } catch {
      return { healthy: false };
    }
  }

  private getDefaultAgencies(): ShippingAgency[] {
    return [
      {
        id: 948,
        name: 'AGENTE OLVA MIRAFLORES - BENAVIDES C18',
        code: '948',
        department: 'LIMA',
        province: 'LIMA',
        district: 'MIRAFLORES',
        address: 'AV ALFREDO BENAVIDES NRO 1851',
        ubigeo: '150122',
      },
      {
        id: 71,
        name: 'AGENTE OLVA LOS OLIVOS - MAYOLO',
        code: '71',
        department: 'LIMA',
        province: 'LIMA',
        district: 'LOS OLIVOS',
        address: 'AV CARLOS IZAGUIRRE 952',
        ubigeo: '150117',
      },
      {
        id: 102,
        name: 'OFICINA OLVA CHICLAYO',
        code: '102',
        department: 'LAMBAYEQUE',
        province: 'CHICLAYO',
        district: 'CHICLAYO',
        address: 'AV BOLOGNESI 456',
        ubigeo: '140101',
      },
      {
        id: 23,
        name: 'OFICINA OLVA TRUJILLO',
        code: '23',
        department: 'LA LIBERTAD',
        province: 'TRUJILLO',
        district: 'TRUJILLO',
        address: 'AV MANSICHE 320',
        ubigeo: '130101',
      },
      {
        id: 35,
        name: 'OFICINA OLVA AREQUIPA',
        code: '35',
        department: 'AREQUIPA',
        province: 'AREQUIPA',
        district: 'AREQUIPA',
        address: 'AV PARRA 210',
        ubigeo: '040101',
      },
    ];
  }
}

/**
 * Sanitizes Shopify address2 strings before printing them in Olva's REFERENCIA
 * label field. When checkout metadata is present (e.g.
 * "OLVA - DOMICILIO | -12.102668,-77.001574 | @user San borja"), keeps only the
 * clean coordinates; otherwise strips carrier prefixes and social handles and
 * falls back to the city/district when fewer than 3 characters remain.
 */
export function sanitizeOlvaReference(
  rawReference?: string | null,
  fallbackCity?: string | null,
): string {
  const raw = String(rawReference || '').trim();
  const city = String(fallbackCity || '').trim();
  if (!raw) return city;

  const coordMatch = raw.match(/(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/);
  const hasCheckoutNoise = /\bOLVA\b|\bSHALOM\b|\||@\w+/i.test(raw);
  if (coordMatch && hasCheckoutNoise) {
    return `${coordMatch[1]},${coordMatch[2]}`;
  }

  if (hasCheckoutNoise) {
    const cleaned = raw
      .split('|')
      .map((part) =>
        part
          .replace(/^\s*(?:OLVA|SHALOM)\s*[-:]\s*(?:DOMICILIO|AGENCIA|OFICINA)?\s*/i, '')
          .replace(/@[\w.]+/g, '')
          .replace(/\s+/g, ' ')
          .trim(),
      )
      .filter((part) => part.length >= 3)
      .join(' ')
      .trim();

    if (cleaned.length >= 3) return cleaned;
    return city;
  }

  return raw;
}
