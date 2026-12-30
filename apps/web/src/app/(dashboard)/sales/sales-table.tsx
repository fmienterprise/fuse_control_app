'use client';

import React from 'react';
import { Button } from '@/components/ui/button';
import { Pagination } from '@/components/ui/pagination';
import Link from 'next/link';
import { RefreshCw } from 'lucide-react';
import {
  deriveFiscalOrderStatus,
  deriveOperationalShippingStatus,
  isBsaleVoidedOrder,
  isDirectStoreSale,
  isOperationalPickup,
  isOperationalShipping,
  isPickupDocumentType,
  type SalesOrderStatusInput,
  type FiscalOrderStatusBadge,
  type OperationalShippingStatusBadge,
} from '@/lib/shipping/sales-operational-status';
import {
  isProvinciaDestination,
  resolvePreselectedCarrier,
} from './view/sales-view-helpers';

export type OrderSource = 'SHOPIFY' | 'BSALE';
export type OrderChannel = 'WEB' | 'REDES' | 'TIENDA';
export type OriginFilterKey = 'SHOPIFY' | 'BSALE_WEB' | 'BSALE_REDES' | 'BSALE_TIENDA';
export type ModalityFilter = 'ALL' | 'RECOJO' | 'ENVIO';
export type PhaseFilter =
  | 'ALL'
  | 'ALISTAR'
  | 'COTIZAR'
  | 'GUIA'
  | 'DESPACHAR'
  | 'ENTREGAR'
  | 'COMPLETADOS'
  | 'ANULADOS';

export interface SalesListState {
  state: string;
  search: string;
  selectedOrigins: OriginFilterKey[];
  channelFilter: 'ALL' | OrderChannel;
  modalityFilter: ModalityFilter;
  phaseFilter: PhaseFilter;
  dateFrom: string;
  dateTo: string;
  page: number;
  pageSize: number;
}

interface OrderLineItem {
  id: string;
  quantity: number;
  shopifyUnitPricePen: string;
  isShippingService: boolean;
}

export interface OrderRecord extends Omit<SalesOrderStatusInput, 'shopifyOrderId'> {
  shopifyOrderId: string | null;
  source?: OrderSource | string | null;
  channel?: OrderChannel | string | null;
  bsaleSerialNumber?: string | null;
  shippingGuideNumber?: string | null;
  shippingDispatchSerial?: string | null;
  customerCarrierHint?: string | null;
  /** Provincia del cliente devuelta por GET /api/sales/orders. */
  customerProvince?: string | null;
  customerDistrict?: string | null;
  /** Departamento de la agencia elegida (P2) devuelto por GET /api/sales/orders. */
  deliveryBranchDepartment?: string | null;
  sellerId?: number | null;
  /** T16 — canal de venta (WEB/REDES/TIENDA). */
  salesChannel?: string | null;
  /** T16 — vendedor BSale (para identificar usuario de red). */
  sellerName?: string | null;
  errorCode?: string | null;
  emissionDate?: string | null;
  createdAt?: string | null;
  status?: number | string | null;
  lines: OrderLineItem[];
}

export interface OriginBadgeInfo {
  key: OriginFilterKey;
  label: 'Shopify' | 'BSale Web' | 'BSale Redes' | 'BSale Tienda';
  source: OrderSource;
  channel: OrderChannel;
  badgeClassName: string;
}

export const ORIGIN_FILTER_OPTIONS: ReadonlyArray<{
  key: OriginFilterKey;
  label: OriginBadgeInfo['label'];
  source: OrderSource;
  channel: OrderChannel;
}> = [
  { key: 'SHOPIFY', label: 'Shopify', source: 'SHOPIFY', channel: 'WEB' },
  { key: 'BSALE_WEB', label: 'BSale Web', source: 'BSALE', channel: 'WEB' },
  { key: 'BSALE_REDES', label: 'BSale Redes', source: 'BSALE', channel: 'REDES' },
  { key: 'BSALE_TIENDA', label: 'BSale Tienda', source: 'BSALE', channel: 'TIENDA' },
];

export const CHANNEL_FILTER_OPTIONS: ReadonlyArray<{
  value: 'ALL' | OrderChannel;
  label: string;
}> = [
  { value: 'ALL', label: 'Todos los canales' },
  { value: 'WEB', label: 'Web' },
  { value: 'REDES', label: 'Redes' },
  { value: 'TIENDA', label: 'Tienda' },
];

export const MODALITY_FILTER_OPTIONS: ReadonlyArray<{
  value: ModalityFilter;
  label: string;
}> = [
  { value: 'ALL', label: 'Todas las modalidades' },
  { value: 'RECOJO', label: 'Recojo' },
  { value: 'ENVIO', label: 'Envío' },
];

export const PHASE_FILTER_OPTIONS: ReadonlyArray<{
  value: PhaseFilter;
  label: string;
}> = [
  { value: 'ALL', label: 'Todas las fases' },
  { value: 'ALISTAR', label: 'Alistar pedido' },
  { value: 'COTIZAR', label: 'Confirmar cotización' },
  { value: 'GUIA', label: 'Emitir / registrar guía' },
  { value: 'DESPACHAR', label: 'Despachar' },
  { value: 'ENTREGAR', label: 'Entregar en mostrador' },
  { value: 'COMPLETADOS', label: 'Completados' },
  { value: 'ANULADOS', label: 'Anulados' },
];

export function normalizeOrderSource(rawSource?: string | null): OrderSource {
  return String(rawSource ?? 'SHOPIFY').toUpperCase() === 'BSALE' ? 'BSALE' : 'SHOPIFY';
}

export function normalizeOrderChannel(
  rawChannel?: string | null,
  source: OrderSource = 'SHOPIFY',
): OrderChannel {
  if (source === 'SHOPIFY') return 'WEB';
  const upper = String(rawChannel ?? 'WEB').toUpperCase();
  if (upper === 'REDES') return 'REDES';
  if (upper === 'TIENDA') return 'TIENDA';
  return 'WEB';
}

