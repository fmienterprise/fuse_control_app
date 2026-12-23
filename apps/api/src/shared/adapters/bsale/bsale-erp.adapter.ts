import { Injectable } from '@nestjs/common';
import {
  IErpPort,
  ErpStockItem,
  ErpVariantPriceItem,
  ErpStockHistoryQuery,
  ErpStockHistoryItem,
  ErpStockMovementType,
  BsaleSalesDocumentInput,
  BsaleDocumentEmissionResult,
  BsaleClientResolutionInput,
  BsaleDocumentAttributeRead,
  BsaleDocumentObservationRead,
  BsaleDocumentShippingInput,
  BsaleDocumentShippingResult,
  BsaleDocumentVoidInput,
  BsaleDocumentVoidResult,
  BsaleDocumentVoidState,
} from '../../ports/erp.port';
import {
  BsaleEmissionProfile,
  BsaleEmissionProfileResolver,
  loadBsaleEmissionProfile,
  requireCompleteProfile,
} from './bsale-emission-profile';
import { sanitizeBsaleErrorDetail } from './bsale-error-detail';
import { OfficialDniValidator } from '../dni/official-dni.validator';
import { DniValidatorPort } from '../../ports/dni-validation.port';

/** Fuente de ids: perfil descubierto (resolutor) o perfil dado (tests). */
export type BsaleProfileSource = BsaleEmissionProfile | BsaleEmissionProfileResolver;

function isProfileResolver(value: BsaleProfileSource): value is BsaleEmissionProfileResolver {
  return !!value && typeof (value as BsaleEmissionProfileResolver).resolve === 'function';
}

function utcMidnightSeconds(now = Date.now()): number {
  return Math.floor(now / 86400000) * 86400;
}

export interface BsaleHttpClient {
  get<T = any>(path: string): Promise<T>;
  post<T = any>(path: string, data: any): Promise<T>;
  /** Actualización parcial de documento (HU-004 espejo — reserva). */
  patch?<T = any>(path: string, data: any): Promise<T>;
  /** Actualización de documento (RES-CLI-002: PUT /documents/:id.json). */
  put?<T = any>(path: string, data: any): Promise<T>;
  /** Anulación de despacho BSale (DELETE /shippings/:id.json). */
  delete?<T = any>(path: string): Promise<T>;
}

export interface BsaleDocumentSummary {
  id: number;
  documentTypeId: number | null;
  sellerId: number | null;
  officeId: number | null;
  emissionDate: Date | null;
  status: number;
  total: number;
  serialNumber: string | null;
  number: number | null;
}

export interface BsaleListDocumentsParams {
  officeId: number;
  documentTypeIds: number[];
  since: Date;
  limit: number;
}

import {
  validateCustomerDocument,
  resolveBsaleClientFlags,
} from '@fuse/shared-types';
const DNI_8_REGEX = /^\d{8}$/;
/**
 * Un DNI/RUC de puros ceros es un marcador de posicion heredado, no un
 * documento valido: se rechaza antes de tocar BSale (fail-closed).
 */
const ALL_ZERO_CODE_REGEX = /^0+$/;

function isPlaceholderOrEmptyClientName(name: string): boolean {
  const trimmed = (name || '').trim();
  if (!trimmed) return true;
  if (/^\d+$/.test(trimmed)) return true;
  if (!/[a-zA-ZÀ-ÿ]/.test(trimmed)) return true;
  return false;
}

function parseReniecPersonName(
  payload: any,
): { firstName: string; lastName: string } | null {
  if (!payload || typeof payload !== 'object') return null;
  const candidates =
    payload.data && typeof payload.data === 'object' ? [payload.data, payload] : [payload];

  for (const record of candidates) {
    if (!record || typeof record !== 'object') continue;
    const nombres = String(
      record.nombres ?? record.first_name ?? record.firstName ?? '',
    ).trim();
    const paternal = String(
      record.apellidoPaterno ?? record.apellido_paterno ?? record.first_last_name ?? '',
    ).trim();
    const maternal = String(
      record.apellidoMaterno ?? record.apellido_materno ?? record.second_last_name ?? '',
    ).trim();
    const surnames = [paternal, maternal].filter(Boolean).join(' ').trim();
    if (nombres && surnames) {
      return { firstName: nombres, lastName: surnames };
    }

    const fullName = String(
      record.nombreCompleto ??
        record.nombre_completo ??
        record.full_name ??
        record.fullName ??
        record.name ??
        '',
    ).trim();
    if (fullName && !isPlaceholderOrEmptyClientName(fullName)) {
      return splitClientName(fullName);
    }
  }
  return null;
}

function splitClientName(name: string): { firstName: string; lastName: string } {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: 'CLIENTE', lastName: 'FUSE' };
  if (parts.length === 1) return { firstName: parts[0], lastName: parts[0] };
  return { firstName: parts.slice(0, -1).join(' '), lastName: parts[parts.length - 1] };
}

function idOf(value: any): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'object') {
    return value.id !== null && value.id !== undefined ? Number(value.id) : undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Cuerpo para PUT /documents/:id.json (RES-CLI-002): se parte del documento
 * actual (GET) y solo se fusionan los campos escribibles + el `comment`.
 * Los campos de solo lectura (number, serialNumber, state, totals, urls)
 * NO se reenvían.
 */
export function buildDocumentPutBody(document: any, comment: string): Record<string, any> {
  const source = document && typeof document === 'object' ? document : {};
  const body: any = { comment };
  const setIf = (key: string, value: any) => {
    if (value !== undefined && value !== null && value !== '') body[key] = value;
  };

  setIf(
    'documentTypeId',
    idOf(source.documentType) ??
      (source.documentTypeId !== undefined ? Number(source.documentTypeId) : undefined),
  );
  setIf('officeId', idOf(source.office) ?? (source.officeId !== undefined ? Number(source.officeId) : undefined));
  setIf('sellerId', idOf(source.seller) ?? (source.sellerId !== undefined ? Number(source.sellerId) : undefined));
  setIf('clientId', idOf(source.client) ?? (source.clientId !== undefined ? Number(source.clientId) : undefined));
  setIf('priceListId', idOf(source.priceList) ?? (source.priceListId !== undefined ? Number(source.priceListId) : undefined));
  setIf('dispatch', source.dispatch);
  setIf('declareSii', source.declareSii);
  setIf('salesId', source.salesId);
  // El API exige el identificador del documento en el body ("In data there is
  // no document token or number"): verificado en vivo contra la instancia
  // 18618 — el PUT solo pasa esa compuerta con `documentToken` + `number`.
  setIf('documentToken', source.token);
  setIf('token', source.token);
  setIf('number', source.number);

  if (Array.isArray(source.details) && source.details.length > 0) {
    body.details = source.details.map((detail: any) => ({
      variantId: idOf(detail.variant) ?? Number(detail.variantId),
      quantity: detail.quantity,
      netUnitValue: detail.netUnitValue,
      discount: detail.discount,
      taxId: detail.taxId ?? (detail.tax ? String(idOf(detail.tax)) : undefined) ?? '[1]',
    }));
  }

  if (Array.isArray(source.payments) && source.payments.length > 0) {
    body.payments = source.payments.map((payment: any) => ({
      paymentTypeId: idOf(payment.paymentType) ?? Number(payment.paymentTypeId),
      amount: payment.amount,
      recordDate:
        payment.recordDate ??
        (payment.createdAt
          ? Math.floor(new Date(payment.createdAt).getTime() / 1000)
          : Math.floor(Date.now() / 1000)),
    }));
  }

  return body;
}

const PAGE_LIMIT = 50;
const BSALE_DOCUMENT_EXPAND =
  '[details,payments,attributes,client,sellers,office,documentType]';

function unwrapExpandedArray(raw: unknown): any[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)) {
    return (raw as { items: any[] }).items;
  }
  return [];
}

function asExpandedObject(raw: unknown): Record<string, any> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, any>;
  }
  return {};
}
/**
 * Tope de paginas por busqueda de documentos: acota la tasa contra BSale y
 * evita bucles. Al agotarlo sin cerrar el `count`, la busqueda se declara
 * TRUNCADA: nunca se devuelve una coleccion parcial como si fuera completa.
 */
export const MAX_SEARCH_PAGES = 400;
/** Redacta secretos y acota el detalle de un error de BSale. */
export { sanitizeBsaleErrorDetail };

/** Construye el mensaje fail-closed de una lectura fallida (con request-id). */
export function buildBsaleReadFailedMessage(path: string, err: any): string {
  const parts = [
    `BSALE_READ_FAILED: GET ${path} -> ${sanitizeBsaleErrorDetail(err?.message || err)}`,
  ];
  const status = err?.status ?? err?.statusCode;
  if (status !== undefined && status !== null && status !== '') {
    parts.push(`status=${sanitizeBsaleErrorDetail(status)}`);
  }
  const headers = err?.headers;
  const requestId =
    headers?.['X-Request-ID'] ?? headers?.['x-request-id'] ?? headers?.['X-Request-Id'];
  if (requestId) {
    parts.push(`request_id=${sanitizeBsaleErrorDetail(requestId)}`);
  }
  return parts.join(' | ');
}
const EXCLUDED_VARIANT_IDS = new Set([453, 454]);
// Reemisión: el sufijo -R<n> puede pertenecer tanto a una orden Shopify como
// a una venta que nació en BSale. El prefijo conserva el origen real.
const VALID_SALES_ID_REGEX = /^(?:SHOPIFY-[1-9]\d{0,19}|BSALE-[1-9]\d{0,19})(?:-R[1-9]\d*)?$/;
/** Nombre del atributo dinámico usado por el espejo (respaldo del PUT). */
export const MIRROR_ATTRIBUTE_NAME = 'OBSERVACION_FUSE';
/** Límite del `comment` emitido en la línea del documento (campo String). */
export const EMISION_COMMENT_MAX = 255;
/** Longitud máxima del `note` acumulado del cliente (espejo acotado). */
export const MAX_CLIENT_NOTE_LENGTH = 2000;
/**
 * HU-009 CA-1 — separación mínima entre LECTURAS (GET) contra BSale.
 * BSale limita la tasa de peticiones: las lecturas de observaciones se
 * serializan con este intervalo conservador. La emisión (POST /documents)
 * NO usa esta cola: conserva su contrato de un solo POST por pedido.
 */
export const BSALE_READ_MIN_INTERVAL_MS = 250;

