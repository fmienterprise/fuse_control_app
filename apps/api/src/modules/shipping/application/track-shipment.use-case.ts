import { Inject, Injectable } from '@nestjs/common';
import {
  OlvaWafBlockedError,
  parseRemitoAnio,
} from '../../../shared/adapters/olva/olva-shipping.adapter';
import {
  normalizeShalomRastreaEstados,
  normalizeShalomTracking,
} from '../domain/shalom-portal-normalize';
import { parsePersistedOlvaSnapshot } from '../domain/olva-snapshot';
import {
  normalizeTrackingEvents,
  olvaStatusLabel,
  shalomStatusLabel,
} from '../domain/tracking-status';
import {
  OLVA_TRACKING_PORT,
  OlvaTrackingPort,
  SHALOM_PORTAL_PORT,
  ShalomPortalPort,
} from './ports/courier-clients.port';
import { SHIPPING_DATA_PORT, ShippingDataPort } from './ports/shipping-data.port';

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
@Injectable()
export class TrackShipmentUseCase {
  constructor(
    @Inject(SHIPPING_DATA_PORT) private readonly data: ShippingDataPort,
    @Inject(OLVA_TRACKING_PORT) private readonly olvaTracking: OlvaTrackingPort,
    /** Consultas de LECTURA al portal Shalom (tracking en tránsito, catálogo). */
    @Inject(SHALOM_PORTAL_PORT) private readonly shalomPortal: ShalomPortalPort,
  ) {}

  async execute(orderNumber: string): Promise<ShipmentTrackingResponse> {
    const order = await this.data.findShipmentTrackingRow(orderNumber);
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

    const statusLabel = olvaStatusLabel(tracking?.status, tracking?.status_raw);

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
      events: normalizeTrackingEvents(rawEvents),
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
}