export function deriveOriginBadge(order: {
  source?: string | null;
  channel?: string | null;
}): OriginBadgeInfo {
  const source = normalizeOrderSource(order.source);
  const channel = normalizeOrderChannel(order.channel, source);

  if (source === 'SHOPIFY') {
    return {
      key: 'SHOPIFY',
      label: 'Shopify',
      source: 'SHOPIFY',
      channel: 'WEB',
      badgeClassName: 'bg-[#072C2C] text-[#00D4AA] border border-[#072C2C]',
    };
  }
  if (channel === 'REDES') {
    return {
      key: 'BSALE_REDES',
      label: 'BSale Redes',
      source: 'BSALE',
      channel: 'REDES',
      badgeClassName: 'bg-purple-100 text-purple-800 border border-purple-200',
    };
  }
  if (channel === 'TIENDA') {
    return {
      key: 'BSALE_TIENDA',
      label: 'BSale Tienda',
      source: 'BSALE',
      channel: 'TIENDA',
      badgeClassName: 'bg-amber-100 text-amber-900 border border-amber-200',
    };
  }
  return {
    key: 'BSALE_WEB',
    label: 'BSale Web',
    source: 'BSALE',
    channel: 'WEB',
    badgeClassName: 'bg-sky-100 text-sky-800 border border-sky-200',
  };
}

export function isShippingModality(
  order: Pick<OrderRecord, 'documentTypeId' | 'channel'> & { deliveryMode?: string | null },
): boolean {
  return isOperationalShipping(order.documentTypeId, order.deliveryMode);
}

/**
 * Courier visible en el listado: la cotización confirmada manda; si aún no se
 * cotizó, la AGENCIA real de BSale; y solo como último recurso el método de
 * envío de Shopify (variante 453/454).
 */
export function resolveDisplayCarrier(order: OrderRecord): 'shalom' | 'olva' {
  return resolvePreselectedCarrier(order);
}

export function isPickupOrStoreModality(
  order: Pick<OrderRecord, 'documentTypeId' | 'channel'> & { deliveryMode?: string | null },
): boolean {
  if (isShippingModality(order)) return false;
  if (isOperationalPickup(order.documentTypeId, order.deliveryMode)) return true;
  if (String(order.channel ?? '').toUpperCase() === 'TIENDA') return true;
  return true;
}

function isVoidedBsaleOrder(order: Pick<OrderRecord, 'state' | 'status' | 'errorCode'>): boolean {
  if (order.errorCode === 'BSALE_VOIDED') {
    return true;
  }
  const st = String(order.state ?? '').toUpperCase();
  if (
    st === 'ANULADO' ||
    st === 'CANCELED' ||
    st === 'CANCELLED' ||
    st === 'CANCELLED_NO_STOCK'
  ) {
    return true;
  }
  if (order.status === 1 || String(order.status ?? '').toUpperCase() === 'ANULADO') {
    return true;
  }
  return false;
}

export function deriveTableFiscalStatus(order: OrderRecord): FiscalOrderStatusBadge {
  if (
    isBsaleVoidedOrder(order) ||
    (normalizeOrderSource(order.source) === 'BSALE' && isVoidedBsaleOrder(order))
  ) {
    return {
      label: 'Anulado',
      detail: 'Documento BSale anulado',
      tone: 'neutral',
      badgeClassName: 'bg-neutral-100 text-neutral-500 border border-neutral-200',
    };
  }
  return deriveFiscalOrderStatus(order.state);
}

export interface TableOperationalDisplay extends OperationalShippingStatusBadge {
  noFuseFlow: boolean;
}

export function deriveTableOperationalStatus(order: OrderRecord): TableOperationalDisplay {
  const source = normalizeOrderSource(order.source);
  const flowState = String(order.shippingFlowState ?? '').trim() || null;
  const guide = String(order.shippingGuideNumber ?? '').trim();
  const hasGuide = Boolean(guide);
  const isShipping = isShippingModality(order);

  // Venta en Tienda (mostrador): sin flujo ni estado operativo (S17). Solo un
  // guion neutro; el comprobante lo cubre el estado fiscal. Anuladas siguen
  // mostrando «Anulado» (no es flujo).
  if (isDirectStoreSale(order) && !isVoidedBsaleOrder(order)) {
    return {
      label: '—',
      detail: '',
      step: 0,
      totalSteps: 0,
      nextActionLabel: 'Sin acciones',
      channelLabel: 'Venta en Tienda',
      done: true,
      held: false,
      tone: 'neutral',
      badgeClassName: 'bg-neutral-100 text-neutral-400 border border-neutral-200',
      dotClassName: 'bg-neutral-300',
      noFuseFlow: true,
    };
  }

  // BSale-only non-shipping/non-pickup counter sale without FUSE flow:
  // show BSale document status + "Sin flujo FUSE" badge.
  // BSale doc 45/50 (envío) and doc 49/51 (recojo) enter the FUSE operational flow.
  if (
    source === 'BSALE' &&
    !flowState &&
    !hasGuide &&
    !isShipping &&
    !isPickupDocumentType(order.documentTypeId)
  ) {
    const voided = isVoidedBsaleOrder(order);
    return {
      label: voided ? 'Anulado' : 'Emitido',
      detail: voided ? 'Documento BSale anulado' : 'Documento BSale emitido',
      step: 0,
      totalSteps: 0,
      nextActionLabel: 'Sin acciones',
      channelLabel: isShipping ? 'Envío BSale' : 'Mostrador / Recojo',
      done: !voided,
      held: false,
      tone: voided ? 'neutral' : 'info',
      badgeClassName: voided
        ? 'bg-neutral-100 text-neutral-600 border border-neutral-200'
        : 'bg-slate-100 text-slate-800 border border-slate-200',
      dotClassName: voided ? 'bg-neutral-400' : 'bg-slate-600',
      noFuseFlow: true,
    };
  }

  // Any FUSE-emitted Shopify order can also be voided. Preserve the BSale-only
  // no-flow presentation above, but never derive courier completion/actions.
  if (isBsaleVoidedOrder(order)) {
    return {
      ...deriveOperationalShippingStatus({
        ...order,
        shopifyOrderId: order.shopifyOrderId ?? '',
        documentTypeId: isShipping ? 50 : 49,
      }),
      noFuseFlow: false,
    };
  }

  // Channel-specific completion rules:
  // - Shipping (types 45, 50): completed when shippingFlowState === 'DISPATCHED'
  // - Pickup / Store (types 49, 51, tienda): completed when shippingFlowState === 'DELIVERED_STORE'
  if (isShipping && flowState === 'DISPATCHED') {
    const carrierLabel = resolveDisplayCarrier(order) === 'shalom' ? 'Shalom Pro' : 'Olva Courier';
    return {
      label: 'Despachado',
      detail: hasGuide ? `Fase 4/4 · Guía ${guide}` : `Fase 4/4 · ${carrierLabel}`,
      step: 4,
      totalSteps: 4,
      nextActionLabel: 'Sin acciones',
      channelLabel: carrierLabel,
      done: true,
      held: false,
      tone: 'success',
      badgeClassName: 'bg-emerald-100 text-emerald-800 border border-emerald-200',
      dotClassName: 'bg-emerald-600',
      noFuseFlow: false,
    };
  }

  if (!isShipping && flowState === 'DELIVERED_STORE') {
    return {
      label: 'Entregado en tienda',
      detail: 'Fase 2/2 · Flujo completado',
      step: 2,
      totalSteps: 2,
      nextActionLabel: 'Sin acciones',
      channelLabel: 'Recojo en Tienda',
      done: true,
      held: false,
      tone: 'success',
      badgeClassName: 'bg-emerald-100 text-emerald-800 border border-emerald-200',
      dotClassName: 'bg-emerald-600',
      noFuseFlow: false,
    };
  }

  // Normalize non-Shopify doc types (45 -> 50 shipping, 51/tienda -> 49 pickup) when delegating to shared mapper
  const normalizedDocTypeId = isShipping ? 50 : 49;
  const delegated = deriveOperationalShippingStatus({
    ...order,
    shopifyOrderId: order.shopifyOrderId ?? '',
    documentTypeId: normalizedDocTypeId,
  });

  return {
    ...delegated,
    noFuseFlow: false,
  };
}

