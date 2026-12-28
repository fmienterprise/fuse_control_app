/**
 * Tracking de guías Olva (G-06): parser Remito-Año, normalización a UN
 * solo contrato (nunca eventos inventados), error WAF SiteGround y GET
 * JSON tolerante contra el portal de tracking.
 */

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

export async function fetchOlvaJson(url: string, timeoutMs = 6000): Promise<any | null> {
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