/** Fecha en Lima (UTC-5 fijo, sin horario de verano) para el prefijo [FUSE]. */
export function fuseLimaDate(now = new Date()): string {
  const lima = new Date(now.getTime() - 5 * 3600 * 1000);
  const dd = String(lima.getUTCDate()).padStart(2, '0');
  const mm = String(lima.getUTCMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}/${lima.getUTCFullYear()}`;
}

/**
 * Apendea una entrada «[FUSE <fecha>] <texto>» al `note` del cliente sin
 * crecer sin límite: se conserva lo MÁS reciente (espejo append-only acotado).
 */
export function appendClientNote(existing: unknown, entry: string): string {
  const base = typeof existing === 'string' ? existing.trim() : '';
  const merged = base ? `${base}\n${entry}` : entry;
  if (merged.length <= MAX_CLIENT_NOTE_LENGTH) return merged;
  return `…${merged.slice(-(MAX_CLIENT_NOTE_LENGTH - 1))}`;
}

/**
 * Cuerpo para `PUT /v1/clients/{id}.json` (fetch-merge, igual que el PUT del
 * documento): se parte del cliente actual (GET) y solo se reenvían campos
 * escribibles escalar-escalar del ejemplo oficial + el `note` fusionado.
 * Campos de estado/ciclo de vida (state, sendDte…) NO se reenvían.
 */
export function buildClientPutBody(client: any, note: string): Record<string, any> {
  const source = client && typeof client === 'object' ? client : {};
  const body: any = {};
  const pick = (key: string) => {
    const value = source[key];
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      body[key] = value;
    }
  };
  for (const key of [
    'firstName',
    'lastName',
    'company',
    'code',
    'address',
    'district',
    'city',
    'phone',
    'email',
    'activity',
    'twitter',
    'facebook',
    'maxCredit',
    'hasCredit',
    'accumulatePoints',
  ]) {
    pick(key);
  }
  const priceListId = idOf(source.priceListId);
  if (priceListId !== undefined) body.priceListId = priceListId;
  if (source.id !== undefined && source.id !== null) body.id = source.id;
  body.note = note;
  return body;
}

/** Acota el comentario de observaciones para no arriesgar un rechazo de BSale. */
function boundEmissionComment(raw?: string): string {
  const text = (raw || '').trim();
  if (!text) return '';
  return text.length <= EMISION_COMMENT_MAX
    ? text
    : `${text.slice(0, EMISION_COMMENT_MAX - 1)}…`;
}

interface BsalePriceFieldsRaw {
  price?: number | string | null;
  finalPrice?: number | string | null;
  salePrice?: number | string | null;
  grossPrice?: number | string | null;
  variantValueWithTaxes?: number | string | null;
  priceWithTaxes?: number | string | null;
  netPrice?: number | string | null;
  netUnitValue?: number | string | null;
  unitValue?: number | string | null;
  variantValue?: number | string | null;
  netValue?: number | string | null;
}

interface BsaleExpandedProductRaw extends BsalePriceFieldsRaw {
  id?: number | string | null;
  name?: string | null;
  state?: number | string | null;
  stockControl?: number | string | null;
}

interface BsaleVariantCatalogRaw extends BsalePriceFieldsRaw {
  id?: number | string | null;
  code?: string | null;
  barCode?: string | null;
  description?: string | null;
  state?: number | string | null;
  product?: BsaleExpandedProductRaw | null;
  salePrices?: BsalePriceFieldsRaw[] | { items?: BsalePriceFieldsRaw[] } | null;
  prices?: BsalePriceFieldsRaw[] | { items?: BsalePriceFieldsRaw[] } | null;
  priceListDetails?: BsalePriceFieldsRaw[] | { items?: BsalePriceFieldsRaw[] } | null;
}

interface BsaleVariantsPageResponse {
  count?: number;
  limit?: number;
  offset?: number;
  items?: BsaleVariantCatalogRaw[];
}

function parsePositiveFinitePrice(raw: number | string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num) || num <= 0) return null;
  return num;
}

/**
 * Cuando BSale da de alta una variante sin precio asignado en una lista,
 * inicializa el detalle con `variantValueWithTaxes = 1` y
 * `variantValue = 1 / 1.18 = 0.8474576271186441`. Ese placeholder interno de
 * creación NO es un precio comercial real de FUSE.
 */
function isBsaleUnconfiguredPricePlaceholder(
  variantValue: number | null,
  variantValueWithTaxes: number | null,
): boolean {
  if (variantValue === null || variantValueWithTaxes === null) return false;
  return variantValueWithTaxes === 1 && Math.abs(variantValue - 1 / 1.18) < 1e-4;
}

/**
 * En la API v1 de BSale (`https://docs.bsale.dev/PE/listas-de-precio`), el
 * endpoint `PUT /v1/price_lists/:id/details/:detailId.json` recibe el atributo
 * `variantValue`. Cuando el catálogo de la lista activa (`precio base`) fue
 * cargado pasando el precio de venta público en PEN (139, 149, 129, 159, 119…)
 * en `variantValue`, BSale almacena ese entero en `variantValue` y calcula
 * automáticamente `variantValueWithTaxes = round(variantValue * 1.18, 2)` con
 * decimales fraccionarios (p. ej. 139 → 164.02). En cambio, cuando el precio
 * bruto se ingresó en `variantValueWithTaxes` (p. ej. 149.00), BSale divide
 * entre 1.18 y deja `variantValue` con 6+ decimales (126.271186).
 */
function extractFromVariantValuePair(
  variantValue: number | null,
  variantValueWithTaxes: number | null,
): { price: number | null; netPrice: number | null } {
  if (isBsaleUnconfiguredPricePlaceholder(variantValue, variantValueWithTaxes)) {
    return { price: null, netPrice: null };
  }
  if (
    variantValue !== null &&
    variantValueWithTaxes !== null &&
    variantValue % 1 === 0 &&
    variantValueWithTaxes % 1 !== 0 &&
    Math.abs(variantValueWithTaxes - Number((variantValue * 1.18).toFixed(2))) < 1e-4
  ) {
    return {
      price: variantValue,
      netPrice: Number((variantValue / 1.18).toFixed(6)),
    };
  }
  return {
    price: variantValueWithTaxes,
    netPrice: variantValue,
  };
}

function extractNestedPriceEntries(
  container: BsalePriceFieldsRaw[] | { items?: BsalePriceFieldsRaw[] } | null | undefined,
): BsalePriceFieldsRaw[] {
  if (!container) return [];
  if (Array.isArray(container)) return container;
  if (Array.isArray(container.items)) return container.items;
  return [];
}

function extractBsaleVariantPrices(
  item: BsaleVariantCatalogRaw,
): { price: number | null; netPrice: number | null } {
  const candidates: BsalePriceFieldsRaw[] = [
    item,
    ...extractNestedPriceEntries(item.salePrices),
    ...extractNestedPriceEntries(item.prices),
    ...extractNestedPriceEntries(item.priceListDetails),
    ...(item.product ? [item.product] : []),
  ];

  let price: number | null = null;
  let netPrice: number | null = null;

  for (const candidate of candidates) {
    const explicitPrice =
      parsePositiveFinitePrice(candidate.price) ??
      parsePositiveFinitePrice(candidate.finalPrice) ??
      parsePositiveFinitePrice(candidate.salePrice) ??
      parsePositiveFinitePrice(candidate.grossPrice) ??
      parsePositiveFinitePrice(candidate.priceWithTaxes);
    const explicitNet =
      parsePositiveFinitePrice(candidate.netPrice) ??
      parsePositiveFinitePrice(candidate.netUnitValue) ??
      parsePositiveFinitePrice(candidate.unitValue) ??
      parsePositiveFinitePrice(candidate.netValue);

    const rawVariantValue = parsePositiveFinitePrice(candidate.variantValue);
    const rawVariantValueWithTaxes = parsePositiveFinitePrice(candidate.variantValueWithTaxes);
    const pair = extractFromVariantValuePair(rawVariantValue, rawVariantValueWithTaxes);

    if (price === null) {
      price = explicitPrice ?? pair.price;
    }
    if (netPrice === null) {
      netPrice = explicitNet ?? pair.netPrice;
    }
    if (price !== null && netPrice !== null) {
      break;
    }
  }

  return { price, netPrice };
}

function isTransientBsaleReadError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /(BSALE_HTTP_ERROR:\s*(429|502|503|504)|ETIMEDOUT|ECONNRESET|fetch failed)/i.test(msg);
}

interface BsaleStockMovementDetailRaw {
  id?: number | string | null;
  quantity?: number | string | null;
  cost?: number | string | null;
  variantStock?: number | string | null;
  serialNumber?: string | null;
  variantId?: number | string | null;
  code?: string | null;
  variant?: {
    href?: string | null;
    id?: number | string | null;
    code?: string | null;
  } | null;
}

interface BsaleStockMovementHeaderRaw {
  id?: number | string | null;
  href?: string | null;
  admissionDate?: number | string | null;
  consumptionDate?: number | string | null;
  document?: string | null;
  documentNumber?: string | number | null;
  note?: string | null;
  state?: number | string | null;
  updateStock?: number | string | null;
  consumptionTypeId?: number | string | null;
  office?: { id?: number | string | null; href?: string | null } | null;
  details?:
    | BsaleStockMovementDetailRaw[]
    | {
        href?: string | null;
        items?: BsaleStockMovementDetailRaw[];
      }
    | null;
}

interface BsaleStockMovementsPageResponse {
  count?: number;
  limit?: number;
  offset?: number;
  items?: BsaleStockMovementHeaderRaw[];
}

function normalizeBsaleSku(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toUpperCase() : '';
}

function parseBsaleTimestampToIso(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    const ms = raw < 1e11 ? raw * 1000 : raw;
    return new Date(ms).toISOString();
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      const num = Number(trimmed);
      if (!Number.isFinite(num) || num <= 0) return null;
      const ms = num < 1e11 ? num * 1000 : num;
      return new Date(ms).toISOString();
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return null;
}

function parseOptionalVariantStock(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'boolean') return null;
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}

function classifyBsaleStockMovementType(
  sourceKind: 'receptions' | 'consumptions',
  header: BsaleStockMovementHeaderRaw,
): ErpStockMovementType {
  const combined = `${header.document ?? ''} ${header.note ?? ''}`.trim();
  if (/\bajuste\b/i.test(combined)) {
    return 'ajuste';
  }
  return sourceKind === 'receptions' ? 'ingreso' : 'salida';
}