export function resolveOrderSortTimestamp(order: Partial<OrderRecord>): number {
  const raw =
    order.emissionDate || order.shopifyCreatedAt || order.paidAt || order.createdAt || null;
  if (!raw) return 0;
  const ms = new Date(raw).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

export function matchesSalesPhaseFilter(order: OrderRecord, phaseFilter: PhaseFilter): boolean {
  if (phaseFilter === 'ALL') return true;
  const status = deriveTableOperationalStatus(order);
  if (phaseFilter === 'COMPLETADOS') return status.done;
  if (phaseFilter === 'ANULADOS') return status.label === 'Anulado';
  if (phaseFilter === 'ALISTAR') return status.label === 'Alistar pedido';
  if (phaseFilter === 'COTIZAR') return status.label === 'Confirmar cotización';
  if (phaseFilter === 'GUIA') {
    return status.label.startsWith('Emitir guía') || status.label.startsWith('Registrar guía');
  }
  if (phaseFilter === 'DESPACHAR') return status.label === 'Despachar';
  if (phaseFilter === 'ENTREGAR') return status.label === 'Entregar en mostrador';
  return false;
}

export function filterAndSortSalesOrders(
  orders: OrderRecord[],
  filters: {
    selectedOrigins: OriginFilterKey[];
    channelFilter: 'ALL' | OrderChannel;
    phaseFilter?: PhaseFilter;
    showBsaleTienda?: boolean;
  },
): OrderRecord[] {
  const originSet = new Set<OriginFilterKey>(filters.selectedOrigins);
  const hasOriginFilter = originSet.size > 0;
  const channelFilter = filters.channelFilter;
  const phaseFilter = filters.phaseFilter ?? 'ALL';
  const hideBsaleTienda =
    filters.showBsaleTienda === false &&
    !originSet.has('BSALE_TIENDA') &&
    channelFilter !== 'TIENDA';

  const filtered = orders.filter((order) => {
    const origin = deriveOriginBadge(order);
    if (hideBsaleTienda && origin.key === 'BSALE_TIENDA') {
      return false;
    }
    if (hasOriginFilter && !originSet.has(origin.key)) {
      return false;
    }
    if (channelFilter !== 'ALL' && origin.channel !== channelFilter) {
      return false;
    }
    return matchesSalesPhaseFilter(order, phaseFilter);
  });

  return [...filtered].sort((a, b) => {
    const ta = resolveOrderSortTimestamp(a);
    const tb = resolveOrderSortTimestamp(b);
    if (ta !== tb) return tb - ta;
    const na = Number(String(a.orderNumber ?? '').replace(/\D/g, '')) || 0;
    const nb = Number(String(b.orderNumber ?? '').replace(/\D/g, '')) || 0;
    return nb - na;
  });
}

const SALES_LIST_STATES = new Set([
  'ALL',
  'RECEIVED',
  'COMPLETED',
  'RECONCILING',
  'REVIEW_REQUIRED',
]);
const SALES_PAGE_SIZES = new Set([10, 25, 50]);

function parseIsoDateParam(value: string | null): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
    ? value
    : '';
}

/** Parse the complete list state stored in the /sales URL. */
export function parseSalesListState(
  params: Pick<URLSearchParams, 'get'>,
): SalesListState {
  const rawState = params.get('state') || 'ALL';
  const rawChannel = params.get('channel');
  const rawModality = params.get('modality');
  const rawPhase = params.get('phase');
  const originKeys = new Set<OriginFilterKey>(ORIGIN_FILTER_OPTIONS.map((option) => option.key));
  const selectedOrigins = Array.from(
    new Set(
      String(params.get('origin') || '')
        .split(',')
        .filter((key): key is OriginFilterKey => originKeys.has(key as OriginFilterKey)),
    ),
  );
  const rawPage = Number(params.get('page'));
  const rawPageSize = Number(params.get('pageSize'));

  return {
    state: SALES_LIST_STATES.has(rawState) ? rawState : 'ALL',
    search: params.get('search') || '',
    selectedOrigins,
    channelFilter:
      rawChannel === 'WEB' || rawChannel === 'REDES' || rawChannel === 'TIENDA'
        ? rawChannel
        : 'ALL',
    modalityFilter:
      rawModality === 'RECOJO' || rawModality === 'ENVIO' ? rawModality : 'ALL',
    phaseFilter: PHASE_FILTER_OPTIONS.some((option) => option.value === rawPhase)
      ? (rawPhase as PhaseFilter)
      : 'ALL',
    dateFrom: parseIsoDateParam(params.get('dateFrom')),
    dateTo: parseIsoDateParam(params.get('dateTo')),
    page: Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1,
    pageSize: SALES_PAGE_SIZES.has(rawPageSize) ? rawPageSize : 10,
  };
}

