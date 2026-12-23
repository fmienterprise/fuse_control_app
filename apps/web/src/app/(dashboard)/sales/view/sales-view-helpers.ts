export interface ClientMessageOrderInput {
  orderNumber: string;
  customerName?: string | null;
  customerDniRuc?: string | null;
  shippingGuideNumber?: string | null;
  shippingSecurityCode?: string | null;
  shippingShalomClave?: string | null;
  shalomClave?: string | null;
  deliveryMode?: string | null;
  deliveryBranchName?: string | null;
}

export interface ShalomClaveValidationResult {
  valid: boolean;
  error: string | null;
}

import {
  type CustomerDocumentType,
  validateCustomerDocument,
  normalizeCustomerDocumentNumber,
  normalizeCustomerDocumentType,
} from '@fuse/shared-types';

export interface CustomerEditFormValues {
  customerName: string;
  customerDocumentType?: CustomerDocumentType | '';
  customerDniRuc: string;
  customerPhone: string;
  customerAddress: string;
  customerDistrict: string;
  customerProvince: string;
  salesChannel: string;
  sellerName: string;
}

export type CustomerEditField = keyof CustomerEditFormValues;

export interface CustomerEditValidationResult {
  valid: boolean;
  errors: Partial<Record<CustomerEditField, string>>;
  normalized: CustomerEditFormValues;
}

export type ChannelBrand =
  | 'instagram'
  | 'tiktok'
  | 'facebook'
  | 'whatsapp'
  | 'web'
  | 'tienda'
  | 'redes'
  | 'unknown';

export interface ChannelBrandInfo {
  brand: ChannelBrand;
  label: string;
  channelCode: string | null;
  sellerName: string | null;
}

export interface OrderPaymentStatusInfo {
  isPaid: boolean;
  label: 'Pagado' | 'Pendiente de pago';
  paidAt: string | null;
  amountFormatted: string;
}

export interface CronStatusPayload {
  enabled?: boolean;
  nextRunAt?: string | number | null;
  nextSyncAt?: string | number | null;
  remainingSeconds?: number | null;
  secondsRemaining?: number | null;
  intervalMs?: number | null;
  intervalSeconds?: number | null;
  lastRunAt?: string | number | null;
}

export interface OrderHeaderSummary {
  title: string;
  subtitle: string;
}

export interface OrderChannelDisplay {
  channelCode: 'WEB' | 'REDES' | 'TIENDA' | string | null;
  channelLabel: string;
  sellerName: string | null;
}

function formatCarrierLabel(carrier?: string): string {
  if (carrier === 'olva') return 'Olva Courier';
  if (carrier === 'recojo') return 'Recojo en Tienda FUSE';
  if (carrier === 'shalom') return 'Shalom Pro';
  return '—';
}

/**
 * Validates Shalom's 4-digit manual pickup clave:
 * - Exactly 4 numeric digits
 * - Not all identical digits (e.g. 1111)
 * - Not 4 consecutive ascending or descending digits (e.g. 1234 / 4321)
 * - Not a calendar year between 1900 and 2100
 */
export function validateShalomClave(raw: unknown): ShalomClaveValidationResult {
  const s = String(raw ?? '').trim();
  if (!s) {
    return {
      valid: false,
      error: 'La clave Shalom de 4 dígitos es obligatoria.',
    };
  }
  if (!/^\d{4}$/.test(s)) {
    return {
      valid: false,
      error: 'La clave Shalom debe tener exactamente 4 dígitos numéricos.',
    };
  }
  if (new Set(s).size === 1) {
    return {
      valid: false,
      error: 'La clave Shalom no puede tener los 4 dígitos iguales (ej. 1111).',
    };
  }
  const d = s.split('').map(Number);
  const asc = d[1] === d[0] + 1 && d[2] === d[1] + 1 && d[3] === d[2] + 1;
  const desc = d[1] === d[0] - 1 && d[2] === d[1] - 1 && d[3] === d[2] - 1;
  if (asc || desc) {
    return {
      valid: false,
      error: 'La clave Shalom no puede ser una secuencia consecutiva (ej. 1234 o 4321).',
    };
  }
  const n = Number(s);
  if (n >= 1900 && n <= 2100) {
    return {
      valid: false,
      error: 'La clave Shalom no puede corresponder a un año entre 1900 y 2100.',
    };
  }
  return { valid: true, error: null };
}

export function isValidShalomClave(raw: unknown): boolean {
  return validateShalomClave(raw).valid;
}

/**
 * Normalizes an Olva courier guide number by appending the 2-digit year suffix
 * (e.g. `3275316` -> `3275316-26`) when not already present (`-\d{2,4}`).
 */