function formatBsaleMovementDetail(header: BsaleStockMovementHeaderRaw): string | null {
  const doc = typeof header.document === 'string' ? header.document.trim() : '';
  const docNum =
    header.documentNumber !== null &&
    header.documentNumber !== undefined &&
    String(header.documentNumber).trim() !== ''
      ? String(header.documentNumber).trim()
      : '';
  const note = typeof header.note === 'string' ? header.note.trim() : '';

  const docLabel = doc && docNum ? `${doc} #${docNum}` : doc || (docNum ? `#${docNum}` : '');

  if (docLabel && note) {
    return `${docLabel} — ${note}`;
  }
  if (note) {
    return note;
  }
  if (docLabel) {
    return docLabel;
  }
  return null;
}

@Injectable()
export class BsaleErpAdapter implements IErpPort {
  /** Último GET de lectura (control de tasa contra BSale). */
  private lastReadAt = 0;
  /** Cola de lecturas: una GET de cada vez, con intervalo mínimo. */
  private readQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly http: BsaleHttpClient,
    /** Perfil descubierto de la instancia (o estático en pruebas). */
    private readonly profileSource?: BsaleProfileSource,
    /**
     * Verificador oficial de DNI (RENIEC/APISPERU). Por defecto lee
     * `DNI_LOOKUP_API_URL` del entorno; la inyección permite cablear la caché
     * de veredictos (cuota mensual acotada) sin cambiar el comportamiento.
     */
    private readonly dniValidator: DniValidatorPort = new OfficialDniValidator(),
  ) {}

  /**
   * Scope de escritura contra el MISMO perfil que usó el caso de emisión:
   * resolutor (descubrimiento dinámico) → perfil estático → fallback entorno.
   */
  private async resolveProfile(): Promise<BsaleEmissionProfile> {
    if (!this.profileSource) {
      return requireCompleteProfile(loadBsaleEmissionProfile(), 'variables de entorno');
    }
    if (isProfileResolver(this.profileSource)) {
      return this.profileSource.resolve();
    }
    return this.profileSource;
  }

  async fetchOfficeStocks(officeId: number): Promise<ErpStockItem[]> {
    const results: ErpStockItem[] = [];
    let offset = 0;
    let hasMore = true;

    while (hasMore) {
      const response = await this.http.get<{ items?: any[]; count?: number }>(
        `/stocks.json?officeid=${officeId}&limit=${PAGE_LIMIT}&offset=${offset}`,
      );

      const items = response?.items || [];
      if (items.length === 0) {
        break;
      }

      for (const item of items) {
        const rawVariantId = item.variant?.id ?? item.variantId;
        if (!rawVariantId) {
          continue;
        }

        const variantId = Number(rawVariantId);
        if (EXCLUDED_VARIANT_IDS.has(variantId)) {
          continue;
        }

        const quantity = Number(item.quantity ?? 0);
        const quantityReserved = Number(item.quantityReserved ?? 0);
        const quantityAvailable =
          item.quantityAvailable !== undefined
            ? Number(item.quantityAvailable)
            : Math.max(0, quantity - quantityReserved);

        results.push({
          variantId,
          productId: item.variant?.product?.id ? Number(item.variant.product.id) : undefined,
          sku: item.variant?.code,
          quantity,
          quantityReserved,
          quantityAvailable,
        });
      }

      offset += items.length;
      if (items.length < PAGE_LIMIT) {
        hasMore = false;
      }
    }

    return results;
  }

  /**
   * Resuelve el `priceListId` de la lista de precios activa de la instancia
   * (el mismo perfil descubierto que usa la emisión, o `BSALE_PRICE_LIST_ID`
   * como último recurso).
   */
  private async resolvePriceListId(): Promise<number | undefined> {
    if (this.profileSource) {
      const profile = await this.resolveProfile();
      if (Number.isFinite(profile?.priceListId) && profile.priceListId > 0) {
        return Number(profile.priceListId);
      }
    }
    const envPartial = loadBsaleEmissionProfile();
    if (Number.isFinite(envPartial.priceListId) && (envPartial.priceListId as number) > 0) {
      return Number(envPartial.priceListId);
    }
    return undefined;
  }

  /**
   * Lectura paginada de precios reales del catálogo de variantes de BSale en la
   * lista de precios activa (`GET /v1/variants.json?limit=50&offset=<n>&expand=[product,prices]&price_list_id=<priceListId>`),
   * según lo documentado en `https://docs.bsale.dev/PE/listas-de-precio`,
   * `https://docs.bsale.dev/PE/variantes` y `https://docs.bsale.dev/changelog`.
   *
   * · Solo lectura; pasa por la cola serializada `rateLimitedGet` con un
   *   reintento simple ante fallos transitorios (429/502/503/504).
   * · Excluye servicios de envío (453/454) y variantes inactivas (`state !== 0`).
   * · Si BSale no expone precio en la lista activa para una variante, devuelve
   *   `price: null, netPrice: null` (jamás inventa un precio ni usa 0 o placeholders como respaldo).
   */
  async fetchVariantPrices(): Promise<ErpVariantPriceItem[]> {
    let priceListId: number | undefined;
    try {
      priceListId = await this.resolvePriceListId();
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`BSALE_READ_FAILED: GET /price_lists.json → ${detail}`);
    }

    const results: ErpVariantPriceItem[] = [];
    let offset = 0;
    let hasMore = true;

    while (hasMore) {
      const priceListParam =
        priceListId !== undefined ? `&price_list_id=${priceListId}` : '';
      const path = `/variants.json?limit=${PAGE_LIMIT}&offset=${offset}&expand=[product,prices]${priceListParam}`;
      let response: BsaleVariantsPageResponse;
      try {
        response = await this.rateLimitedGetWithRetry<BsaleVariantsPageResponse>(path);
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`BSALE_READ_FAILED: GET ${path} → ${detail}`);
      }

      const items = Array.isArray(response?.items) ? response.items : [];
      if (items.length === 0) {
        break;
      }

      for (const item of items) {
        const rawVariantId = item.id;
        if (rawVariantId === null || rawVariantId === undefined) {
          continue;
        }
        const variantId = Number(rawVariantId);
        if (!Number.isFinite(variantId) || variantId <= 0 || EXCLUDED_VARIANT_IDS.has(variantId)) {
          continue;
        }
        if (item.state !== undefined && item.state !== null && Number(item.state) !== 0) {
          continue;
        }

        const productId = idOf(item.product);
        const productName =
          typeof item.product?.name === 'string' && item.product.name.trim() !== ''
            ? item.product.name.trim()
            : undefined;
        const sku = typeof item.code === 'string' ? item.code.trim() : '';
        const description =
          typeof item.description === 'string' && item.description.trim() !== ''
            ? item.description.trim()
            : undefined;
        const { price, netPrice } = extractBsaleVariantPrices(item);

        results.push({
          variantId,
          ...(productId !== undefined ? { productId } : {}),
          ...(productName !== undefined ? { productName } : {}),
          sku,
          ...(description !== undefined ? { description } : {}),
          price,
          netPrice,
        });
      }

      offset += items.length;
      if (items.length < PAGE_LIMIT) {
        hasMore = false;
      }
      if (typeof response?.count === 'number' && offset >= response.count) {
        hasMore = false;
      }
    }

    return results;
  }

  /**
   * Unidad 3a — Lectura paginada del historial real de movimientos de stock en BSale
   * documentados en `https://docs.bsale.dev/PE/stocks`:
   *   1) `GET /v1/stocks/receptions.json?limit=50&offset=<n>&expand=[office,details]`
   *      (+ `GET /v1/stocks/receptions/:id/details.json` cuando details viene como link href).
   *   2) `GET /v1/stocks/consumptions.json?limit=50&offset=<n>&expand=[office,details]`
   *      (+ `GET /v1/stocks/consumptions/:id/details.json` cuando details viene como link href).
   *
   * · Solo lectura; serializado por `rateLimitedGetWithRetry`.
   * · Cero movimientos inventados y cero saldos calculados: `balance` toma
   *   únicamente `detail.variantStock` de BSale o `null` si BSale no lo expone.
   */
  async fetchStockHistory(query: ErpStockHistoryQuery): Promise<ErpStockHistoryItem[]> {
    const targetVariantId =
      typeof query?.bsaleVariantId === 'number' &&
      Number.isFinite(query.bsaleVariantId) &&
      query.bsaleVariantId > 0
        ? Number(query.bsaleVariantId)
        : null;
    const targetSku = normalizeBsaleSku(query?.sku);
    const officeId =
      typeof query?.officeId === 'number' && Number.isFinite(query.officeId) && query.officeId > 0
        ? Number(query.officeId)
        : null;

    if (targetVariantId === null && !targetSku) {
      return [];
    }

    const receptions = await this.fetchStockMovementsByKind(
      'receptions',
      targetVariantId,
      targetSku,
      officeId,
    );
    const consumptions = await this.fetchStockMovementsByKind(
      'consumptions',
      targetVariantId,
      targetSku,
      officeId,
    );

    return [...receptions, ...consumptions].sort(
      (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
    );
  }

  private async fetchStockMovementsByKind(
    kind: 'receptions' | 'consumptions',
    targetVariantId: number | null,
    targetSku: string,
    officeId: number | null,
  ): Promise<ErpStockHistoryItem[]> {
    const results: ErpStockHistoryItem[] = [];
    let offset = 0;
    let hasMore = true;

    while (hasMore) {
      const officeQuery = officeId !== null ? `&officeid=${officeId}` : '';
      const path = `/stocks/${kind}.json?limit=${PAGE_LIMIT}&offset=${offset}&expand=[office,details]${officeQuery}`;
      let response: BsaleStockMovementsPageResponse;
      try {
        response = await this.rateLimitedGetWithRetry<BsaleStockMovementsPageResponse>(path);
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`BSALE_READ_FAILED: GET ${path} → ${detail}`);
      }

      const items = Array.isArray(response?.items) ? response.items : [];
      if (items.length === 0) {
        break;
      }

      for (const header of items) {
        if (header.state !== undefined && header.state !== null && Number(header.state) !== 0) {
          continue;
        }

        const rawTimestamp =
          kind === 'receptions' ? header.admissionDate : header.consumptionDate;
        const isoDate = parseBsaleTimestampToIso(rawTimestamp);
        if (!isoDate) {
          continue;
        }

        const details = await this.unwrapStockMovementDetails(kind, header);
        for (const detailItem of details) {
          if (!this.matchesTargetVariant(detailItem, targetVariantId, targetSku)) {
            continue;
          }

          const rawQty =
            typeof detailItem.quantity === 'number'
              ? detailItem.quantity
              : Number(String(detailItem.quantity ?? '').trim());
          if (!Number.isFinite(rawQty) || rawQty === 0) {
            continue;
          }

          const absQty = Math.abs(rawQty);
          const quantityDelta = kind === 'receptions' ? absQty : -absQty;
          const balance = parseOptionalVariantStock(detailItem.variantStock);
          const movementType = classifyBsaleStockMovementType(kind, header);
          const detailText = formatBsaleMovementDetail(header);

          results.push({
            date: isoDate,
            type: movementType,
            quantityDelta,
            balance,
            source: 'BSale',
            detail: detailText,
          });
        }
      }

      offset += items.length;
      if (items.length < PAGE_LIMIT) {
        hasMore = false;
      }
      if (typeof response?.count === 'number' && offset >= response.count) {
        hasMore = false;
      }
    }

    return results;
  }

  private async unwrapStockMovementDetails(
    kind: 'receptions' | 'consumptions',
    header: BsaleStockMovementHeaderRaw,
  ): Promise<BsaleStockMovementDetailRaw[]> {
    if (Array.isArray(header.details)) {
      return header.details;
    }
    if (header.details && Array.isArray(header.details.items)) {
      return header.details.items;
    }
    const headerId = idOf(header.id);
    if (headerId === undefined || headerId <= 0) {
      return [];
    }

    const detailPath = `/stocks/${kind}/${headerId}/details.json`;
    let detailResponse: { items?: BsaleStockMovementDetailRaw[] };
    try {
      detailResponse = await this.rateLimitedGetWithRetry<{
        items?: BsaleStockMovementDetailRaw[];
      }>(detailPath);
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`BSALE_READ_FAILED: GET ${detailPath} → ${detail}`);
    }

    return Array.isArray(detailResponse?.items) ? detailResponse.items : [];
  }

  private matchesTargetVariant(
    detailItem: BsaleStockMovementDetailRaw,
    targetVariantId: number | null,
    targetSku: string,
  ): boolean {
    const detailVariantId = idOf(detailItem.variant) ?? idOf(detailItem.variantId);
    if (detailVariantId !== undefined && EXCLUDED_VARIANT_IDS.has(detailVariantId)) {
      return false;
    }

    if (targetVariantId !== null && detailVariantId !== undefined) {
      return detailVariantId === targetVariantId;
    }

    if (targetSku) {
      const detailSku = normalizeBsaleSku(detailItem.variant?.code ?? detailItem.code);
      if (detailSku && detailSku === targetSku) {
        return true;
      }
    }

    return false;
  }

  private async rateLimitedGetWithRetry<T>(path: string): Promise<T> {
    try {
      return await this.rateLimitedGet<T>(path);
    } catch (err: unknown) {
      if (!isTransientBsaleReadError(err)) {
        throw err;
      }
      return this.rateLimitedGet<T>(path);
    }
  }

  async emitSalesDocument(
    input: BsaleSalesDocumentInput,
  ): Promise<BsaleDocumentEmissionResult> {
    // 1. Validación de Scope Autorizado en BSale contra el perfil configurado
    //    (descubierto de la instancia; ver bsale-instance-metadata.service.ts)
    const profile = await this.resolveProfile();
    const isDocTypeValid =
      input.documentTypeId === profile.docTypeRecojo ||
      input.documentTypeId === profile.docTypeEnvio;
    const isOfficeValid = input.officeId === profile.officeId;
    const isSellerValid = input.sellerId === profile.sellerId;
    const isPriceListValid = input.priceListId === profile.priceListId;
    const isPaymentValid = input.paymentTypeId === profile.paymentTypeId;
    const isDispatchValid = input.dispatch === 0;
    const isSalesIdValid = VALID_SALES_ID_REGEX.test(input.salesId);

    if (
      !isDocTypeValid ||
      !isOfficeValid ||
      !isSellerValid ||
      !isPriceListValid ||
      !isPaymentValid ||
      !isDispatchValid ||
      !isSalesIdValid
    ) {
      throw new Error(
        `WRITE_SCOPE_VIOLATION: Payload interno fuera del flujo comercial autorizado para FUSE (perfil doc=${profile.docTypeRecojo}/${profile.docTypeEnvio} office=${profile.officeId} seller=${profile.sellerId ?? 'omitido'} priceList=${profile.priceListId} payment=${profile.paymentTypeId}).`,
      );
    }

    // 2. Armar payload canónico de BSale (estructura de shopify_sale.py).
    //    No se envía `details[].comment` porque BSale imprime ese texto en la
    //    boleta/ticket del cliente; las observaciones internas viajan solo en
    //    `dynamicAttributes` (OBSERVACIONES).
    // §7.8 — atributos dinámicos exigidos por BSale en 49/50
    // (web_sale_attributes.py): SOLO con datos reales del pedido y en el
    // shape canónico {dynamicAttributeId, description}. Sin ningún atributo
    // real la clave NO viaja (paridad campo a campo con shopify_sale.py).
    const dynamicAttributes = (input.dynamicAttributes ?? [])
      .filter(
        (a) =>
          a &&
          Number.isFinite(Number(a.dynamicAttributeId)) &&
          typeof a.description === 'string' &&
          a.description.trim() !== '',
      )
      .map((a) => ({
        dynamicAttributeId: Number(a.dynamicAttributeId),
        description: a.description,
      }));
    const payload = {
      documentTypeId: input.documentTypeId,
      officeId: input.officeId,
      sellerId: input.sellerId,
      priceListId: input.priceListId,
      // shopify_sale.py: emissionDate = UTC midnight de paid_at en Lima (UTC-5)
      emissionDate: input.emissionDate ?? utcMidnightSeconds(),
      clientId: input.clientId,
      dispatch: input.dispatch,
      salesId: input.salesId,
      declareSii: 0, // Invariante: no tributario ante SUNAT (script sandbox DEMO)
      details: input.details.map((d) => ({
        variantId: d.variantId,
        quantity: d.quantity,
        netUnitValue: d.netUnitValue,
        discount: d.discount,
        taxId: d.taxId || '[1]',
      })),
      payments: [
        {
          paymentTypeId: input.paymentTypeId,
          amount: input.totalAmountPen,
          // shopify_sale.py: recordDate = paid_at real, no "ahora"
          recordDate: input.paymentRecordDate ?? Math.floor(Date.now() / 1000),
        },
      ],
      // §7.8 — atributos dinámicos exigidos por BSale en 49/50
      // (web_sale_attributes.py): solo con datos reales del pedido.
      ...(dynamicAttributes.length ? { dynamicAttributes } : {}),
    };

    // 3. Enviar POST único sin reintento automático. Única excepción: si BSale
    //    rechaza la lista de precios por deshabilitada (HTTP 400 = documento NO
    //    creado), se reenvía UNA sola vez sin priceListId para que BSale use su
    //    lista habilitada por defecto. Nunca se reintenta ante timeout/5xx.
    try {
      return await this.postSalesDocument(payload);
    } catch (err: any) {
      if (err.message?.includes('WRITE_SCOPE_VIOLATION')) {
        throw err;
      }

      if (this.isDisabledPriceListRejection(err) && payload.priceListId !== undefined) {
        const { priceListId: _omit, ...withoutPriceList } = payload;
        try {
          return await this.postSalesDocument(withoutPriceList);
        } catch (retryErr: any) {
          throw new Error(
            `POST_AMBIGUOUS: Error al emitir en BSale (${retryErr.message}). La orden debe conciliarse antes de reintentar.`,
          );
        }
      }

      throw new Error(
        `POST_AMBIGUOUS: Error al emitir en BSale (${err.message}). La orden debe conciliarse antes de reintentar.`,
      );
    }
  }

  private async postSalesDocument(payload: any): Promise<BsaleDocumentEmissionResult> {
    const response = await this.http.post<{
      id: number;
      serialNumber?: string | null;
      serial_number?: string | null;
    }>('/documents.json', payload);
    if (!response || !response.id || response.id <= 0) {
      throw new Error('POST_UNCONFIRMED: BSale no retornó un identificador de documento válido.');
    }
    const rawSerial = response.serialNumber ?? response.serial_number;
    const serialNumber =
      typeof rawSerial === 'string' && rawSerial.trim() ? rawSerial.trim() : null;
    return {
      documentId: response.id,
      salesId: payload.salesId,
      ...(serialNumber ? { serialNumber } : {}),
    };
  }

  private isDisabledPriceListRejection(err: any): boolean {
    const message = String(err?.message || err).toLowerCase();
    return message.includes('bsale_http_error: 400') && message.includes('disabled price list');
  }

  /**
   * Resolución de cliente BSale antes de emitir (HU-004).
   * Busca por código DNI/RUC y solo da de alta si no existe — misma política
   * verificada en scripts/run-sandbox-verification.ts (TAREA 2).
   */
  async resolveOrCreateClient(input: BsaleClientResolutionInput): Promise<number> {
    const { clientId } = await this.resolveOrCreateClientWithName(input);
    return clientId;
  }

  /**
   * T24 (S20) — Resuelve o crea el cliente en BSale y devuelve también el
   * nombre real validado por BSale/RENIEC (null cuando no proviene de registro
   * existente en BSale ni de consulta RENIEC).
   */
  async resolveOrCreateClientWithName(
    input: BsaleClientResolutionInput,
  ): Promise<{ clientId: number; resolvedName: string | null }> {
    const checkedDoc = validateCustomerDocument(input.code, input.documentType);
    if (!checkedDoc.valid) {
      throw new Error(
        `CLIENT_DNI_INVALID: El pedido no tiene un documento válido para BSale («${(input.code || '').trim() || 'vacío'}»): ${checkedDoc.error}`,
      );
    }
    const code = checkedDoc.documentNumber;
    const resolvedDocType = checkedDoc.documentType;

    let items: any[];
    try {
      const res = await this.http.get<{ items?: any[] }>(
        `/clients.json?code=${encodeURIComponent(code)}`,
      );
      items = Array.isArray(res?.items) ? res.items : [];
    } catch (err: any) {
      throw new Error(`CLIENT_LOOKUP_FAILED: ${sanitizeBsaleErrorDetail(err?.message || err)}`);
    }

    // Coincidencia EXACTA de codigo (trim en ambos lados): BSale tambien
    // devuelve coincidencias parciales y el codigo puede traer espacios.
    const exact = items.filter((item: any) => String(item?.code ?? '').trim() === code);

    if (exact.length > 1) {
      throw new Error(
        `AMBIGUOUS_CLIENT: BSale devolvio ${exact.length} clientes con el codigo «${code}». ` +
          'No se elige ninguno ni se da de alta: requiere revision manual.',
      );
    }

    if (exact.length === 1) {
      const existing = exact[0];
      if (Number(existing?.state ?? 0) !== 0 || Number(existing?.commerciallyBlocked ?? 0) !== 0) {
        throw new Error(`CLIENT_INACTIVE: El cliente ${code} está bloqueado o inactivo en BSale.`);
      }
      const existingId = idOf(existing?.id);
      if (existingId === undefined || existingId <= 0) {
        throw new Error(
          `CLIENT_LOOKUP_FAILED: BSale devolvio el cliente «${code}» sin identificador utilizable.`,
        );
      }
      const fullName = [
        existing?.firstName ?? existing?.first_name,
        existing?.lastName ?? existing?.last_name,
      ]
        .map((part) => String(part ?? '').trim())
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      const company = String(existing?.company ?? '').trim();
      const resolvedName =
        fullName && !isPlaceholderOrEmptyClientName(fullName)
          ? fullName
          : company && !isPlaceholderOrEmptyClientName(company)
            ? company
            : null;
      return { clientId: existingId, resolvedName };
    }

    let resolvedName: { firstName: string; lastName: string } | null = null;
    let validatedByReniec = false;
    // Verificador oficial (RENIEC/APISPERU): solo para DNI de 8 dígitos que
    // aún no existen como clientes en BSale. El veredicto va cacheado por DNI
    // (cuota mensual acotada): un DNI ya consultado no se vuelve a consultar
    // mientras el pedido no cambie de documento. Veredicto NOT_FOUND → el
    // pedido queda en revisión (menor de edad o DNI inexistente).
    if (
      this.dniValidator.isConfigured() &&
      resolvedDocType === 'DNI' &&
      DNI_8_REGEX.test(code) &&
      input.skipDniLookup !== true
    ) {
      const verdict = await this.dniValidator.validate(code);
      const parsed = verdict.status === 'VALID' ? parseReniecPersonName(verdict.payload) : null;
      if (!parsed) {
        throw new Error(
          `CLIENT_DNI_UNVERIFIED: El DNI «${code}» no fue encontrado en RENIEC. Completa o corrige los datos del cliente en FUSE Control para emitir en BSale.`,
        );
      }
      resolvedName = parsed;
      validatedByReniec = true;
    }

    // S1 — Regla del negocio (usuaria, 09/12/2026): el DNI/RUC tiene que existir
    // en BSale. Si no existe y NADIE lo validó (RENIEC u operador en FUSE
    // Control), el pedido va a REVISIÓN: no se crea el cliente ni el documento.
    // Este es el caso del pedido #1761 / TK08-1077 (cliente 5077 y doc 18335
    // creados en el mismo segundo con un DNI que BSale no reconocía).
    if (!resolvedName && input.skipDniLookup !== true) {
      throw new Error(
        `CLIENT_DNI_UNVERIFIED: El DNI/RUC «${code}» no existe en BSale. ` +
          'El pedido queda en revisión: verifica los datos del cliente en FUSE Control y confírmalos manualmente antes de emitir.',
      );
    }

    if (!resolvedName) {
      if (isPlaceholderOrEmptyClientName(input.name)) {
        throw new Error(
          `CLIENT_NAME_MISSING: El pedido no tiene un nombre válido del cliente («${(input.name || '').trim() || 'vacío'}»). Completa los datos del cliente en FUSE Control para emitir en BSale.`,
        );
      }
      resolvedName = splitClientName(input.name);
    }

    const { firstName, lastName } = resolvedName;
    const bsaleFlags = resolveBsaleClientFlags(resolvedDocType, code);
    try {
      const created = await this.http.post<{ id: number }>('/clients.json', {
        code,
        firstName,
        lastName,
        state: 0,
        companyOrPerson: bsaleFlags.companyOrPerson,
        isForeigner: bsaleFlags.isForeigner,
      });
      if (!created?.id) {
        throw new Error('BSale no retornó un identificador de cliente válido.');
      }
      const validatedFullName = validatedByReniec
        ? [firstName, lastName].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim() || null
        : null;
      return { clientId: Number(created.id), resolvedName: validatedFullName };
    } catch (err: any) {
      throw new Error(`CLIENT_CREATION_FAILED: ${err.message}`);
    }
  }

  /**
   * Espejo de observaciones FUSE hacia el documento BSale (HU-004).
   * RES-CLI-002: el endpoint soportado es `PUT /v1/documents/:id.json` (no
   * PATCH) con el cuerpo del documento fusionado + `comment`.
   * Respaldo: atributo dinámico `POST /documents/:id/attributes.json`
   * (name/value `OBSERVACION_FUSE`) — el mecanismo documentado en los docs
   * oficiales de BSale v1 (los comentarios del documento no son escribibles
   * vía sub-recurso: `POST /documents/:id/comments.json` responde 404).
   * Si ambos fallan se lanza COMMENT_MIRROR_FAILED con el detalle de cada
   * intento para que el caller lo audite sin romper el guardado local.
   */
  async addDocumentComment(documentId: number, text: string): Promise<void> {
    const comment = (text || '').trim();
    if (!comment) return;

    const attempts: string[] = [];

    // 1) PUT /documents/:id.json — comentario sobre el documento existente
    if (typeof this.http.put === 'function') {
      let body: Record<string, any> = {};
      try {
        const current = await this.http.get(`/documents/${documentId}.json`);
        body = buildDocumentPutBody(current, comment);
        await this.http.put(`/documents/${documentId}.json`, body);
        return;
      } catch (err: any) {
        // Diagnóstico honesto: qué identificador del documento llegó al body.
        attempts.push(
          `PUT /documents/${documentId}.json → ${err.message} | ` +
            `bodyKeys=[${Object.keys(body).join(',')}] token=${body.token ? 'sí' : 'NO'} number=${body.number !== undefined ? 'sí' : 'NO'}`,
        );
      }
    }

    // 2) POST /documents/:id/attributes.json — atributo dinámico aditivo
    try {
      await this.http.post(`/documents/${documentId}/attributes.json`, {
        name: MIRROR_ATTRIBUTE_NAME,
        value: comment,
      });
      return;
    } catch (err: any) {
      attempts.push(
        `POST /documents/${documentId}/attributes.json (${MIRROR_ATTRIBUTE_NAME}) → ${err.message}`,
      );
    }

    throw new Error(`COMMENT_MIRROR_FAILED: ${attempts.join(' || ')}`);
  }

  /**
   * T24 — Espejo de observaciones al REGISTRO DEL CLIENTE (respaldo
   * post-emisión, la única vía REAL sobre documentos ya emitidos).
   *
   * Regla de BSale verificada en vivo (instancia 18618, 23/11/2026): los
   * documentos emitidos por FUSE no son editables
   * (`400 {"errors":"The requested document is not editable"}`) y los
   * sub-recursos `comments/observations/notes/attributes` responden 404.
   * En cambio `PUT /v1/clients/{id}.json` SÍ acepta escritura (200), con el
   * campo `note` como nota del cliente. Por eso la traza de una observación
   * post-emisión vive: (1) en la emisión si el documento aún no existe, o
   * (2) aquí, en el `note` del cliente del pedido.
   *
   * Cadena: lookup por código EXACTO → GET del cliente → fusionar `note`
   * (entrada «[FUSE <fecha>] <texto>», conservando lo previo y acotado a
   * 2000 chars) → PUT con el cuerpo fusionado. Cualquier fallo se lanza como
   * COMMENT_MIRROR_FAILED con el detalle para que el caller lo audite sin
   * romper el guardado local.
   */
  async addClientNote(
    code: string,
    text: string,
  ): Promise<{ clientId: number; note: string }> {
    const trimmed = (text || '').trim();
    if (!trimmed) {
      throw new Error('COMMENT_MIRROR_FAILED: sin texto para espejar al cliente BSale.');
    }
    const cleanCode = (code || '').trim();

    // 1) Cliente por igualdad EXACTA de código (misma política que
    //    resolveOrCreateClient): jamás se espeja contra un cliente ambiguo.
    let clientId: number;
    try {
      const res = await this.http.get<{ items?: any[] }>(
        `/clients.json?code=${encodeURIComponent(cleanCode)}`,
      );
      const items = Array.isArray(res?.items) ? res.items : [];
      const match = items.find((item: any) => String(item?.code) === cleanCode);
      if (!match?.id) {
        throw new Error(`CLIENT_NOT_FOUND: ningún cliente con código «${cleanCode}»`);
      }
      clientId = Number(match.id);
    } catch (err: any) {
      throw new Error(
        `COMMENT_MIRROR_FAILED: GET /clients.json?code=${cleanCode} → ${err.message}`,
      );
    }

    // 2) Fetch-merge del cliente + PUT con el `note` fusionado.
    if (typeof this.http.put !== 'function') {
      throw new Error(
        `COMMENT_MIRROR_FAILED: PUT /clients/${clientId}.json → el cliente HTTP no expone PUT.`,
      );
    }
    try {
      const current = await this.http.get(`/clients/${clientId}.json`);
      const entry = `[FUSE ${fuseLimaDate()}] ${trimmed}`;
      const note = appendClientNote(current?.note, entry);
      const body = buildClientPutBody(current, note);
      await this.http.put(`/clients/${clientId}.json`, body);
      return { clientId, note };
    } catch (err: any) {
      throw new Error(
        `COMMENT_MIRROR_FAILED: PUT /clients/${clientId}.json → ${err.message}`,
      );
    }
  }

  /**
   * Lectura de un documento BSale expandido (`details`, `payments`, `attributes`,
   * `client`, `seller`, `office`, `documentType`), serializada por la cola
   * `rateLimitedGet`. Reutilizada por `getBsaleDocument`, `IngestBsaleDocumentUseCase`
   * y `readDocumentObservations`.
   */
  async readDocumentWithAttributes(
    documentId: number | string,
  ): Promise<{ document: any; rawAttributes: any[] }> {
    const rawDocument = await this.rateLimitedGet(
      `/documents/${documentId}.json?expand=${BSALE_DOCUMENT_EXPAND}`,
    );

    const hasInlineAttributes =
      Array.isArray(rawDocument?.attributes) ||
      Array.isArray(rawDocument?.attributes?.items);

    let rawAttributes: any[];
    if (hasInlineAttributes) {
      rawAttributes = unwrapExpandedArray(rawDocument.attributes);
    } else {
      try {
        const res: any = await this.rateLimitedGet(`/documents/${documentId}/attributes.json`);
        rawAttributes = unwrapExpandedArray(res);
      } catch {
        rawAttributes = [];
      }
    }

    if (!rawDocument || typeof rawDocument !== 'object') {
      return { document: rawDocument, rawAttributes };
    }

    const expandedSellers = unwrapExpandedArray(rawDocument.sellers);
    const document = {
      ...rawDocument,
      details: unwrapExpandedArray(rawDocument.details),
      payments: unwrapExpandedArray(rawDocument.payments),
      attributes: rawAttributes,
      client: asExpandedObject(rawDocument.client),
      sellers: expandedSellers,
      seller: asExpandedObject(rawDocument.seller ?? expandedSellers[0]),
      office: asExpandedObject(rawDocument.office),
      documentType: asExpandedObject(rawDocument.documentType ?? rawDocument.document_type),
    };

    return { document, rawAttributes };
  }

  /**
   * Documento de DESPACHO por su correlativo (`DC01-5157`). BSale permite
   * filtrar por tipo + número; se exige además igualdad exacta del serial para
   * no abrir el documento de otro correlativo. Solo lectura.
   */
  async readDispatchDocumentBySerial(serial: string): Promise<{
    id: number;
    serialNumber: string;
    urlPdf: string | null;
    urlPublicView: string | null;
  } | null> {
    const normalized = String(serial ?? '').trim();
    const match = normalized.match(/^.+-(\d+)$/);
    if (!match) return null;
    const documentTypeId = Number(process.env.BSALE_DISPATCH_DOCUMENT_TYPE_ID) || 47;
    const raw = await this.rateLimitedGet(
      `/documents.json?documenttypeid=${documentTypeId}&number=${Number(match[1])}&limit=10&offset=0`,
    );
    const items = unwrapExpandedArray(raw?.items ?? raw);
    const exact = items.filter(
      (item: any) => String(item?.serialNumber ?? '').trim() === normalized,
    );
    if (exact.length !== 1) return null;
    const document = exact[0];
    return {
      id: Number(document.id),
      serialNumber: normalized,
      urlPdf: document.urlPdf || document.urlPdfOriginal || null,
      urlPublicView: document.urlPublicView || document.urlPublicViewOriginal || null,
    };
  }

  /**
   * Búsqueda de documentos BSale por estado (reconciliación de órdenes ambiguas),
   * serializada por `rateLimitedGet`.
   */
  async searchDocuments(params: { state?: number }): Promise<any[]> {
    const state = params?.state ?? 0;
    const results: any[] = [];
    let offset = 0;
    let totalCount: number | undefined;

    for (let page = 0; page < MAX_SEARCH_PAGES; page += 1) {
      const path = `/documents.json?state=${state}&limit=${PAGE_LIMIT}&offset=${offset}`;
      let data: any;
      try {
        data = await this.rateLimitedGet(path);
      } catch (err: any) {
        // Fail-closed: un fallo de lectura NO es una ausencia. Antes este
        // catch devolvia [] y la conciliacion creia que el documento no
        // existia (habilitando un POST duplicado hacia BSale).
        throw new Error(buildBsaleReadFailedMessage(path, err));
      }

      const items = Array.isArray(data?.items) ? data.items : [];
      results.push(...items);
      offset += items.length;

      if (typeof data?.count === 'number' && Number.isFinite(data.count)) {
        totalCount = Number(data.count);
      }

      // Pagina vacia o parcial: no hay mas documentos que leer.
      if (items.length < PAGE_LIMIT) return results;
      if (totalCount !== undefined && offset >= totalCount) return results;
    }

    throw new Error(
      `BSALE_SEARCH_TRUNCATED: GET /documents.json?state=${state} alcanzo el tope de ` +
        `${MAX_SEARCH_PAGES} paginas sin agotar count.`,
    );
  }

  /**
   * T9c — Consulta acotada de documentos de venta en BSale por sucursal, tipos de
   * documento y ventana `since`, serializada por `rateLimitedGet`.
   *
   * Nota API BSale v1: `/documents.json` usa `officeid` (minúsculas),
   * `emissiondaterange=[startEpoch,endEpoch]` y `documenttypeid` de a un tipo por
   * consulta (los valores separados por coma solo filtran por el primero).
   */
  async listDocuments(params: BsaleListDocumentsParams): Promise<BsaleDocumentSummary[]> {
    const officeId = Number(params.officeId);
    const docTypes = Array.from(
      new Set(
        (params.documentTypeIds ?? [])
          .map((id) => Number(id))
          .filter((id) => Number.isFinite(id) && id > 0),
      ),
    );
    const docTypeSet = new Set(docTypes);
    // BSale almacena `emissionDate` a medianoche UTC (00:00:00Z) del DÍA DE
    // LIMA de la venta. Si `since` tiene hora > 00:00:00Z (p. ej. `lastSync`
    // del ciclo anterior), filtrar con el timestamp exacto excluye TODAS las
    // ventas emitidas ese mismo día. Truncar al inicio del día UTC cubre el día
    // corriente, pero NO basta: una venta emitida 19:41 PET (= 00:41Z del día
    // UTC siguiente, generationDate real) lleva emissionDate a medianoche UTC
    // del día de Lima ANTERIOR — en cuanto el poller cruza la medianoche UTC,
    // un rango que empieza ese día la excluye para siempre (TK09-1095 id 18380:
    // emissionDate=1796947200 vs generationDate 2026-12-12T00:41Z; TK08-1078
    // perdida igual). Por eso la ventana retrocede un día UTC extra: cubre el
    // emissionDate de ayer-Lima y hoy; la ingestión es idempotente por
    // `bsaleDocumentId` y absorbe los duplicados del solape.
    const rawSinceSeconds = Math.floor(params.since.getTime() / 1000);
    const sinceSeconds = Math.floor(rawSinceSeconds / 86400) * 86400 - 86400;
    const untilSeconds = Math.max(sinceSeconds, Math.floor(Date.now() / 1000));
    const pageLimit = Math.min(PAGE_LIMIT, Math.max(1, Number(params.limit) || PAGE_LIMIT));

    const typeQueries: Array<number | null> = docTypes.length > 0 ? docTypes : [null];
    const byId = new Map<number, BsaleDocumentSummary>();

    for (const docTypeId of typeQueries) {
      let offset = 0;
      for (let page = 0; page < 40; page += 1) {
        const typeParam = docTypeId !== null ? `&documenttypeid=${docTypeId}` : '';
        const path =
          `/documents.json?officeid=${officeId}` +
          typeParam +
          `&emissiondaterange=[${sinceSeconds},${untilSeconds}]` +
          `&limit=${pageLimit}` +
          `&offset=${offset}` +
          `&expand=${BSALE_DOCUMENT_EXPAND}`;

        let data: any;
        try {
          data = await this.rateLimitedGet(path);
        } catch (err: any) {
          throw new Error(buildBsaleReadFailedMessage(path, err));
        }

        const items = Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];

        for (const item of items) {
          const id = idOf(item?.id);
          if (id === undefined || id <= 0) continue;

          const documentTypeId =
            idOf(item?.document_type_id) ??
            idOf(item?.documentTypeId) ??
            idOf(item?.document_type) ??
            idOf(item?.documentType) ??
            docTypeId;
          const expandedSellers = unwrapExpandedArray(item?.sellers);
          const sellerId =
            idOf(expandedSellers[0]) ??
            idOf(item?.seller_id) ??
            idOf(item?.sellerId) ??
            idOf(item?.seller) ??
            idOf(item?.user_id) ??
            idOf(item?.userId) ??
            idOf(item?.user) ??
            null;
          const resolvedOfficeId =
            idOf(item?.office_id) ?? idOf(item?.officeId) ?? idOf(item?.office) ?? null;

          if (resolvedOfficeId !== null && resolvedOfficeId !== officeId) {
            continue;
          }
          if (docTypeSet.size > 0 && documentTypeId !== null && !docTypeSet.has(documentTypeId)) {
            continue;
          }

          const rawEmission = item?.generationDate ?? item?.emission_date ?? item?.emissionDate;
          let emissionDate: Date | null = null;
          if (rawEmission instanceof Date && !Number.isNaN(rawEmission.getTime())) {
            emissionDate = rawEmission;
          } else if (rawEmission !== undefined && rawEmission !== null && rawEmission !== '') {
            const num = Number(rawEmission);
            if (Number.isFinite(num)) {
              const ms = num < 1e12 ? num * 1000 : num;
              const parsed = new Date(ms);
              if (!Number.isNaN(parsed.getTime())) emissionDate = parsed;
            } else if (typeof rawEmission === 'string') {
              const parsed = new Date(rawEmission);
              if (!Number.isNaN(parsed.getTime())) emissionDate = parsed;
            }
          }

          const rawState = item?.state ?? item?.status ?? 0;
          const status = Number.isFinite(Number(rawState)) ? Number(rawState) : 0;

          const rawTotal = item?.total_amount ?? item?.totalAmount ?? item?.total ?? 0;
          const total = Number.isFinite(Number(rawTotal)) ? Number(rawTotal) : 0;

          const rawSerial = item?.serial_number ?? item?.serialNumber;
          const serialNumber =
            typeof rawSerial === 'string' && rawSerial.trim() ? rawSerial.trim() : null;

          const rawNumber = item?.number;
          const number =
            rawNumber !== undefined && rawNumber !== null && rawNumber !== '' && Number.isFinite(Number(rawNumber))
              ? Number(rawNumber)
              : null;

          byId.set(id, {
            id,
            documentTypeId,
            sellerId,
            officeId: resolvedOfficeId,
            emissionDate,
            status,
            total,
            serialNumber,
            number,
          });
        }

        const count = Number(data?.count);
        offset += items.length;
        if (items.length < pageLimit || (Number.isFinite(count) && offset >= count)) {
          break;
        }
      }
    }

    return Array.from(byId.values());
  }

  /**
   * Lectura verbatim de un cliente BSale resuelto por igualdad EXACTA de código
   * DNI/RUC, serializada por `rateLimitedGet`.
   */
  async readClientByCode(
    code: string,
  ): Promise<
    | { ok: true; client: any }
    | {
        ok: false;
        error: 'CLIENT_LOOKUP_FAILED' | 'CLIENT_NOT_FOUND' | 'CLIENT_FETCH_FAILED';
        code: string;
        clientId?: number;
        status?: number;
        detail?: string;
      }
  > {
    const cleanCode = (code || '').trim();
    let data: { items?: any[] };
    try {
      data = await this.rateLimitedGet<{ items?: any[] }>(
        `/clients.json?code=${encodeURIComponent(cleanCode)}`,
      );
    } catch (err: any) {
      if (typeof err?.status === 'number') {
        return { ok: false, error: 'CLIENT_LOOKUP_FAILED', code: cleanCode, status: err.status };
      }
      return {
        ok: false,
        error: 'CLIENT_FETCH_FAILED',
        code: cleanCode,
        detail: String(err?.message || err),
      };
    }

    const items: any[] = Array.isArray(data?.items) ? data.items : [];
    const match = items.find((item) => String(item?.code) === cleanCode);
    if (!match?.id) {
      return { ok: false, error: 'CLIENT_NOT_FOUND', code: cleanCode };
    }

    try {
      const client = await this.rateLimitedGet(`/clients/${match.id}.json`);
      return { ok: true, client };
    } catch (err: any) {
      if (typeof err?.status === 'number') {
        return {
          ok: false,
          error: 'CLIENT_FETCH_FAILED',
          code: cleanCode,
          clientId: match.id,
          status: err.status,
        };
      }
      return {
        ok: false,
        error: 'CLIENT_FETCH_FAILED',
        code: cleanCode,
        detail: String(err?.message || err),
      };
    }
  }

  /**
   * HU-009 CA-1 — LECTURA de observaciones escritas EN BSale (dirección
   * contraria al espejo): `GET /documents/{id}.json` (comment) +
   * `GET /documents/{id}/attributes.json` (atributos dinámicos).
   *
   * · Cada GET pasa por la cola con intervalo mínimo (rate limit de BSale).
   * · Fallo del documento → BSALE_READ_FAILED (el llamador lo traduce al
   *   estado de hueco honesto: nada se importa como si fuera nuevo).
   * · Los atributos son COMPLEMENTO mejor-esfuerzo: si ese sub-recurso no
   *   existe en la instancia, el comentario sigue leyéndose.
   */
  async readDocumentObservations(
    documentId: number,
  ): Promise<BsaleDocumentObservationRead> {
    if (!Number.isFinite(documentId) || documentId <= 0) {
      throw new Error(`BSALE_READ_FAILED: documento BSale inválido («${documentId}»).`);
    }

    let document: any;
    let rawAttributes: any[];
    try {
      const res = await this.readDocumentWithAttributes(documentId);
      document = res.document;
      rawAttributes = res.rawAttributes;
    } catch (err: any) {
      throw new Error(
        `BSALE_READ_FAILED: GET /documents/${documentId}.json → ${String(err?.message || err)}`,
      );
    }
    const rawComment = typeof document?.comment === 'string' ? document.comment.trim() : '';

    const attributes: BsaleDocumentAttributeRead[] = rawAttributes
      .map((item: any) => ({
        id: item?.id ?? item?.dynamicAttribute?.id ?? null,
        name:
          (typeof item?.name === 'string' && item.name) ||
          (typeof item?.dynamicAttribute?.name === 'string' &&
            item.dynamicAttribute.name) ||
          null,
        value: typeof item?.value === 'string' ? item.value : null,
      }))
      .filter((item: BsaleDocumentAttributeRead) => Boolean(item.value));

    return { comment: rawComment || null, attributes };
  }

  /**
   * HU-009 CA-1 — LECTURA de la nota del cliente BSale (`note`), resuelta por
   * igualdad EXACTA de código DNI/RUC (misma política que el espejo).
   * `CLIENT_NOT_FOUND` NO es un fallo de lectura: el llamador lo trata como
   * «esta fuente no tiene nada».
   */
  async readClientNote(code: string): Promise<{ clientId: number; note: string | null }> {
    const cleanCode = (code || '').trim();
    if (!validateCustomerDocument(cleanCode).valid) {
      throw new Error(
        `BSALE_READ_FAILED: el pedido no tiene DNI/RUC válido para leer la nota del cliente («${
          cleanCode || 'vacío'
        }»).`,
      );
    }

    let items: any[];
    try {
      const res = await this.rateLimitedGet<{ items?: any[] }>(
        `/clients.json?code=${encodeURIComponent(cleanCode)}`,
      );
      items = Array.isArray(res?.items) ? res.items : [];
    } catch (err: any) {
      throw new Error(
        `BSALE_READ_FAILED: GET /clients.json?code=${cleanCode} → ${String(
          err?.message || err,
        )}`,
      );
    }
    const match = items.find((item: any) => String(item?.code) === cleanCode);
    if (!match?.id) {
      throw new Error(`CLIENT_NOT_FOUND: ningún cliente con código «${cleanCode}»`);
    }

    let client: any;
    try {
      client = await this.rateLimitedGet(`/clients/${Number(match.id)}.json`);
    } catch (err: any) {
      throw new Error(
        `BSALE_READ_FAILED: GET /clients/${match.id}.json → ${String(err?.message || err)}`,
      );
    }
    const note = typeof client?.note === 'string' && client.note.trim() ? client.note : null;
    return { clientId: Number(match.id), note };
  }

  /**
   * Crea un despacho real en BSale (`POST /v1/shippings.json`) asociado a un
   * documento emitido para ejecutar el descuento de stock en almacén.
   */
  async createDocumentShipping(
    input: BsaleDocumentShippingInput,
  ): Promise<BsaleDocumentShippingResult> {
    const documentTypeId = Number(process.env.BSALE_DISPATCH_DOCUMENT_TYPE_ID) || 47;
    const [doc, detailsRes] = await Promise.all([
      this.http.get<any>(`/documents/${input.bsaleDocumentId}.json`),
      this.http.get<any>(`/documents/${input.bsaleDocumentId}/details.json`),
    ]);

    const officeId = Number(doc?.office?.id) || Number(process.env.BSALE_OFFICE_ID) || 3;
    const clientId = Number(doc?.client?.id) || undefined;
    const items = Array.isArray(detailsRes?.items)
      ? detailsRes.items
      : Array.isArray(detailsRes)
        ? detailsRes
        : [];
    // El DESPACHO BSale debe cubrir TODAS las líneas del documento, incluido el
    // concepto de envío (variant 453 Olva, 454 Shalom). Antes se excluía el
    // servicio de courier y el comprobante quedaba «pendiente de despacho» en
    // BSale: el operador tenía que despachar dos veces (productos desde FUSE y
    // el envío a mano en BSale). El despacho completo lo deja cerrado.
    const details = items
      .filter((i: any) => Number(i?.id) > 0 && Number(i?.quantity) > 0)
      .map((i: any) => ({
        quantity: Number(i.quantity),
        detailId: Number(i.id),
      }));

    if (details.length === 0) {
      throw new Error('BSALE_SHIPPING_NO_DETAILS');
    }

    const res = await this.http.post<any>('/shippings.json', {
      documentTypeId,
      officeId,
      ...(clientId ? { clientId } : {}),
      shippingDate: Math.floor(Date.now() / 1000),
      shippingTypeId: 1,
      address: input.address || 'LIMA',
      municipality: input.municipality || 'LIMA',
      city: input.city || 'LIMA',
      recipient: input.recipient || 'CLIENTE FUSE',
      declareSii: 0,
      details,
    });

    // El POST de BSale no devuelve la guía expandida: `res.guide.serialNumber`
    // llega vacío, así que el correlativo real del despacho (DC01-xxxx) se
    // relee desde el despacho recién creado. Sin esta lectura FUSE marcaba el
    // despacho como creado pero persistía el serial vacío.
    const shippingId = Number(res?.id || 0);
    let guideSerial = String(res?.guide?.serialNumber ?? '').trim() || null;
    if (!guideSerial && shippingId > 0) {
      try {
        const read = await this.http.get<any>(
          `/shippings/${shippingId}.json?expand=${encodeURIComponent('[guide]')}`,
        );
        guideSerial = String(read?.guide?.serialNumber ?? '').trim() || null;
      } catch {
        // El despacho ya existe en BSale; el cron de reconciliación recupera
        // el correlativo desde la relación auditada.
      }
    }

    return {
      shippingId,
      guideNumber: res?.guide?.number ?? null,
      guideSerial,
    };
  }

  /**
   * Anulación real en BSale (S2): la API v1 no permite `DELETE` de un documento
   * emitido, así que la vía oficial es una devolución por el TOTAL
   * (`POST /v1/returns.json`) que genera la nota de crédito («TICKET DEVOLUCION»
   * en producción) y devuelve el stock.
   *
   * Idempotente: si el documento ya tiene una devolución se devuelve la
   * existente con `alreadyVoided: true` y NO se crea otra (una segunda nota de
   * crédito devolvería el stock dos veces).
   */
  async voidDocument(input: BsaleDocumentVoidInput): Promise<BsaleDocumentVoidResult> {
    const documentId = Number(input?.bsaleDocumentId);
    if (!Number.isFinite(documentId) || documentId <= 0) {
      throw new Error(
        `BSALE_VOID_INVALID_DOCUMENT: el documento BSale «${String(
          input?.bsaleDocumentNumber ?? input?.bsaleDocumentId ?? '',
        )}» no es válido.`,
      );
    }
    // El operador reconoce el comprobante por su código (TK08-1077), nunca por
    // el id interno de BSale: los mensajes usan el código cuando se conoce.
    const docRef = String(input?.bsaleDocumentNumber ?? '').trim() || `#${documentId}`;
    const reason = String(input?.reason ?? '').trim();
    if (!reason) {
      throw new Error('BSALE_VOID_REASON_REQUIRED: indica el motivo de la anulación.');
    }

    // 1) Idempotencia: una sola nota de crédito por documento.
    let existingReturns: any[] = [];
    try {
      const res = await this.http.get<{ items?: any[] }>(
        `/returns.json?referencedocumentid=${documentId}`,
      );
      existingReturns = Array.isArray(res?.items) ? res.items : [];
    } catch (err: any) {
      throw new Error(
        `BSALE_VOID_LOOKUP_FAILED: no se pudo verificar si el documento ${docRef} ya fue anulado (${sanitizeBsaleErrorDetail(
          err?.message || err,
        )}). No se modificó nada.`,
      );
    }
    const already = existingReturns.find((r) => Number(r?.id) > 0);
    if (already) {
      const creditNoteDocumentId = idOf(already?.credit_note) ?? null;
      return {
        returnId: Number(already.id),
        creditNoteDocumentId,
        creditNoteNumber: await this.readCreditNoteNumber(creditNoteDocumentId),
        alreadyVoided: true,
      };
    }

    // 2) Documento + líneas REALES: la devolución cubre todas las líneas.
    let doc: any;
    let detailsRes: any;
    try {
      [doc, detailsRes] = await Promise.all([
        this.http.get<any>(`/documents/${documentId}.json`),
        this.http.get<any>(`/documents/${documentId}/details.json`),
      ]);
    } catch (err: any) {
      throw new Error(
        `BSALE_VOID_READ_FAILED: no se pudo leer el documento ${docRef} (${sanitizeBsaleErrorDetail(
          err?.message || err,
        )}). No se modificó nada.`,
      );
    }
    if (!doc || typeof doc !== 'object') {
      throw new Error(`BSALE_VOID_READ_FAILED: BSale no devolvió el documento ${docRef}.`);
    }
    const rawDetails = Array.isArray(detailsRes?.items)
      ? detailsRes.items
      : Array.isArray(detailsRes)
        ? detailsRes
        : [];
    const details = rawDetails
      .filter((i: any) => Number(i?.id) > 0 && Number(i?.quantity) > 0)
      .map((i: any) => ({
        documentDetailId: Number(i.id),
        quantity: Number(i.quantity),
        unitValue: 0,
      }));
    if (details.length === 0) {
      throw new Error(
        `BSALE_VOID_NO_DETAILS: el documento BSale ${docRef} no tiene líneas para devolver.`,
      );
    }

    const officeId = Number(doc?.office?.id) || Number(process.env.BSALE_OFFICE_ID) || 3;
    const creditNoteDocumentTypeId = await this.resolveCreditNoteDocumentTypeId();
    // Producción usa type 3 (lo mismo que hace el staff con «Anular» en BSale).
    const returnType = Number(process.env.BSALE_RETURN_TYPE) || 3;
    const now = Math.floor(Date.now() / 1000);

    let created: any;
    try {
      created = await this.http.post<any>('/returns.json', {
        documentTypeId: creditNoteDocumentTypeId,
        officeId,
        referenceDocumentId: documentId,
        emissionDate: now,
        expirationDate: now,
        motive: reason.slice(0, 255),
        type: returnType,
        priceAdjustment: 0,
        editTexts: 0,
        details,
      });
    } catch (err: any) {
      throw new Error(
        `BSALE_VOID_FAILED: BSale rechazó la anulación del documento ${docRef} (${sanitizeBsaleErrorDetail(
          err?.message || err,
        )}). No se modificó nada.`,
      );
    }
    const returnId = idOf(created?.id);
    if (returnId === undefined) {
      throw new Error(
        `BSALE_VOID_FAILED: BSale no devolvió el identificador de la devolución del documento ${docRef}.`,
      );
    }
    const creditNoteDocumentId = idOf(created?.credit_note) ?? null;
    return {
      returnId,
      creditNoteDocumentId,
      creditNoteNumber: await this.readCreditNoteNumber(creditNoteDocumentId),
      alreadyVoided: false,
    };
  }

  /**
   * Estado de anulación de un documento: anulado (`state === 1`) o con
   * devolución asociada. Solo lectura; falla cerrado si BSale no responde.
   */
  async getDocumentVoidState(
    bsaleDocumentId: number,
    bsaleDocumentNumber?: string | null,
  ): Promise<BsaleDocumentVoidState> {
    const documentId = Number(bsaleDocumentId);
    if (!Number.isFinite(documentId) || documentId <= 0) {
      throw new Error(
        `BSALE_VOID_INVALID_DOCUMENT: el documento BSale «${String(
          bsaleDocumentNumber ?? bsaleDocumentId ?? '',
        )}» no es válido.`,
      );
    }
    const docRef = String(bsaleDocumentNumber ?? '').trim() || `#${documentId}`;
    let doc: any;
    try {
      doc = await this.http.get<any>(`/documents/${documentId}.json`);
    } catch (err: any) {
      throw new Error(
        `BSALE_VOID_READ_FAILED: no se pudo leer el documento ${docRef} (${sanitizeBsaleErrorDetail(
          err?.message || err,
        )}).`,
      );
    }
    if (!doc || typeof doc !== 'object') {
      throw new Error(`BSALE_VOID_READ_FAILED: BSale no devolvió el documento ${docRef}.`);
    }
    const state = Number(doc.state ?? doc.status ?? 0);
    if (state === 1) {
      return { state, hasReturn: false, creditNoteDocumentId: null, creditNoteNumber: null };
    }
    let existingReturns: any[] = [];
    try {
      const res = await this.http.get<{ items?: any[] }>(
        `/returns.json?referencedocumentid=${documentId}`,
      );
      existingReturns = Array.isArray(res?.items) ? res.items : [];
    } catch (err: any) {
      throw new Error(
        `BSALE_VOID_LOOKUP_FAILED: no se pudo verificar si el documento ${docRef} tiene devolución (${sanitizeBsaleErrorDetail(
          err?.message || err,
        )}).`,
      );
    }
    const already = existingReturns.find((r) => Number(r?.id) > 0);
    const creditNoteDocumentId = already ? (idOf(already?.credit_note) ?? null) : null;
    return {
      state,
      hasReturn: Boolean(already),
      creditNoteDocumentId,
      creditNoteNumber: already ? await this.readCreditNoteNumber(creditNoteDocumentId) : null,
    };
  }

  /**
   * Anula despachos activos (`DC01`) asociados a un documento BSale mediante
   * `DELETE /v1/shippings/:id.json`. Devuelve el stock a la oficina sin tocar
   * la boleta/ticket de venta. Idempotente si todos ya estaban anulados.
   */
  async voidDocumentShipping(
    bsaleDocumentId: number,
    shippingSerial?: string | null,
  ): Promise<{ voidedShippingIds: number[]; alreadyVoided: boolean }> {
    if (!Number.isInteger(bsaleDocumentId) || bsaleDocumentId <= 0) {
      throw new Error('BSALE_SHIPPING_VOID_INVALID_DOC: bsaleDocumentId inválido.');
    }
    if (typeof this.http.delete !== 'function') {
      throw new Error(
        'BSALE_SHIPPING_VOID_UNSUPPORTED: el cliente BSale no soporta DELETE /shippings/:id.json.',
      );
    }
    let items: any[] = [];
    try {
      const res = await this.http.get<{ items?: any[] }>(
        `/shippings.json?documentid=${bsaleDocumentId}`,
      );
      items = Array.isArray(res?.items) ? res.items : [];
    } catch (err: any) {
      throw new Error(
        `BSALE_SHIPPING_VOID_LOOKUP_FAILED: no se pudieron consultar despachos del documento ${bsaleDocumentId} (${sanitizeBsaleErrorDetail(
          err?.message || err,
        )}).`,
      );
    }

    const active = items.filter((s: any) => Number(s?.id) > 0 && Number(s?.state ?? 0) === 0);
    if (active.length === 0) {
      return { voidedShippingIds: [], alreadyVoided: true };
    }

    const voidedShippingIds: number[] = [];
    for (const shipping of active) {
      const shippingId = Number(shipping.id);
      try {
        await this.http.delete(`/shippings/${shippingId}.json`);
        voidedShippingIds.push(shippingId);
      } catch (err: any) {
        const ref = shippingSerial ? `${shippingSerial} (id ${shippingId})` : `id ${shippingId}`;
        throw new Error(
          `BSALE_SHIPPING_VOID_FAILED: BSale rechazó anular el despacho ${ref} (${sanitizeBsaleErrorDetail(
            err?.message || err,
          )}).`,
        );
      }
    }

    return { voidedShippingIds, alreadyVoided: false };
  }

  /**
   * Tipo de documento de nota de crédito para la devolución: env
   * `BSALE_CREDIT_NOTE_DOCUMENT_TYPE_ID` o descubrimiento único por
   * `isCreditNote === 1` (producción: 40 «TICKET DEVOLUCION»). Con cero o varios
   * candidatos falla cerrado en lugar de adivinar.
   */
  private async resolveCreditNoteDocumentTypeId(): Promise<number> {
    const fromEnv = Number(process.env.BSALE_CREDIT_NOTE_DOCUMENT_TYPE_ID);
    if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv;
    let items: any[] = [];
    try {
      const res = await this.http.get<{ items?: any[] }>('/document_types.json?limit=100');
      items = Array.isArray(res?.items) ? res.items : [];
    } catch (err: any) {
      throw new Error(
        `BSALE_VOID_CREDIT_NOTE_TYPE_UNRESOLVED: ${sanitizeBsaleErrorDetail(err?.message || err)}`,
      );
    }
    const candidates = Array.from(
      new Set(
        items
          .filter((d: any) => Number(d?.isCreditNote) === 1 && Number(d?.state ?? 0) === 0)
          .map((d: any) => idOf(d?.id))
          .filter((value): value is number => value !== undefined && value > 0),
      ),
    );
    if (candidates.length === 1) return candidates[0];
    throw new Error(
      `BSALE_VOID_CREDIT_NOTE_TYPE_UNRESOLVED: BSale expone ${candidates.length} tipos de nota de crédito activos; define BSALE_CREDIT_NOTE_DOCUMENT_TYPE_ID.`,
    );
  }

  /** Correlativo de la nota de crédito (best-effort: la anulación ya ocurrió). */
  private async readCreditNoteNumber(documentId: number | null): Promise<number | null> {
    if (documentId === null || documentId <= 0) return null;
    try {
      const nc = await this.http.get<any>(`/documents/${documentId}.json`);
      const number = Number(nc?.number);
      return Number.isFinite(number) ? number : null;
    } catch {
      return null;
    }
  }

  /**
   * GET de SOLO LECTURA serializado con intervalo mínimo (rate limit BSale).
   * Una petición cada BSALE_READ_MIN_INTERVAL_MS por adaptador.
   */
  private rateLimitedGet<T = any>(path: string): Promise<T> {
    const run = this.readQueue.then(async () => {
      const wait = BSALE_READ_MIN_INTERVAL_MS - (Date.now() - this.lastReadAt);
      if (wait > 0) {
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
      this.lastReadAt = Date.now();
      return this.http.get<T>(path);
    });
    this.readQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