/** Build a shareable /sales URL; browser Back restores this exact state. */
export function buildSalesListPath(state: SalesListState): string {
  const params = new URLSearchParams();
  if (state.state !== 'ALL') params.append('state', state.state);
  if (state.search) params.append('search', state.search);
  if (state.selectedOrigins.length > 0) {
    params.append('origin', state.selectedOrigins.join(','));
  }
  if (state.channelFilter !== 'ALL') params.append('channel', state.channelFilter);
  if (state.modalityFilter !== 'ALL') params.append('modality', state.modalityFilter);
  if (state.phaseFilter !== 'ALL') params.append('phase', state.phaseFilter);
  if (state.dateFrom) params.append('dateFrom', state.dateFrom);
  if (state.dateTo) params.append('dateTo', state.dateTo);
  if (state.page > 1) params.append('page', String(state.page));
  if (state.pageSize !== 10) params.append('pageSize', String(state.pageSize));

  const query = params.toString();
  return query ? `/sales?${query}` : '/sales';
}

/** Preserve the complete list context when navigating to a sale detail. */
export function buildSalesOrderDetailPath(
  orderId: string,
  listState: SalesListState,
): string {
  const params = new URLSearchParams({
    uuid: orderId,
    returnTo: buildSalesListPath(listState),
  });
  return `/sales/view?${params.toString()}`;
}

/** Set to false to open sale details in the current tab instead of a new one. */
export const OPEN_SALE_DETAIL_IN_NEW_TAB = true;

export function navigateToSalesOrderDetail(
  orderId: string,
  listState: SalesListState,
  actions: { openNewTab: (path: string) => void; push: (path: string) => void },
  openInNewTab: boolean = OPEN_SALE_DETAIL_IN_NEW_TAB,
): void {
  const path = buildSalesOrderDetailPath(orderId, listState);
  if (openInNewTab) {
    actions.openNewTab(path);
    return;
  }
  actions.push(path);
}

export function buildSalesQueryParams(input: {
  state: string;
  search: string;
  selectedOrigins: OriginFilterKey[];
  channelFilter: 'ALL' | OrderChannel;
  modalityFilter?: ModalityFilter;
  dateFrom?: string;
  dateTo?: string;
  /** T42 — paginación server-side: la ventana de página la corta el backend. */
  page?: number;
  pageSize?: number;
}): URLSearchParams {
  const params = new URLSearchParams();
  if (input.state && input.state !== 'ALL') {
    params.append('state', input.state);
  }
  if (input.search) {
    params.append('search', input.search);
  }
  if (input.dateFrom) {
    params.append('dateFrom', input.dateFrom);
  }
  if (input.dateTo) {
    params.append('dateTo', input.dateTo);
  }
  if (input.modalityFilter === 'RECOJO') {
    params.append('documentTypeId', '49,51');
  } else if (input.modalityFilter === 'ENVIO') {
    params.append('documentTypeId', '45,50');
  }

  const activeSources = new Set<OrderSource>();
  const originChannels = new Set<OrderChannel>();
  for (const key of input.selectedOrigins) {
    const opt = ORIGIN_FILTER_OPTIONS.find((o) => o.key === key);
    if (opt) {
      activeSources.add(opt.source);
      originChannels.add(opt.channel);
    }
  }

  if (activeSources.size === 1) {
    params.append('source', Array.from(activeSources)[0]);
  } else if (activeSources.size > 1) {
    params.append('source', Array.from(activeSources).join(','));
  }

  if (input.channelFilter !== 'ALL') {
    params.append('channel', input.channelFilter);
  } else if (input.selectedOrigins.length === 1 && originChannels.size === 1) {
    params.append('channel', Array.from(originChannels)[0]);
  }

  // T42 — la lista descarga UNA página (page/limit), no la tabla completa.
  // `phase` NO se reenvía: SalesOrdersQuery (get-orders.query.ts) no lo
  // acepta y el filtrado por fase sigue siendo cliente sobre la ventana.
  if (Number.isInteger(input.page) && (input.page as number) > 0) {
    params.append('page', String(input.page));
  }
  if (Number.isInteger(input.pageSize) && (input.pageSize as number) > 0) {
    params.append('limit', String(input.pageSize));
  }

  return params;
}

export const SALES_SEARCH_DEBOUNCE_MS = 300;

export interface DebouncedSearchController {
  schedule: (value: string) => void;
  flush: (value: string) => void;
  cancel: () => void;
}

export function createDebouncedSearchController(
  onCommit: (value: string) => void,
  delayMs: number = SALES_SEARCH_DEBOUNCE_MS,
  timers: {
    setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
    clearTimeout: (id: ReturnType<typeof setTimeout>) => void;
  } = {
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id) => globalThis.clearTimeout(id),
  },
): DebouncedSearchController {
  let timerId: ReturnType<typeof setTimeout> | null = null;

  const cancel = () => {
    if (timerId !== null) {
      timers.clearTimeout(timerId);
      timerId = null;
    }
  };

  return {
    schedule(value: string) {
      cancel();
      timerId = timers.setTimeout(() => {
        timerId = null;
        onCommit(value);
      }, delayMs);
    },
    flush(value: string) {
      cancel();
      onCommit(value);
    },
    cancel,
  };
}

export function isBsaleRedesOrder(
  order: Pick<OrderRecord, 'source' | 'channel'>,
): boolean {
  const source = normalizeOrderSource(order.source);
  const channel = normalizeOrderChannel(order.channel, source);
  return source === 'BSALE' && channel === 'REDES';
}