export function formatOlvaGuideNumber(
  guide: string | null | undefined,
  referenceDate: Date = new Date(),
): string {
  const clean = String(guide ?? '').trim();
  if (!clean) return '';
  if (/-\d{2,4}$/.test(clean)) return clean;
  const shortYear = String(referenceDate.getFullYear()).slice(-2);
  return `${clean}-${shortYear}`;
}

/**
 * Builds the official Olva tracking URL with `-26` guide normalization and
 * optional `fuseOrder` query param for FUSE x Olva automatic sync.
 */
export function buildOlvaTrackingUrl(
  guide: string | null | undefined,
  orderNumber?: string | null,
  referenceDate: Date = new Date(),
): string | null {
  const formatted = formatOlvaGuideNumber(guide, referenceDate);
  if (!formatted) return null;
  const order = String(orderNumber ?? '').trim();
  const base = `https://tracking.olvacourier.com/?q=${encodeURIComponent(formatted)}`;
  return order ? `${base}&fuseOrder=${encodeURIComponent(order)}` : base;
}

/**
 * Formats detail header title and subtitle so BSale serial (e.g. B128-416) is
 * primary whenever emitted, with Shopify/internal orderNumber as secondary.
 */
export function formatOrderHeaderSummary(input: {
  bsaleSerialNumber?: string | null;
  orderNumber: string;
  channelLabel?: string | null;
}): OrderHeaderSummary {
  const serial = String(input.bsaleSerialNumber ?? '').trim();
  const orderNumber = String(input.orderNumber ?? '').trim();
  const channel = String(input.channelLabel ?? '').trim();
  const channelSuffix = channel && channel !== '—' ? ` · ${channel}` : '';
  return {
    title: serial ? `Registro de Ventas · ${serial}` : 'Registro de Ventas',
    subtitle: `Pedido ${orderNumber}${channelSuffix}`,
  };
}