function mapSocialNetworkLabel(rawText: string): string | null {
  const text = rawText.trim().toLowerCase();
  if (!text) return null;
  if (/\b(instagram|ing|ig)\b/.test(text)) return 'Instagram';
  if (/\b(whatsapp|whats\s*app|wsp|wa)\b/.test(text)) return 'WhatsApp';
  if (/\b(facebook|fb)\b/.test(text)) return 'Facebook';
  if (/\b(tiktok|tik\s*tok|tt|tk)\b/.test(text)) return 'TikTok';
  return null;
}

export function resolveSalesChannelDisplay(
  order: Pick<OrderRecord, 'salesChannel' | 'channel' | 'source' | 'sellerName'>,
): string | null {
  if (!isBsaleRedesOrder(order)) {
    return null;
  }
  const explicit = String(order.salesChannel ?? '').trim();
  const fromExplicit = mapSocialNetworkLabel(explicit);
  if (fromExplicit) return fromExplicit;

  const upperExplicit = explicit.toUpperCase();
  if (upperExplicit && upperExplicit !== 'REDES' && upperExplicit !== 'WEB' && upperExplicit !== 'TIENDA') {
    return explicit;
  }

  const fromSeller = mapSocialNetworkLabel(String(order.sellerName ?? ''));
  return fromSeller;
}

export function resolveNetworkUserDisplay(
  order: Pick<OrderRecord, 'sellerName' | 'source' | 'channel'>,
): string | null {
  if (!isBsaleRedesOrder(order)) {
    return null;
  }
  const name = String(order.sellerName ?? '').trim();
  return name || null;
}

export function resolveOrderCodeDisplay(
  order: Pick<OrderRecord, 'bsaleSerialNumber' | 'orderNumber' | 'salesId'>,
): { primary: string; secondary: string | null } {
  const serial = String(order.bsaleSerialNumber ?? '').trim();
  const orderNum = String(order.orderNumber ?? '').trim();
  if (serial) {
    return {
      primary: serial,
      secondary: orderNum && orderNum !== serial ? orderNum : null,
    };
  }
  return {
    primary: orderNum || String(order.salesId ?? '—'),
    secondary: orderNum ? 'Sin comprobante BSale' : null,
  };
}

export interface CronCountdownResult {
  label: string;
  remainingMs: number;
  expired: boolean;
}

export function formatCronCountdown(
  nextRunAtIso: string | null | undefined,
  nowMs: number = Date.now(),
): CronCountdownResult | null {
  if (!nextRunAtIso) return null;
  const targetMs = new Date(nextRunAtIso).getTime();
  if (!Number.isFinite(targetMs)) return null;
  const remainingMs = Math.max(0, targetMs - nowMs);
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  const label = hours > 0 ? `${String(hours).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
  return {
    label,
    remainingMs,
    expired: remainingMs <= 0,
  };
}

export type SocialChannelIconKind =
  | 'instagram'
  | 'tiktok'
  | 'facebook'
  | 'whatsapp'
  | 'social'
  | 'web'
  | 'store';

export function resolveSocialChannelKind(
  order: Pick<OrderRecord, 'salesChannel' | 'channel' | 'source' | 'sellerName'>,
): SocialChannelIconKind {
  const haystack = [order.salesChannel, order.sellerName]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (/\b(instagram|ing|ig)\b/.test(haystack)) return 'instagram';
  if (/\b(tiktok|tik\s*tok|tt|tk)\b/.test(haystack)) return 'tiktok';
  if (/\b(facebook|fb)\b/.test(haystack)) return 'facebook';
  if (/\b(whatsapp|whats\s*app|wsp|wa)\b/.test(haystack)) return 'whatsapp';

  const channel = normalizeOrderChannel(order.channel, normalizeOrderSource(order.source));
  if (channel === 'REDES' || /\bredes\b/.test(haystack)) return 'social';
  if (channel === 'TIENDA' || /\b(tienda|mostrador)\b/.test(haystack)) return 'store';
  return 'web';
}

function SocialChannelIcon({ kind }: { kind: SocialChannelIconKind }) {
  const commonProps = {
    width: 14,
    height: 14,
    viewBox: '0 0 24 24',
    fill: 'none',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    'data-social-icon': kind,
  };

  if (kind === 'instagram') {
    return (
      <svg {...commonProps} stroke="currentColor" className="w-3.5 h-3.5 shrink-0 text-pink-600">
        <rect x="3" y="3" width="18" height="18" rx="5" />
        <circle cx="12" cy="12" r="4" />
        <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (kind === 'tiktok') {
    return (
      <svg {...commonProps} stroke="currentColor" className="w-3.5 h-3.5 shrink-0 text-neutral-900">
        <path d="M14 4v11.5a3.5 3.5 0 1 1-3.5-3.5" />
        <path d="M14 4c1.2 2.2 3 3.5 5 3.8" />
      </svg>
    );
  }
  if (kind === 'facebook') {
    return (
      <svg {...commonProps} stroke="currentColor" className="w-3.5 h-3.5 shrink-0 text-blue-600">
        <circle cx="12" cy="12" r="9" />
        <path d="M13.5 8h-1.2A1.8 1.8 0 0 0 10.5 9.8V19" />
        <path d="M9 13h4" />
      </svg>
    );
  }
  if (kind === 'whatsapp') {
    return (
      <svg {...commonProps} stroke="currentColor" className="w-3.5 h-3.5 shrink-0 text-emerald-600">
        <path d="M20 11.5a8.5 8.5 0 0 1-12.4 7.5L4 20l1-3.4A8.5 8.5 0 1 1 20 11.5Z" />
        <path d="M9.5 9.5c.3 1.8 2 3.5 3.8 3.8l1.2-.9 1.5.7" />
      </svg>
    );
  }
  if (kind === 'social') {
    return (
      <svg {...commonProps} stroke="currentColor" className="w-3.5 h-3.5 shrink-0 text-purple-600">
        <circle cx="18" cy="5" r="2.5" />
        <circle cx="6" cy="12" r="2.5" />
        <circle cx="18" cy="19" r="2.5" />
        <path d="M8.3 13.1 15.7 17.9" />
        <path d="M15.7 6.1 8.3 10.9" />
      </svg>
    );
  }
  if (kind === 'store') {
    return (
      <svg {...commonProps} stroke="currentColor" className="w-3.5 h-3.5 shrink-0 text-amber-700">
        <path d="M4 9h16l-1.2-4.5H5.2L4 9Z" />
        <path d="M5 9v10h14V9" />
        <path d="M10 19v-5h4v5" />
      </svg>
    );
  }
  return (
    <svg {...commonProps} stroke="currentColor" className="w-3.5 h-3.5 shrink-0 text-sky-600">
      <circle cx="12" cy="12" r="9" />
      <path d="M3.6 9h16.8" />
      <path d="M3.6 15h16.8" />
      <path d="M12 3a14 14 0 0 1 0 18" />
      <path d="M12 3a14 14 0 0 0 0 18" />
    </svg>
  );
}

export interface SalesOrdersTableCardProps {
  items: OrderRecord[];
  paginatedOrders: OrderRecord[];
  /**
   * T42 — total de registros para la paginación. Con paginación server-side
   * la ventana traída mide ≤ pageSize, así que el total viene de `metrics`
   * (total global o total del filtro de estado). Sin prop explícito conserva
   * el comportamiento histórico `items.length` (compatibilidad).
   */
  totalItems?: number;
  isLoading: boolean;
  reconcilingId: string | null;
  currentPage: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  onViewOrder: (orderId: string) => void;
  onReconcile: (shopifyOrderId: string) => void;
}

function renderModalityBadge(order: OrderRecord, compact = false) {
  const isShipping = isShippingModality(order);
  const sizeClass = compact ? 'px-1.5 py-0.5 text-[10px] mt-0.5 inline-block' : 'px-2 py-0.5 text-[10px] inline-flex items-center whitespace-nowrap';
  if (!isShipping) {
    const isDirectStore =
      normalizeOrderChannel(order.channel, normalizeOrderSource(order.source)) === 'TIENDA' &&
      !isOperationalPickup(order.documentTypeId, order.deliveryMode);
    return (
      <span
        className={`${sizeClass} bg-[#072C2C] text-[#00D4AA] rounded font-bold`}
        title={`Documento interno BSale ${order.documentTypeId}`}
      >
        {isDirectStore ? 'Venta en Tienda' : 'Recojo en Tienda'}
      </span>
    );
  }
  // Misma etiqueta que en Shopify: fuera de Lima Metropolitana / Callao es
  // "Envío a Provincia" (variante 454, provincia/departamento, ruta compuesta
  // BSale o Lima Provincias). Regla compartida con /sales/view.
  const isProvincia = isProvinciaDestination(order);
  const label = compact
    ? isProvincia
      ? 'Envío Provincia'
      : 'Envío Lima'
    : isProvincia
      ? 'Envío a Provincia'
      : 'Envío a Lima';
  return (
    <span
      className={`${sizeClass} bg-neutral-900 text-white rounded font-bold`}
      title={`Documento interno BSale ${order.documentTypeId}`}
    >
      {label}
    </span>
  );
}