export function formatCountdownMmSs(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function parseTimestampMs(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1e12 ? raw : raw * 1000;
  }
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Resolves remaining seconds until the next BSale cron sync, degrading to null
 * when timing metadata is unavailable or disabled.
 */
export function resolveCronRemainingSeconds(
  payload: CronStatusPayload | null | undefined,
  fetchedAtMs: number,
  nowMs: number,
): number | null {
  if (!payload || payload.enabled === false) return null;

  const rawRem =
    typeof payload.remainingSeconds === 'number' && Number.isFinite(payload.remainingSeconds)
      ? payload.remainingSeconds
      : typeof payload.secondsRemaining === 'number' && Number.isFinite(payload.secondsRemaining)
        ? payload.secondsRemaining
        : null;
  if (rawRem !== null) {
    const elapsed = Math.max(0, Math.floor((nowMs - fetchedAtMs) / 1000));
    return Math.max(0, Math.floor(rawRem) - elapsed);
  }

  const nextMs = parseTimestampMs(payload.nextRunAt ?? payload.nextSyncAt);
  if (nextMs !== null) {
    return Math.max(0, Math.floor((nextMs - nowMs) / 1000));
  }

  const lastMs = parseTimestampMs(payload.lastRunAt);
  const intervalMs =
    typeof payload.intervalMs === 'number' && Number.isFinite(payload.intervalMs)
      ? payload.intervalMs
      : typeof payload.intervalSeconds === 'number' && Number.isFinite(payload.intervalSeconds)
        ? payload.intervalSeconds * 1000
        : null;
  if (lastMs !== null && intervalMs !== null && intervalMs > 0) {
    return Math.max(0, Math.floor((lastMs + intervalMs - nowMs) / 1000));
  }

  return null;
}

export interface HelperFetchResponse {
  ok: boolean;
  json: () => Promise<any>;
}

export type HelperFetchFn = (url: string, init?: RequestInit) => Promise<HelperFetchResponse>;

/**
 * Resolves an order by uuid from the initial list, falling back to
 * GET /api/sales/orders/:id for orders outside page 1.
 */
export async function resolveOrderByUuid<T extends { id: string }>(params: {
  uuid: string;
  initialOrders: T[];
  fetchFn: HelperFetchFn;
}): Promise<T | null> {
  const fromList = params.initialOrders.find((o) => o.id === params.uuid) || null;
  if (fromList) return fromList;
  try {
    const res = await params.fetchFn(`/api/sales/orders/${encodeURIComponent(params.uuid)}`, {
      credentials: 'include',
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (data && typeof data === 'object' && typeof data.id === 'string') {
      return data as T;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolves a shipment for an order from the initial 50-row list, falling back to
 * GET /api/shipping/shipments?orderNumber=... when the order is on page 2+.
 */
export async function resolveShipmentForOrder<T extends { orderNumber: string }>(params: {
  orderNumber: string;
  initialShipments: T[];
  fetchFn: HelperFetchFn;
}): Promise<T | null> {
  const targetOrderNumber = String(params.orderNumber ?? '').trim();
  if (!targetOrderNumber) return null;

  const fromList =
    params.initialShipments.find((s) => s.orderNumber === targetOrderNumber) || null;
  if (fromList) return fromList;

  try {
    const res = await params.fetchFn(
      `/api/shipping/shipments?orderNumber=${encodeURIComponent(targetOrderNumber)}`,
      { credentials: 'include' },
    );
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    const items: T[] = Array.isArray(data?.items) ? data.items : [];
    return items.find((s) => s.orderNumber === targetOrderNumber) || null;
  } catch {
    return null;
  }
}

function stripShalomNoise(raw: string): string {
  return raw
    .replace(/·.*$/g, '')
    .replace(/\(?\s*recojo\s+en\s+(?:agencia|sucursal|tienda)\s*\)?/gi, ' ')
    .replace(/\(?\s*agencia\s+shalom\s*\)?/gi, ' ')
    .replace(/^[\s:,\-–—·.]+|[\s:,\-–—·]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts a clean Shalom agency search hint from explicit `agencyHint`,
 * free-text `address` (portion after `SHALOM` stripped of pickup noise),
 * or falls back to `district`.
 */
export function extractShalomAgencySearchHint(
  address?: string | null,
  district?: string | null,
  agencyHint?: string | null,
): string {
  const cleanExplicit = stripShalomNoise(String(agencyHint ?? '').trim());
  if (cleanExplicit) return cleanExplicit;

  const rawAddress = String(address ?? '').trim();
  const shalomMatch = /\bSHALOM\b[\s:,\-–—]*(.+)$/i.exec(rawAddress);
  if (shalomMatch?.[1]) {
    const extracted = stripShalomNoise(shalomMatch[1]);
    if (extracted) return extracted;
  }

  return String(district ?? '').trim();
}

function normalizeHintTokenText(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Ranks Shalom destination agencies against a free-text search hint.
 */
export function findMatchingShalomAgencies<T extends { searchKey: string }>(
  agencies: T[],
  hint: string,
  limit = 3,
): T[] {
  const normHint = normalizeHintTokenText(hint);
  if (!normHint) return [];

  const allTokens = normHint.split(' ').filter((t) => t.length >= 2);
  const meaningfulTokens = allTokens.filter(
    (t) => t.length >= 3 && !['av', 'jr', 'mz', 'lt', 'urb', 'ref', 'en', 'de', 'la', 'el'].includes(t),
  );
  const tokens = meaningfulTokens.length > 0 ? meaningfulTokens : allTokens;
  if (tokens.length === 0) return [];

  const scored: Array<{ agency: T; score: number; fullMatch: boolean }> = [];
  for (const agency of agencies) {
    const key = normalizeHintTokenText(agency.searchKey);
    let score = 0;
    for (const token of tokens) {
      if (key.includes(token)) score += 1;
    }
    if (score > 0) {
      scored.push({
        agency,
        score,
        fullMatch: score === tokens.length,
      });
    }
  }

  scored.sort((a, b) => {
    if (a.fullMatch !== b.fullMatch) return a.fullMatch ? -1 : 1;
    return b.score - a.score;
  });

  return scored.slice(0, limit).map((s) => s.agency);
}

/**
 * Validates Shalom's 4-char alphanumeric portal code (securityCode).
 */
export function isValidShalomSecurityCode(raw: unknown): boolean {
  return /^[A-Za-z0-9]{4}$/.test(String(raw ?? '').trim());
}

/**
 * Validates Olva's 4-digit numeric pickup PIN for Tienda / Agente (O) deliveries.
 */
export function isValidOlvaPin(raw: unknown): boolean {
  return /^\d{4}$/.test(String(raw ?? '').trim());
}

const OLVA_HINT_STOPWORDS = new Set([
  'av',
  'jr',
  'mz',
  'lt',
  'urb',
  'ref',
  'en',
  'de',
  'la',
  'el',
  'del',
  'los',
  'las',
  'olva',
  'courier',
  'agencia',
  'tienda',
  'agente',
  'recojo',
  'sucursal',
  'sede',
  'oficina',
  'calle',
  'pasaje',
  'nro',
  'num',
  'peru',
]);

/**
 * Finds a uniquely/strongly matching Olva office (Tienda / Agente) from a
 * free-text address or hint (e.g. "Real Plaza Santa Clara" -> officeId "755").
 * Returns null for ambiguous or generic street addresses to avoid false guesses.
 */
export function findBestOlvaOfficeMatch<
  T extends { officeId: string; name: string; address?: string; label?: string; searchKey: string },
>(offices: T[], hintText?: string | null): T | null {
  const rawHint = normalizeHintTokenText(String(hintText ?? ''));
  if (!rawHint || offices.length === 0) return null;

  const hintTokens = rawHint
    .split(' ')
    .filter((t) => t.length >= 3 && !OLVA_HINT_STOPWORDS.has(t));
  if (hintTokens.length === 0) return null;

  const scored: Array<{ office: T; score: number }> = [];
  for (const office of offices) {
    const normName = normalizeHintTokenText(office.name);
    const cleanName = normName
      .replace(/^(?:tienda|agente|agencia|olva)\s+/g, '')
      .trim();
    const normKey = normalizeHintTokenText(
      office.searchKey || `${office.name} ${office.address ?? ''} ${office.label ?? ''}`,
    );

    let score = 0;

    if (cleanName.length >= 4 && rawHint.includes(cleanName)) {
      score = Math.max(score, 100 + cleanName.length);
    }

    const cleanNameTokens = cleanName
      .split(' ')
      .filter((t) => t.length >= 3 && !OLVA_HINT_STOPWORDS.has(t));
    if (cleanNameTokens.length >= 2) {
      const covered = cleanNameTokens.filter((t) => rawHint.includes(t)).length;
      if (covered === cleanNameTokens.length) {
        score = Math.max(score, 80 + cleanNameTokens.length * 5);
      }
    }

    if (hintTokens.length >= 2) {
      const keyHits = hintTokens.filter((t) => normKey.includes(t)).length;
      const nameHits = hintTokens.filter((t) => cleanName.includes(t)).length;
      if (keyHits === hintTokens.length && nameHits >= 2) {
        score = Math.max(score, 50 + nameHits * 5);
      }
    }

    if (score >= 50) {
      scored.push({ office, score });
    }
  }

  if (scored.length === 0) return null;
  scored.sort((a, b) => b.score - a.score);

  const [top, second] = scored;
  if (!second) return top.office;
  if (top.score >= 100 && top.score > second.score) return top.office;
  if (top.score - second.score >= 15) return top.office;
  return null;
}

/**
 * Composes an honest WhatsApp / client message adapted per courier:
 * - Recojo: store pickup instructions, no guide or PIN/clave.
 * - Olva Domicilio: order/guide number + Olva tracking URL (never PIN/clave).
 * - Olva Tienda/Agente (deliveryMode === 'courier_branch'): agency pickup info,
 *   tracking number + URL, and 4-digit Clave de recojo when present.
 * - Shalom: order/guide number, Código (securityCode) and Clave (4-digit manual clave)
 *   kept strictly separate (never derived from DNI or substituted by securityCode).
 */
export function composeClientMessage(
  order: ClientMessageOrderInput,
  carrier: string,
  destination: string,
  referenceDate: Date = new Date(),
): string {
  const customerName = String(order.customerName ?? '').trim() || 'cliente';
  const orderNumber = String(order.orderNumber ?? '').trim();
  const dest = String(destination ?? '').trim();

  if (carrier === 'recojo') {
    return `Hola ${customerName}, tu pedido ${orderNumber} se recoge en Tienda FUSE · Los Olivos (Oficina 3). Te avisaremos cuando esté listo para recoger. — FUSE Apparel`;
  }

  const rawGuide = String(order.shippingGuideNumber ?? '').trim();
  const guide = carrier === 'olva' ? formatOlvaGuideNumber(rawGuide, referenceDate) : rawGuide;
  const securityCode = String(order.shippingSecurityCode ?? '').trim();
  const shalomClave = String(order.shippingShalomClave ?? order.shalomClave ?? '').trim();

  if (carrier === 'olva') {
    const trackingValue = guide || '(pendiente de emisión)';
    if (order.deliveryMode === 'courier_branch') {
      const agencyName = String(order.deliveryBranchName ?? '').trim() || dest;
      const olvaPin = isValidOlvaPin(securityCode) ? securityCode : '';
      const detailLines: string[] = [];
      if (agencyName) {
        detailLines.push(`Agencia de recojo: ${agencyName}`);
      }
      detailLines.push(`Número de tracking: ${trackingValue}`);
      if (olvaPin) {
        detailLines.push(`Clave de recojo: ${olvaPin}`);
      }
      detailLines.push('Tiempo estimado de entrega: 48 a 72 horas hábiles.');
      return [
        'Hola, My G 🔥',
        '',
        'Te escribimos de parte del área de envíos de FUSE para informarte que tu pedido será enviado para recojo en agencia OLVA COURIER.',
        '',
        ...detailLines,
        '',
        'Puedes realizar el seguimiento de tu pedido ingresando al siguiente enlace:',
        '',
        'https://tracking.olvaexpress.pe/',
        '',
        '¡Gracias por confiar en FUSE! 🖤',
      ].join('\n');
    }
    return [
      'Hola, My G 🔥',
      '',
      'Te escribimos de parte del área de envíos de FUSE para informarte que tu pedido será enviado mediante OLVA COURIER.',
      '',
      `Número de tracking: ${trackingValue}`,
      'Tiempo estimado de entrega: 48 a 72 horas hábiles.',
      '',
      'Puedes realizar el seguimiento de tu pedido ingresando al siguiente enlace:',
      '',
      'https://tracking.olvaexpress.pe/',
      '',
      '¡Gracias por confiar en FUSE! 🖤',
    ].join('\n');
  }

  if (carrier === 'shalom') {
    const detailLines: string[] = [];
    if (guide) {
      detailLines.push(`Número de Orden: ${guide}`);
    }
    if (securityCode) {
      detailLines.push(`Código: ${securityCode}`);
    }
    if (shalomClave) {
      detailLines.push(`Clave: ${shalomClave}`);
    }
    if (detailLines.length === 0) {
      detailLines.push('Número de Orden: (pendiente de emisión)');
    }
    return [
      'Hola, My G 🔥',
      '',
      'Te escribimos de parte del área de envíos de FUSE para informarte que tu pedido fue enviado mediante SHALOM.',
      '',
      'Tiempo estimado de entrega: 48 a 72 horas hábiles.',
      ...detailLines,
      '',
      'Puedes realizar el seguimiento de tu pedido ingresando al siguiente enlace:',
      '',
      'https://rastrea.shalom.pe/',
      '',
      '¡Gracias por confiar en FUSE! 🖤',
    ].join('\n');
  }

  const guidePart = guide
    ? `Tu guía: ${guide}.`
    : 'La guía de seguimiento te la compartiremos al emitirla.';
  return `Hola ${customerName}, tu pedido ${orderNumber} viaja con ${formatCarrierLabel(carrier)}. ${guidePart}${dest ? ` Destino: ${dest}.` : ''} — FUSE Apparel`;
}

/**
 * Normalizes sales channel and network seller display for the detail card.
 */
export function resolveOrderChannelDisplay(input: {
  salesChannel?: string | null;
  channel?: string | null;
  sellerName?: string | null;
}): OrderChannelDisplay {
  const rawChannel = String(input.salesChannel ?? input.channel ?? '').trim().toUpperCase();
  const channelCode = rawChannel || null;
  const sellerName = String(input.sellerName ?? '').trim() || null;
  return {
    channelCode,
    channelLabel: channelCode ?? '—',
    sellerName,
  };
}

export interface BsaleRedesDisplay {
  show: boolean;
  brand: ChannelBrand;
  channelLabel: string | null;
  sellerName: string | null;
}

const BSALE_FLOW_DOCUMENT_TYPES = new Set([45, 49, 50, 51]);

/**
 * Direct BSale documents outside FUSE operational shipping/pickup flows:
 * true ONLY when source === 'BSALE' and documentTypeId is NOT 45/50 (shipping)
 * and NOT 49/51 (pickup). Docs 45 (VENTA ENVIO) and 51 (RT LN) ALWAYS enter
 * the FUSE operational flow.
 */
export function isBsaleNoFlowOrder(order: {
  source?: string | null;
  documentTypeId?: number | null;
}): boolean {
  if (String(order.source ?? '').trim().toUpperCase() !== 'BSALE') return false;
  return !BSALE_FLOW_DOCUMENT_TYPES.has(Number(order.documentTypeId));
}

/**
 * Detects the social network or sales channel brand for iconography and badges.
 * Maps BSale abbreviations (ING/IG -> Instagram, WSP/WA -> WhatsApp, FB -> Facebook,
 * TT/TK -> TikTok) to clean human labels.
 */
export function detectChannelBrand(input: {
  salesChannel?: string | null;
  channel?: string | null;
  sellerName?: string | null;
}): ChannelBrandInfo {
  const { channelCode, channelLabel, sellerName } = resolveOrderChannelDisplay(input);
  const combined = `${String(input.salesChannel ?? '')} ${String(input.sellerName ?? '')} ${String(input.channel ?? '')}`
    .toLowerCase()
    .trim();

  if (/\b(instagram|insta|ing|ig)\b|@ig/.test(combined)) {
    return { brand: 'instagram', label: 'Instagram', channelCode, sellerName };
  }
  if (/\b(tiktok|tik\s*tok|tt|tk)\b/.test(combined)) {
    return { brand: 'tiktok', label: 'TikTok', channelCode, sellerName };
  }
  if (/\b(facebook|fb|meta)\b/.test(combined)) {
    return { brand: 'facebook', label: 'Facebook', channelCode, sellerName };
  }
  if (/\b(whatsapp|wsp|wa)\b/.test(combined)) {
    return { brand: 'whatsapp', label: 'WhatsApp', channelCode, sellerName };
  }
  if (channelCode === 'TIENDA' || /\b(tienda|mostrador|pos|store)\b/.test(combined)) {
    return { brand: 'tienda', label: channelLabel, channelCode, sellerName };
  }
  if (channelCode === 'WEB' || /\b(web|shopify|online|ecommerce)\b/.test(combined)) {
    return { brand: 'web', label: channelLabel, channelCode, sellerName };
  }
  if (channelCode === 'REDES' || /\b(redes|social)\b/.test(combined)) {
    return { brand: 'redes', label: channelLabel, channelCode, sellerName };
  }
  return { brand: 'unknown', label: channelLabel, channelCode, sellerName };
}

/**
 * Resolves social channel + network seller display strictly for BSALE REDES orders.
 * Never shows generic "REDES" when salesChannel is null/REDES, and never clutters
 * Shopify/WEB or Tienda orders.
 */
export function resolveBsaleRedesDisplay(input: {
  source?: string | null;
  channel?: string | null;
  salesChannel?: string | null;
  sellerName?: string | null;
}): BsaleRedesDisplay {
  const isBsale = String(input.source ?? '').trim().toUpperCase() === 'BSALE';
  const isRedesChannel = String(input.channel ?? '').trim().toUpperCase() === 'REDES';
  const rawSalesChannel = String(input.salesChannel ?? '').trim().toUpperCase();
  const hasSpecificSalesChannel = Boolean(rawSalesChannel && rawSalesChannel !== 'REDES');

  const brandInfo = detectChannelBrand(input);
  const channelLabel = hasSpecificSalesChannel ? brandInfo.label : null;
  const sellerName = brandInfo.sellerName;

  if (!isBsale || !isRedesChannel) {
    return {
      show: false,
      brand: brandInfo.brand,
      channelLabel: null,
      sellerName: null,
    };
  }

  return {
    show: Boolean(channelLabel || sellerName),
    brand: brandInfo.brand,
    channelLabel,
    sellerName,
  };
}

/**
 * Derives clear order payment status from paidAt and grossTotalPen.
 */
export function deriveOrderPaymentStatus(input: {
  paidAt?: string | null;
  grossTotalPen?: string | number | null;
}): OrderPaymentStatusInfo {
  const rawPaidAt = String(input.paidAt ?? '').trim();
  const isPaid = Boolean(rawPaidAt && rawPaidAt !== 'null' && rawPaidAt !== 'undefined' && rawPaidAt !== '—');
  const rawAmount = String(input.grossTotalPen ?? '').trim();
  const amountFormatted = rawAmount ? `S/ ${rawAmount}` : '—';
  return {
    isPaid,
    label: isPaid ? 'Pagado' : 'Pendiente de pago',
    paidAt: isPaid ? rawPaidAt : null,
    amountFormatted,
  };
}

/**
 * Validates and normalizes editable fields in the "Datos del pedido" card.
 */
export function validateCustomerEditForm(
  form: CustomerEditFormValues,
): CustomerEditValidationResult {
  const normalizedDocType = normalizeCustomerDocumentType(form.customerDocumentType) ?? '';
  const normalized: CustomerEditFormValues = {
    customerName: String(form.customerName ?? '').trim().replace(/\s+/g, ' '),
    customerDocumentType: normalizedDocType,
    customerDniRuc: normalizeCustomerDocumentNumber(form.customerDniRuc).replace(/[^A-Z0-9]/g, ''),
    customerPhone: String(form.customerPhone ?? '').trim(),
    customerAddress: String(form.customerAddress ?? '').trim(),
    customerDistrict: String(form.customerDistrict ?? '').trim(),
    customerProvince: String(form.customerProvince ?? '').trim(),
    salesChannel: String(form.salesChannel ?? '').trim().toUpperCase(),
    sellerName: String(form.sellerName ?? '').trim().replace(/\s+/g, ' '),
  };

  const errors: Partial<Record<CustomerEditField, string>> = {};

  if (!normalized.customerName) {
    errors.customerName = 'El nombre del cliente es obligatorio.';
  } else if (normalized.customerName.length < 3 || /^\d+$/.test(normalized.customerName)) {
    errors.customerName = 'Ingresa un nombre válido (mínimo 3 caracteres).';
  }

  if (!normalized.customerDniRuc) {
    errors.customerDniRuc = 'El número de documento es obligatorio.';
  } else {
    const checkedDoc = validateCustomerDocument(
      normalized.customerDniRuc,
      normalizedDocType || undefined,
    );
    if (!checkedDoc.valid) {
      errors.customerDniRuc = checkedDoc.error || 'Documento inválido.';
    } else {
      normalized.customerDocumentType = checkedDoc.documentType ?? '';
      normalized.customerDniRuc = checkedDoc.documentNumber ?? normalized.customerDniRuc;
    }
  }

  if (normalized.customerPhone) {
    const phoneDigits = normalized.customerPhone.replace(/\D/g, '');
    if (phoneDigits.length < 9) {
      errors.customerPhone = 'El teléfono debe tener al menos 9 dígitos.';
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    normalized,
  };
}

export interface DestinationOrderInput {
  shippingServiceVariantId?: number | null;
  customerProvince?: string | null;
  customerDistrict?: string | null;
  deliveryBranchDepartment?: string | null;
}

export interface CarrierPreselectionOrderInput {
  shippingCarrier?: string | null;
  customerCarrierHint?: string | null;
  shippingServiceVariantId?: number | null;
}

const PERU_PROVINCE_DEPARTMENTS = new Set<string>([
  'amazonas',
  'ancash',
  'apurimac',
  'arequipa',
  'ayacucho',
  'cajamarca',
  'cusco',
  'cuzco',
  'huancavelica',
  'huanuco',
  'ica',
  'junin',
  'la libertad',
  'lambayeque',
  'loreto',
  'madre de dios',
  'moquegua',
  'pasco',
  'piura',
  'puno',
  'san martin',
  'tacna',
  'tumbes',
  'ucayali',
]);

const LIMA_PROVINCIAS_TOKENS = new Set<string>([
  'barranca',
  'cajatambo',
  'canta',
  'canete',
  'huaral',
  'huarochiri',
  'huaura',
  'oyon',
  'yauyos',
  'huacho',
  'chancay',
  'paramonga',
  'pativilca',
  'supe',
  'mala',
  'imperial',
  'san vicente de canete',
  'matucana',
]);

function normalizeLocationValue(raw?: string | null): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

function isLimaOrCallaoProvinceLabel(normalized: string): boolean {
  if (normalized === 'lima' || normalized === 'callao') return true;
  if (/^lima\s*\((provincia|departamento)\)$/.test(normalized)) return true;
  if (
    normalized === 'lima metropolitana' ||
    normalized === 'provincia constitucional del callao'
  ) {
    return true;
  }
  return false;
}

function extractLocationSegments(raw?: string | null): string[] {
  const normalized = normalizeLocationValue(raw);
  if (!normalized) return [];
  return normalized
    .split(/[/,\-–—·;|()]+/)
    .map((segment) => segment.replace(/^[.\s]+|[.\s]+$/g, '').replace(/\s+/g, ' '))
    .filter(Boolean);
}

/**
 * Classifies whether a shipping destination is outside Lima Metropolitana / Callao
 * ("Envío a Provincia"). Handles Shopify variant 454, province candidates,
 * BSale composite district strings (comma/slash/dash/paren formats), and
 * Lima Provincias (Barranca, Huaura, Huaral, Chancay, Cañete, etc.) while
 * keeping Lima Metropolitana & Callao districts as "Envío a Lima".
 */
export function isProvinciaDestination(
  order: DestinationOrderInput,
  destinationProvince?: string | null,
): boolean {
  if (order.shippingServiceVariantId === 454) return true;

  const provinceCandidates = [
    order.customerProvince,
    order.deliveryBranchDepartment,
    destinationProvince,
  ];

  let isExplicitLimaMetro = false;

  for (const candidate of provinceCandidates) {
    const normalized = normalizeLocationValue(candidate);
    if (!normalized) continue;
    if (normalized === 'lima provincias') return true;
    if (normalized === 'lima metropolitana') {
      isExplicitLimaMetro = true;
      continue;
    }
    if (!isLimaOrCallaoProvinceLabel(normalized)) return true;
  }

  const districtSegments = extractLocationSegments(order.customerDistrict);
  for (const segment of districtSegments) {
    if (segment === 'lima provincias') return true;
    if (PERU_PROVINCE_DEPARTMENTS.has(segment)) return true;
    if (!isExplicitLimaMetro && LIMA_PROVINCIAS_TOKENS.has(segment)) return true;
  }

  return false;
}

/**
 * Resolves the preselected shipping carrier in priority order:
 * 1. shipmentPreferredCarrier ('shalom' | 'olva')
 * 2. order.shippingCarrier ('shalom' | 'olva')
 * 3. order.customerCarrierHint (/\bshalom\b/ -> 'shalom', /\bolva\b/ -> 'olva')
 * 4. order.shippingServiceVariantId === 454 ? 'shalom' : 'olva'
 */
export function resolvePreselectedCarrier(
  order: CarrierPreselectionOrderInput,
  shipmentPreferredCarrier?: string | null,
): 'shalom' | 'olva' {
  const preferred = String(shipmentPreferredCarrier ?? '').trim().toLowerCase();
  if (preferred === 'shalom' || preferred === 'olva') return preferred;

  const persisted = String(order.shippingCarrier ?? '').trim().toLowerCase();
  if (persisted === 'shalom' || persisted === 'olva') return persisted;

  const hint = String(order.customerCarrierHint ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');
  if (/\bshalom\b/.test(hint)) return 'shalom';
  if (/\bolva\b/.test(hint)) return 'olva';

  return order.shippingServiceVariantId === 454 ? 'shalom' : 'olva';
}

/**
 * Resolves the preselected tariff zone ('provincia' | 'lima') from destination metadata.
 */
export function resolvePreselectedZona(
  order: DestinationOrderInput,
  destinationProvince?: string | null,
): 'lima' | 'provincia' {
  return isProvinciaDestination(order, destinationProvince) ? 'provincia' : 'lima';
}

const PRE_DISPATCH_REVERTABLE_STATES = new Set(['QUOTE_CONFIRMED', 'GUIDE_EMITTED', 'PREPARED']);
const FINAL_FLOW_STATES = new Set(['DISPATCHED', 'DELIVERED_STORE']);

export interface PreDispatchFlowGuardInput {
  shippingFlowState?: string | null;
  shippingDispatchSerial?: string | null;
  isBsaleVoided?: boolean;
  isDirectStore?: boolean;
  isBsaleNoFlow?: boolean;
  deliveryMode?: string | null;
  documentTypeId?: number | null;
  isPickup?: boolean;
}

/**
 * True when the operator may revert the operational shipping/pickup flow back
 * to phase 1 (pre-quote / pre-prepare). Strictly forbidden once dispatched or
 * delivered in store (BSale DC01 cross) or on voided/no-flow sales.
 */
const SHIPPING_OVERRIDE_MODES_SET = new Set([
  'shipping_override',
  'home_delivery',
  'courier_branch',
]);
const ADMIN_ROLE_SET = new Set(['SA', 'SUPER_ADMIN', 'OW', 'OWNER', 'ADMIN']);

export function canRevertShippingFlow(input: PreDispatchFlowGuardInput): boolean {
  if (input.isBsaleVoided || input.isDirectStore || input.isBsaleNoFlow) return false;
  if (String(input.shippingDispatchSerial ?? '').trim()) return false;
  const flow = String(input.shippingFlowState ?? '').trim();
  if (FINAL_FLOW_STATES.has(flow)) return false;
  const mode = String(input.deliveryMode ?? '').trim().toLowerCase();
  const isNativeRt = input.documentTypeId === 49 || input.documentTypeId === 51;
  const switchedToPickup = mode === 'store_pickup' && !isNativeRt;
  const switchedToShipping = SHIPPING_OVERRIDE_MODES_SET.has(mode) && isNativeRt;
  return PRE_DISPATCH_REVERTABLE_STATES.has(flow) || switchedToPickup || switchedToShipping;
}

/**
 * True when an active shipping order (doc 45 or 50) still before BSale
 * dispatch may be operationally switched to Store Pickup without voiding its
 * fiscal document.
 */
export function canSwitchShippingToPickup(input: PreDispatchFlowGuardInput): boolean {
  if (input.isBsaleVoided || input.isDirectStore || input.isBsaleNoFlow) return false;
  if (input.isPickup) return false;
  if (String(input.deliveryMode ?? '').trim().toLowerCase() === 'store_pickup') return false;
  if (input.documentTypeId !== 45 && input.documentTypeId !== 50) return false;
  if (String(input.shippingDispatchSerial ?? '').trim()) return false;
  const flow = String(input.shippingFlowState ?? '').trim();
  if (FINAL_FLOW_STATES.has(flow)) return false;
  return true;
}

/**
 * True when ANY pre-delivery Store Pickup order (doc 49 Shopify Web RT OR
 * doc 51 BSale Redes RT LN) may be operationally switched to Courier Shipping
 * without voiding its fiscal BSale document.
 */
export function canSwitchPickupToShipping(input: PreDispatchFlowGuardInput): boolean {
  if (input.isBsaleVoided || input.isDirectStore || input.isBsaleNoFlow) return false;
  if (!input.isPickup) return false;
  if (input.documentTypeId !== 49 && input.documentTypeId !== 51) return false;
  if (String(input.shippingDispatchSerial ?? '').trim()) return false;
  const flow = String(input.shippingFlowState ?? '').trim();
  if (FINAL_FLOW_STATES.has(flow)) return false;
  return true;
}

/**
 * True ONLY for ADMIN/OWNER (Soporte TI / Dirección) when an active order is
 * already DISPATCHED / DELIVERED_STORE or has a BSale DC01 serial, allowing
 * controlled BSale shipping void (`DELETE /v1/shippings/:id.json`) + revert.
 */
export function canVoidDispatchAndRevert(
  input: PreDispatchFlowGuardInput & { userRole?: string | null },
): boolean {
  if (input.isBsaleVoided || input.isDirectStore || input.isBsaleNoFlow) return false;
  const role = String(input.userRole ?? '').trim().toUpperCase();
  if (!ADMIN_ROLE_SET.has(role)) return false;
  const flow = String(input.shippingFlowState ?? '').trim();
  return FINAL_FLOW_STATES.has(flow) || Boolean(String(input.shippingDispatchSerial ?? '').trim());
}