export function SalesOrdersTableCard({
  items,
  paginatedOrders,
  totalItems,
  isLoading,
  reconcilingId,
  currentPage,
  pageSize,
  onPageChange,
  onPageSizeChange,
  onViewOrder,
  onReconcile,
}: SalesOrdersTableCardProps) {
  return (
    <div className="bg-white rounded-lg border border-op-border p-3 sm:p-6 shadow-sm">
      <div className="flex items-center justify-between mb-4 pb-2 border-b border-op-border">
        <div>
          <h2 className="text-sm font-bold text-op-text uppercase tracking-wider flex items-center gap-2">
            <span>Historial de Ventas</span>
          </h2>
          <p className="text-xs text-op-muted">
            Ventas multi-canal registradas en Shopify y BSale para Lima Norte.
          </p>
        </div>
      </div>

      {/* Versión Mobile: Tarjetas apiladas (< 768px) */}
      <div className="md:hidden space-y-3">
        {isLoading ? (
          <div className="py-8 text-center text-xs text-neutral-500 bg-neutral-50 rounded-lg border border-neutral-200">
            Cargando órdenes desde PostgreSQL...
          </div>
        ) : items.length === 0 ? (
          <div className="py-8 text-center text-xs text-neutral-500 bg-neutral-50 rounded-lg border border-neutral-200">
            No se encontraron órdenes registradas con este filtro.
          </div>
        ) : (
          paginatedOrders.map((order) => {
            const origin = deriveOriginBadge(order);
            const fiscal = deriveTableFiscalStatus(order);
            const operational = deriveTableOperationalStatus(order);
            const purchaseDate = order.emissionDate || order.shopifyCreatedAt || order.paidAt;
            const salesChannelDisplay = resolveSalesChannelDisplay(order);
            const networkUserDisplay = resolveNetworkUserDisplay(order);
            const socialKind = resolveSocialChannelKind(order);
            const dispatchCode = order.shippingDispatchSerial?.trim() || null;
            const codeDisplay = resolveOrderCodeDisplay(order);
            return (
              <div key={order.id} className="bg-white rounded-xl border border-neutral-200 p-3.5 shadow-2xs space-y-3">
                <div className="flex items-start justify-between gap-2 border-b border-neutral-100 pb-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-bold font-mono text-sm text-neutral-900 truncate">
                        {codeDisplay.primary}
                      </span>
                      <span
                        className={`inline-flex items-center whitespace-nowrap px-2 py-0.5 rounded-full text-[10px] font-bold leading-none ${origin.badgeClassName}`}
                      >
                        {origin.label}
                      </span>
                    </div>
                    <span className="text-[11px] text-neutral-500 font-mono block truncate">
                      {codeDisplay.secondary
                        ? codeDisplay.secondary === 'Sin comprobante BSale'
                          ? codeDisplay.secondary
                          : `Pedido ${codeDisplay.secondary}`
                        : order.salesId || 'Sin código'}
                      {dispatchCode ? ` · Despacho ${dispatchCode}` : ''}
                    </span>
                  </div>
                  <div className="text-right flex-shrink-0">
                    <span className="font-bold font-mono text-sm text-neutral-900 block num-tabular">
                      S/ {Number(order.grossTotalPen).toFixed(2)}
                    </span>
                    <span className="text-[10px] text-neutral-400 font-mono block">
                      {purchaseDate
                        ? new Date(purchaseDate).toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit', year: '2-digit' })
                        : '—'}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <span className="text-[10px] uppercase font-bold text-neutral-400 block">Estado Fiscal</span>
                    <span
                      className={`mt-1 inline-flex items-center whitespace-nowrap px-2 py-0.5 rounded-full text-[10px] font-bold leading-none ${fiscal.badgeClassName}`}
                    >
                      {fiscal.label}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase font-bold text-neutral-400 block">Estado Operativo</span>
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      <span
                        className={`inline-flex items-center gap-1.5 whitespace-nowrap px-2 py-0.5 rounded-full text-[10px] font-bold leading-none ${operational.badgeClassName}`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${operational.dotClassName}`} aria-hidden="true" />
                        <span>{operational.label}</span>
                        {!operational.noFuseFlow && operational.step > 0 && operational.totalSteps > 0 && (
                          <span className="font-mono text-[9px] px-1 py-0.5 rounded bg-black/10 leading-none num-tabular">
                            {`${operational.step}/${operational.totalSteps}`}
                          </span>
                        )}
                      </span>
                      {operational.noFuseFlow && (
                        <span className="inline-flex items-center whitespace-nowrap px-2 py-0.5 rounded-full text-[10px] font-semibold leading-none bg-neutral-100 text-neutral-600 border border-neutral-300">
                          Sin flujo FUSE
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] text-neutral-500 block mt-0.5 truncate">
                      {operational.detail}
                    </span>
                  </div>
                </div>

                {/* T16 / S26 — Canal de venta / Usuario de red con ícono */}
                {(salesChannelDisplay || networkUserDisplay) && (
                  <div
                    className="grid grid-cols-2 gap-2 text-xs border-t border-neutral-100 pt-2"
                    data-testid={`sales-card-channel-${order.orderNumber}`}
                  >
                    {salesChannelDisplay && (
                      <div>
                        <span className="text-[10px] uppercase font-bold text-neutral-400 block">Canal de venta</span>
                        <span className="inline-flex items-center gap-1 text-neutral-700 font-medium truncate max-w-full">
                          <SocialChannelIcon kind={socialKind} />
                          <span className="truncate">{salesChannelDisplay}</span>
                        </span>
                      </div>
                    )}
                    {networkUserDisplay && (
                      <div>
                        <span className="text-[10px] uppercase font-bold text-neutral-400 block">Usuario de red</span>
                        <span className="text-neutral-700 truncate block">{networkUserDisplay}</span>
                      </div>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2 text-xs border-t border-neutral-100 pt-2">
                  <div>
                    <span className="text-[10px] uppercase font-bold text-neutral-400 block">Cliente</span>
                    <span className="font-semibold text-neutral-800 truncate block">{order.customerName}</span>
                    <span className="text-[11px] text-neutral-500 font-mono">{order.customerDniRuc || '—'}</span>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase font-bold text-neutral-400 block">Modalidad</span>
                    {renderModalityBadge(order, true)}
                  </div>
                </div>

                <div className="pt-1 flex items-center gap-2 border-t border-neutral-100">
                  <button
                    onClick={() => onViewOrder(order.id)}
                    className="flex-1 min-h-[44px] rounded-lg bg-[#072C2C] hover:bg-[#0a3a3a] text-white text-xs font-bold transition flex items-center justify-center gap-1.5 shadow-2xs cursor-pointer"
                  >
                    Ver Pedido
                  </button>
                  {order.state === 'RECONCILING' && order.shopifyOrderId && (
                    <Button
                      variant="secondary"
                      size="sm"
                      className="flex-1 min-h-[44px] text-xs"
                      onClick={() => onReconcile(order.shopifyOrderId!)}
                      isLoading={reconcilingId === order.shopifyOrderId}
                    >
                      <RefreshCw className="w-3.5 h-3.5 mr-1" />
                      Conciliar salesId
                    </Button>
                  )}
                  {order.state === 'REVIEW_REQUIRED' && (
                    <Link href="/sales/review" className="flex-1">
                      <button className="w-full min-h-[44px] rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold transition flex items-center justify-center gap-1 shadow-2xs">
                        Resolver
                      </button>
                    </Link>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Versión Desktop: Tabla (>= 768px) — 8 columnas de alta señal para Samir (S26) */}
      <div className="hidden md:block overflow-x-auto border border-neutral-200 rounded-lg">
        <table className="w-full text-xs text-left border-collapse">
          <thead className="bg-[#072C2C] text-white font-semibold uppercase tracking-wider text-[11px]">
            <tr>
              <th className="py-2.5 px-3 text-left whitespace-nowrap">Acción</th>
              <th className="py-2.5 px-3 whitespace-nowrap">Fecha</th>
              <th className="py-2.5 px-3 text-left whitespace-nowrap">Estados</th>
              <th className="py-2.5 px-3 whitespace-nowrap">Códigos BSale</th>
              <th className="py-2.5 px-3 whitespace-nowrap">Origen y Canal</th>
              <th className="py-2.5 px-3">Cliente</th>
              <th className="py-2.5 px-3 whitespace-nowrap">Modalidad</th>
              <th className="py-2.5 px-3 text-right whitespace-nowrap">Total (S/)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-200 bg-white">
            {isLoading ? (
              <tr>
                <td colSpan={8} className="py-8 text-center text-neutral-500">
                  Cargando órdenes desde PostgreSQL...
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-8 text-center text-neutral-500">
                  No se encontraron órdenes registradas con este filtro.
                </td>
              </tr>
            ) : (
              paginatedOrders.map((order) => {
                const origin = deriveOriginBadge(order);
                const fiscal = deriveTableFiscalStatus(order);
                const operational = deriveTableOperationalStatus(order);
                const purchaseDate = order.emissionDate || order.shopifyCreatedAt || order.paidAt;
                const salesChannelDisplay = resolveSalesChannelDisplay(order);
                const networkUserDisplay = resolveNetworkUserDisplay(order);
                const socialKind = resolveSocialChannelKind(order);
                const dispatchCode = order.shippingDispatchSerial?.trim() || null;
                const codeDisplay = resolveOrderCodeDisplay(order);
                const dateObj = purchaseDate ? new Date(purchaseDate) : null;
                return (
                  <tr key={order.id} className="hover:bg-[#EDEADE]/40 transition">
                    <td className="py-2.5 px-3 whitespace-nowrap align-top">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          data-testid={`sales-row-view-${order.orderNumber}`}
                          onClick={() => onViewOrder(order.id)}
                          className="px-2.5 py-1 rounded bg-[#072C2C] hover:bg-[#0a3a3a] text-white text-xs font-semibold transition cursor-pointer"
                          title="Ver detalle: datos del cliente, pedido y flujo de recojo o envío"
                        >
                          Ver
                        </button>
                        {order.state === 'RECONCILING' && order.shopifyOrderId ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            className="h-6 text-[10px]"
                            onClick={() => onReconcile(order.shopifyOrderId!)}
                            isLoading={reconcilingId === order.shopifyOrderId}
                          >
                            <RefreshCw className="w-3 h-3 mr-1" />
                            Conciliar salesId
                          </Button>
                        ) : order.state === 'REVIEW_REQUIRED' ? (
                          <Link href="/sales/review">
                            <button
                              className="px-2 py-1 rounded-md bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-bold transition flex items-center justify-center gap-1 shadow-2xs cursor-pointer"
                              data-testid={`sales-row-resolve-${order.orderNumber}`}
                            >
                              Resolver
                            </button>
                          </Link>
                        ) : null}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-neutral-700 font-mono text-[11px] whitespace-nowrap align-top">
                      {dateObj ? (
                        <div className="flex flex-col leading-tight">
                          <span className="font-semibold text-neutral-800">
                            {dateObj.toLocaleDateString('es-PE', {
                              day: '2-digit',
                              month: '2-digit',
                              year: '2-digit',
                            })}
                          </span>
                          <span className="text-[10px] text-neutral-500">
                            {dateObj.toLocaleTimeString('es-PE', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap align-top">
                      <div className="flex flex-col items-start gap-1">
                        <div data-testid={`sales-row-fiscal-${order.orderNumber}`}>
                          <span
                            className={`inline-flex items-center justify-center whitespace-nowrap px-2 py-0.5 rounded-full text-[10px] font-bold leading-none ${fiscal.badgeClassName}`}
                            title={fiscal.detail}
                          >
                            {fiscal.label}
                          </span>
                        </div>
                        <div
                          className="flex flex-wrap items-center gap-1"
                          data-testid={`sales-row-operational-${order.orderNumber}`}
                        >
                          <span
                            className={`inline-flex items-center gap-1.5 whitespace-nowrap px-2 py-0.5 rounded-full text-[10px] font-bold leading-none ${operational.badgeClassName}`}
                            title={operational.detail}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${operational.dotClassName}`} aria-hidden="true" />
                            <span>{operational.label}</span>
                            {!operational.noFuseFlow && operational.step > 0 && operational.totalSteps > 0 && (
                              <span
                                className="font-mono text-[9px] px-1 py-0.5 rounded bg-black/10 leading-none num-tabular"
                                data-testid={`sales-row-phase-${order.orderNumber}`}
                              >
                                {`${operational.step}/${operational.totalSteps}`}
                              </span>
                            )}
                          </span>
                          {operational.noFuseFlow && (
                            <span className="inline-flex items-center whitespace-nowrap px-2 py-0.5 rounded-full text-[10px] font-semibold leading-none bg-neutral-100 text-neutral-600 border border-neutral-300">
                              Sin flujo FUSE
                            </span>
                          )}
                        </div>
                      </div>
                    </td>
                    <td
                      className="py-2.5 px-3 font-mono whitespace-nowrap align-top"
                      data-testid={`sales-row-codes-${order.orderNumber}`}
                    >
                      <div className="flex flex-col items-start gap-0.5">
                        <strong className="text-neutral-900 text-xs">
                          {codeDisplay.primary}
                        </strong>
                        {codeDisplay.secondary && (
                          <span className="text-[11px] text-neutral-500">
                            {codeDisplay.secondary}
                          </span>
                        )}
                        {dispatchCode && (
                          <span className="text-[10px] text-emerald-800 bg-emerald-50 border border-emerald-200 rounded px-1.5 py-0.5 leading-none">
                            Despacho: {dispatchCode}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap align-top">
                      <div className="flex flex-col items-start gap-1">
                        <div data-testid={`sales-row-origin-${order.orderNumber}`}>
                          <span
                            className={`inline-flex items-center justify-center whitespace-nowrap px-2.5 py-0.5 rounded-full text-[10px] font-bold leading-none ${origin.badgeClassName}`}
                          >
                            {origin.label}
                          </span>
                        </div>
                        {(salesChannelDisplay || networkUserDisplay) && (
                          <div
                            className="inline-flex items-center gap-1 text-[11px] text-neutral-700 max-w-[180px]"
                            data-testid={`sales-row-channel-${order.orderNumber}`}
                          >
                            <SocialChannelIcon kind={socialKind} />
                            {salesChannelDisplay && (
                              <span className="font-semibold text-neutral-800">{salesChannelDisplay}</span>
                            )}
                            {networkUserDisplay && (
                              <span
                                className="text-neutral-500 truncate"
                                title={`Usuario de red: ${networkUserDisplay}`}
                              >
                                {salesChannelDisplay ? `· ${networkUserDisplay}` : networkUserDisplay}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 align-top">
                      <div className="flex flex-col leading-tight max-w-[200px]">
                        <span className="font-semibold text-neutral-900 truncate" title={order.customerName}>
                          {order.customerName}
                        </span>
                        <span className="font-mono text-[11px] text-neutral-500">
                          {order.customerDniRuc || '—'}
                        </span>
                      </div>
                    </td>
                    <td className="py-2.5 px-3 font-mono whitespace-nowrap align-top">
                      {renderModalityBadge(order, false)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-neutral-900 num-tabular whitespace-nowrap align-top">
                      S/ {Number(order.grossTotalPen).toFixed(2)}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <Pagination
        currentPage={currentPage}
        totalItems={totalItems ?? items.length}
        pageSize={pageSize}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
      />
    </div>
  );
}
