'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  CUSTOMER_DOCUMENT_TYPES,
  CustomerDocumentType,
  inferCustomerDocumentType,
  normalizeCustomerDocumentType,
  validateCustomerDocument,
} from '@fuse/shared-types';
import { Topbar } from '@/components/layout/topbar';
import {
  AlertTriangle,
  ArrowLeftRight,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Download,
  Edit,
  ExternalLink,
  FileText,
  Globe,
  MessageSquare,
  Package,
  Pencil,
  Printer,
  RefreshCw,
  Search,
  Share2,
  Shield,
  Store,
  Tag,
  Truck,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmationDialog } from '@/components/ui/ConfirmationDialog';
import {
  buildOlvaTrackingUrl,
  canRevertShippingFlow,
  canSwitchPickupToShipping,
  canSwitchShippingToPickup,
  canVoidDispatchAndRevert,
  composeClientMessage,
  deriveOrderPaymentStatus,
  detectChannelBrand,
  extractShalomAgencySearchHint,
  findBestOlvaOfficeMatch,
  findMatchingShalomAgencies,
  formatCountdownMmSs,
  formatOlvaGuideNumber,
  formatOrderHeaderSummary,
  isBsaleNoFlowOrder,
  isProvinciaDestination,
  isValidOlvaPin,
  isValidShalomSecurityCode,
  resolveBsaleRedesDisplay,
  resolveCronRemainingSeconds,
  resolveOrderByUuid,
  resolvePreselectedCarrier,
  resolvePreselectedZona,
  resolveShipmentForOrder,
  validateCustomerEditForm,
  validateShalomClave,
  type ChannelBrand,
  type CronStatusPayload,
  type CustomerEditField,
  type CustomerEditFormValues,
} from './sales-view-helpers';
import { Modal } from '@/components/ui/Modal';
import { SearchableCombobox } from '@/components/ui/SearchableCombobox';
import { BoxFitNotice } from '../../shipping/components/BoxFitNotice';
import type { ShalomRouteBoxFit } from '@/lib/shipping/types';
import shalomAgenciesRaw from '@/lib/shipping/data/shalom-agencies.json';
import olvaAgenciesRaw from '@/lib/shipping/data/olva-agencies.json';
import {
  SHALOM_IMPORT_GUIDANCE,
  refreshShalomSessionStatus,
  startShalomImport,
} from './shalom-session-import';
import {
  EVIDENCE_MAX_FILES,
  type UploadedEvidenceItem,
  canConfirmStoreDelivery,
  evidenceDownloadUrl,
  formatEvidenceSize,
  listOrderEvidence,
  uploadOrderEvidence,
  validateEvidenceFiles,
} from './delivery-evidence';
import {
  deriveExpiredGuideNotice,
  deriveFlowPhase,
  fetchCourierDocumentStatus,
  getFlowSteps,
} from '@/lib/shipping/sales-flow-steps';
import type {
  CanonicalFlowStep,
  CourierDocumentStatus,
} from '@/lib/shipping/sales-flow-steps';
import {
  isBsaleVoidedOrder,
  isDirectStoreSale,
  isOperationalPickup,
  isPickupDocumentType,
} from '@/lib/shipping/sales-operational-status';
import dynamic from 'next/dynamic';

interface ShalomDestOption {
  id: number;
  name: string;
  department: string;
  province: string;
  district: string;
  address: string;
  lat: number | null;
  lng: number | null;
  label: string;
  searchKey: string;
}

const normSearchText = (v: unknown): string =>
  String(v ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

const SHALOM_DEST_AGENCIES: ShalomDestOption[] = (shalomAgenciesRaw as any[])
  .filter((a) => a && a.isDestination === true && Number(a.id) > 0)
  .map((a) => {
    const label = `${a.name} · ${a.district} · ${a.department} (#${a.id})`;
    return {
      id: Number(a.id),
      name: String(a.name || ''),
      department: String(a.department || ''),
      province: String(a.province || ''),
      district: String(a.district || ''),
      address: String(a.address || ''),
      lat: typeof a.lat === 'number' && !Number.isNaN(a.lat) ? a.lat : null,
      lng: typeof a.lng === 'number' && !Number.isNaN(a.lng) ? a.lng : null,
      label,
      searchKey: normSearchText(`${a.name} ${a.district} ${a.province} ${a.department} ${a.address} ${a.id}`),
    };
  })
  .sort((a, b) => a.label.localeCompare(b.label, 'es'));

/**
 * Panel operativo — Detalle de venta (slice 1).
 * Artboard aprobado: design/venta-detalle-ux/01-panel-operativo.html
 * Tokens: design/system.md (Inter/JetBrains Mono, #072C2C, #16A34A, #D97706, #E5E7EB, #F7F8F8).
 * Samir: "DENTRO DE VER SE PUEDE VER, DATOS DEL CLIENTE, DETALLE DEL PEDIDO,
 * SI ES RECOJO EN TIENDA TIENE UN FLUJO, SI ES ENVIO TIENE OTRO FLUJO."
 *
 * Solo datos reales de GET /api/sales/orders y GET /api/shipping/shipments.
 * Estados sin endpoint real quedan visiblemente deshabilitados con su motivo.
 */
const RealLeafletMap = dynamic<any>(
  () =>
    import('../../shipping/components/RealLeafletMap').then(
      (m) => m.RealLeafletMap,
    ),
  {
    ssr: false,
    loading: () => (
      <div className="flex-1 min-h-[340px] rounded-lg bg-neutral-100 motion-safe:animate-pulse" />
    ),
  },
);

const ORIGIN_COORDS: [number, number] = [-11.996476, -77.064876];
const ORIGIN_NAME = 'Tienda FUSE · Los Olivos (Oficina 3)';

const SHALOM_ORIGIN_OPTIONS = [
  {
    id: '532',
    label: 'MegaPlaza Independencia (#532)',
    coords: [-11.993287, -77.063269] as [number, number],
  },
  {
    id: '588',
    label: 'Calle A con Av. Industrial (#588)',
    coords: [-11.992651, -77.060307] as [number, number],
  },
] as const;

interface OrderLineItem {
  id?: string;
  shopifyVariantId: string;
  quantity: number;
  shopifyUnitPricePen?: string;
  unitPricePen?: string;
  isShippingService?: boolean;
  /** Imagen real del producto capturada desde Shopify (null cuando no existe). */
  imageUrl?: string | null;
  productName?: string | null;
  size?: string | null;
  bsaleSku?: string | null;
  bsaleStock?: number | null;
}

interface OrderRecord {
  id: string;
  shopifyOrderId: string;
  orderNumber: string;
  salesId: string;
  source?: string;
  channel?: string;
  state: string;
  documentTypeId: number;
  shippingServiceVariantId: number | null;
  bsaleDocumentId: number | null;
  /** Correlativo real de BSale (p. ej. "RT09-1092"); null si aún no se emitió. */
  bsaleSerialNumber?: string | null;
  customerDniRuc: string;
  customerDocumentType?: string | null;
  customerDocumentNumber?: string | null;
  customerInstagram?: string | null;
  customerName: string;
  grossTotalPen: string;
  /** Corrected address persisted by quote confirmation (S4). */
  customerAddress?: string | null;
  errorCode?: string | null;
  reviewContext?: {
    shortages?: Array<{
      shopifyVariantId: string;
      bsaleVariantId: number;
      requested: number;
      available: number;
      sku?: string | null;
      productName?: string | null;
    }>;
    reason?: string;
    [key: string]: unknown;
  } | null;
  paidAt: string;
  createdAt?: string | null;
  updatedAt?: string | null;
  shopifyCreatedAt?: string | null;
  lines: OrderLineItem[];
  /** T15 — columnas de flujo (SQL plano) fusionadas por GET /api/sales/orders.
   * El indicador de fase se deriva de AQUÍ, nunca del estado fiscal. */
  shippingFlowState?: string | null;
  shippingCarrier?: string | null;
  customerCarrierHint?: string | null;
  /** Guía REAL persistida (emit-guide/register-guide); null = sin guía. */
  shippingGuideNumber?: string | null;
  /** Correlativo real del DESPACHO BSale (doc 47), p.ej. `DC01-5158`. */
  shippingDispatchSerial?: string | null;
  /** PIN REAL devuelto por la courier (shipping_security_code); null = sin PIN. */
  shippingSecurityCode?: string | null;
  /** T17/S25 — Clave manual de 4 dígitos Shalom (shipping_shalom_clave). */
  shippingShalomClave?: string | null;
  /** Alias heredado de clave Shalom. */
  shalomClave?: string | null;
  /** T16 — canal de venta (WEB/REDES/TIENDA). */
  salesChannel?: string | null;
  /** T16 — vendedor BSale (para identificar usuario de red). */
  sellerName?: string | null;
  /** T18 — teléfono del cliente. */
  customerPhone?: string | null;
  /** T18 — distrito del cliente. */
  customerDistrict?: string | null;
  /** T18 — provincia del cliente. */
  customerProvince?: string | null;
  quoteBulto?: string | null;
  quoteZona?: string | null;
  quoteTariffPen?: string | null;
  responsibleName?: string | null;
  responsibleAt?: string | null;
  /** Petición P2/P3/P4 — elección de entrega del cliente (GET /api/sales/orders). */
  deliveryMode?: string | null;
  deliveryCourier?: string | null;
  deliveryBranchId?: string | null;
  deliveryBranchName?: string | null;
  deliveryBranchAddress?: string | null;
  deliveryBranchDepartment?: string | null;
  deliveryChoiceSource?: string | null;
  deliveryChoiceConflict?: boolean;
  deliveryBranchFound?: boolean | null;
  deliveryAddress2Raw?: string | null;
  /** F5 hallazgo #3 — pago del flete resuelto por el BACKEND en
   * `shipping/domain/free-shipping` (umbral de envío gratis incluido) y
   * expuesto por GET /api/sales/orders y GET /api/sales/orders/:id. */
  shippingPaymentMode?: 'PREPAID' | 'DESTINATION';
  isFreeShipping?: boolean;
  paidShippingAmountPen?: number;
}

interface TimelineEvent {
  step: string;
  title: string;
  detail: string;
  time: string;
  state: 'completed' | 'current' | 'pending';
}

/** Evento de seguimiento REAL devuelto por la courier (T19). */
interface TrackingEvent {
  at: string | null;
  description: string;
  location: string | null;
}

/** Respuesta de GET /api/shipping/shipments/:orderNumber/tracking (T19). */
interface TrackingData {
  available: boolean;
  orderNumber: string;
  carrier?: string;
  guideNumber?: string;
  status?: string | null;
  statusLabel?: string | null;
  estimatedDelivery?: string | null;
  events?: TrackingEvent[];
  reason?: string | null;
  source?: string | null;
  syncedAt?: string | null;
  trackingUrl?: string | null;
}

interface ShipmentLite {
  id: string;
  carrier?: 'shalom' | 'olva' | 'recojo';
  orderNumber: string;
  /** T28 — guía REAL de la courier; null = «pendiente de emisión». */
  guideNumber: string | null;
  /** T28 — PIN real de la courier; null = «se genera con la guía». */
  securityCode: string | null;
  /** T15 — Clave 4 dígitos Shalom (distinta del PIN); null si no se registró. */
  shalomClave?: string | null;
  customerName: string;
  customerDoc: string;
  /** T28 — teléfono REAL (Shopify); null = «Sin teléfono». */
  customerPhone: string | null;
  origin: string;
  destCoords: [number, number];
  destination: string;
  destinationAgencyId?: number;
  destinationAddress?: string | null;
  destinationDistrict?: string | null;
  destinationProvince?: string | null;
  shalomAgencyHint?: string | null;
  customerCarrierHint?: string | null;
  preferredCarrier?: 'shalom' | 'olva' | null;
  /** Petición P2/P3/P4 — elección de entrega del cliente (precarga editable). */
  deliveryMode?: string | null;
  deliveryCourier?: 'shalom' | 'olva' | null;
  deliveryBranchId?: string | null;
  deliveryBranchName?: string | null;
  deliveryBranchAddress?: string | null;
  deliveryBranchDepartment?: string | null;
  deliveryChoiceConflict?: boolean;
  deliveryBranchFound?: boolean | null;
  status: string;
  statusLabel: string;
  /** T28 — ETA real; null = «pendiente de la courier». */
  eta: string | null;
  currentStep: number;
  timeline: TimelineEvent[];
  weightKg: number;
  packageType: string;
  /** T26 — tier cotizada («Caja M») del envío (null si no se cotizó tier). */
  packageTier?: string | null;
  /** T26 — categoría máxima de la ruta + veredicto del bulto (solo Shalom). */
  boxFit?: ShalomRouteBoxFit | null;
  amountPen: number;
}

type FlowStep = CanonicalFlowStep;

type CarrierChoice = 'shalom' | 'olva';
type BultoId = 'sobre' | 'caja_xs' | 'caja_s' | 'caja_m';
type ZonaId = 'lima' | 'provincia';

/** Tipos de bulto de la calculadora de cotización (etiquetas de las tarifas oficiales). */
const BULTOS: { id: BultoId; label: string; note: string }[] = [
  { id: 'sobre', label: 'Sobre / Prenda ligera', note: '~1 kg' },
  { id: 'caja_xs', label: 'Caja XS', note: '1 prenda · hasta 2 kg' },
  { id: 'caja_s', label: 'Caja S', note: 'pack · hasta 5 kg' },
  { id: 'caja_m', label: 'Caja M', note: 'hasta 10 kg' },
];

// Olva publica hasta Grande (~5 kg); Caja M no tiene tarifa oficial en la tabla.
const OLVA_BULTOS: BultoId[] = ['sobre', 'caja_xs', 'caja_s'];

type OlvaPackageId = 'sobre' | 'xxs' | 'xs' | 's' | 'm' | 'l' | 'xl' | 'custom';

/** Paquetes oficiales de https://registrodeenvios.olvacourier.com/shipment-record/ */
const OLVA_PACKAGES: Array<{
  id: OlvaPackageId;
  label: string;
  note: string;
  shipmentType: '1' | '2';
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  bultoFallback: BultoId;
}> = [
  { id: 'sobre', label: 'Sobre', note: 'Hasta 0.2 kg', shipmentType: '1', weightKg: 0.2, lengthCm: 0, widthCm: 0, heightCm: 0, bultoFallback: 'sobre' },
  { id: 'xxs', label: 'XXS', note: 'Hasta 20×15×10 cm · 0.5 kg', shipmentType: '2', weightKg: 0.5, lengthCm: 20, widthCm: 15, heightCm: 10, bultoFallback: 'caja_xs' },
  { id: 'xs', label: 'XS', note: 'Hasta 25×16×15 cm · 1 kg', shipmentType: '2', weightKg: 1, lengthCm: 25, widthCm: 16, heightCm: 15, bultoFallback: 'caja_xs' },
  { id: 's', label: 'S', note: 'Hasta 30×25×16 cm · 2 kg', shipmentType: '2', weightKg: 2, lengthCm: 30, widthCm: 25, heightCm: 16, bultoFallback: 'caja_s' },
  { id: 'm', label: 'M', note: 'Hasta 35×27×19 cm · 3 kg', shipmentType: '2', weightKg: 3, lengthCm: 35, widthCm: 27, heightCm: 19, bultoFallback: 'caja_s' },
  { id: 'l', label: 'L', note: 'Hasta 40×30×25 cm · 5 kg', shipmentType: '2', weightKg: 5, lengthCm: 40, widthCm: 30, heightCm: 25, bultoFallback: 'caja_s' },
  { id: 'xl', label: 'XL', note: 'Hasta 45×32×29 cm · 7 kg', shipmentType: '2', weightKg: 7, lengthCm: 45, widthCm: 32, heightCm: 29, bultoFallback: 'caja_s' },
  { id: 'custom', label: 'Medidas personalizadas', note: 'Largo · Ancho · Alto · Peso', shipmentType: '2', weightKg: 1, lengthCm: 25, widthCm: 16, heightCm: 15, bultoFallback: 'caja_s' },
];

// F5 hallazgo #2 — las tarifas Shalom/Olva ya NO viven en el front: las
// posee el backend (apps/api …/shipping/domain/courier-tariffs) y este
// page solo MUESTRA lo que devuelve POST /api/shipping/quote; el navegador
// envía únicamente courier/bulto/zona, jamás un monto calculado.

interface QuoteResult {
  amount: string;
}

/**
 * Preselección de courier derivada de:
 * 1) La preferencia resuelta en el servidor (hint persistido/método de Shopify).
 * 2) Los 3 métodos de envío de Shopify: Envío Provincia (454) → Shalom Pro, Envío Lima/Callao (453) → Olva Courier.
 * La elección del cliente (P2 atributos > P3 Address2 estricto) ya viene
 * resuelta del servidor en `preferredCarrier`/`deliveryMode`; el texto libre
 * de Address2 nunca indica courier.
 * Documento 49 → recojo en tienda. Es solo preselección: el usuario siempre puede cambiar el courier.
 */
function preselectedCarrier(order: OrderRecord, shipment?: ShipmentLite | null): CarrierChoice {
  return resolvePreselectedCarrier(
    {
      shippingCarrier: order.shippingCarrier,
      customerCarrierHint: order.customerCarrierHint ?? shipment?.customerCarrierHint ?? null,
      shippingServiceVariantId: order.shippingServiceVariantId,
    },
    shipment?.preferredCarrier,
  );
}

function preselectedZona(order: OrderRecord, destinationProvince?: string | null): ZonaId {
  return resolvePreselectedZona(order, destinationProvince);
}

export interface OlvaUbigeoOption {
  ubigeoId: string;
  ubigeoCode: string;
  department: string;
  province: string;
  district: string;
  label: string;
}

export interface OlvaOfficeOption {
  officeId: string;
  officeCode: string;
  name: string;
  address: string;
  ubigeoId: string;
  ubigeoCode: string;
  department: string;
  province: string;
  district: string;
  officeType: string;
  label: string;
  searchKey: string;
}

const normalizeUbigeoToken = (value: unknown): string =>
  String(value ?? '')
    .trim()
    .toUpperCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');

function isLimaOrCallaoMetroUbigeo(
  u: Pick<OlvaUbigeoOption, 'department' | 'province'>,
): boolean {
  const dept = normalizeUbigeoToken(u.department);
  const prov = normalizeUbigeoToken(u.province);
  if (dept === 'LIMA') return prov === 'LIMA' || prov === 'CALLAO';
  if (dept === 'CALLAO') return prov === 'CALLAO';
  return false;
}

function shouldRestrictOlvaToLimaCallao(params: {
  envioCarrier: CarrierChoice;
  effectiveBulto: BultoId;
  shippingServiceVariantId: number | null | undefined;
  fichaZona: ZonaId;
}): boolean {
  const validBulto =
    params.effectiveBulto === 'sobre' ||
    params.effectiveBulto === 'caja_xs' ||
    params.effectiveBulto === 'caja_s' ||
    params.effectiveBulto === 'caja_m';
  if (params.envioCarrier !== 'olva' || !validBulto) return false;
  if (params.shippingServiceVariantId === 454) return false;
  if (params.shippingServiceVariantId === 453) return params.fichaZona !== 'provincia';
  return params.fichaZona === 'lima';
}

function filterOlvaUbigeoOptions(params: {
  items: OlvaUbigeoOption[];
  query: string;
  selectedUbigeoId: string;
  limaCallaoOnly: boolean;
}): OlvaUbigeoOption[] {
  const pool = params.limaCallaoOnly
    ? params.items.filter(isLimaOrCallaoMetroUbigeo)
    : params.items;

  const q = params.query
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');

  if (q) {
    return pool
      .filter((u) =>
        u.label
          .toLowerCase()
          .normalize('NFKD')
          .replace(/[\u0300-\u036f]/g, '')
          .includes(q),
      )
      .slice(0, 80);
  }

  const selectedInPool = pool.filter((u) => u.ubigeoId === params.selectedUbigeoId);
  const defaults = pool
    .filter(
      (u) =>
        u.ubigeoId !== params.selectedUbigeoId &&
        (params.limaCallaoOnly ||
          isLimaOrCallaoMetroUbigeo(u) ||
          u.department === 'LIMA' ||
          u.department === 'CALLAO'),
    )
    .slice(0, 60);

  return [...selectedInPool, ...defaults];
}

interface SwapCatalogItem {
  shopifyVariantId: string;
  bsaleVariantId: number;
  productName: string;
  size: string;
  bsaleSku?: string | null;
  imageUrl?: string | null;
  bsaleOfficeAvailable: number;
}

const swapProductInitials = (name: string | null | undefined): string => {
  const words = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return 'PR';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] || ''}${words[1][0] || ''}`.toUpperCase();
};

function SwapCatalogPicker({
  catalog,
  line,
  selectedVariantId,
  onSelect,
}: {
  catalog: SwapCatalogItem[];
  line: OrderLineItem;
  selectedVariantId: string;
  onSelect: (newShopifyVariantId: string) => void;
}) {
  const [query, setQuery] = useState('');

  useEffect(() => {
    setQuery('');
  }, [line.id, line.shopifyVariantId]);

  const currentMap = useMemo(
    () => catalog.find((v) => v.shopifyVariantId === line.shopifyVariantId) ?? null,
    [catalog, line.shopifyVariantId],
  );

  const filtered = useMemo(() => {
    const tokens = normSearchText(query).split(' ').filter(Boolean);
    const items = catalog.filter((v) => {
      if (v.shopifyVariantId === line.shopifyVariantId) return false;
      if (tokens.length === 0) return true;
      const haystack = normSearchText(`${v.productName} ${v.size} ${v.bsaleSku || ''}`);
      return tokens.every((t) => haystack.includes(t));
    });
    return items.sort((a, b) => {
      const targetName = currentMap?.productName || line.productName || '';
      const aSame = targetName && a.productName === targetName ? 0 : 1;
      const bSame = targetName && b.productName === targetName ? 0 : 1;
      if (aSame !== bSame) return aSame - bSame;
      const aOk = a.bsaleOfficeAvailable >= line.quantity ? 0 : 1;
      const bOk = b.bsaleOfficeAvailable >= line.quantity ? 0 : 1;
      if (aOk !== bOk) return aOk - bOk;
      return a.productName.localeCompare(b.productName, 'es');
    });
  }, [catalog, currentMap?.productName, line.productName, line.quantity, line.shopifyVariantId, query]);

  return (
    <div className="space-y-2.5 p-3 rounded-lg border border-neutral-200 bg-white">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <span className="text-[11px] font-bold text-neutral-800">
          Seleccionar reemplazo para{' '}
          <span className="text-[#072C2C]">
            {currentMap
              ? `${currentMap.productName} · Talla ${currentMap.size}`
              : line.productName || `Variante ${line.shopifyVariantId}`}
          </span>
        </span>
        <span className="text-[10px] text-neutral-500">
          {filtered.length} {filtered.length === 1 ? 'opción' : 'opciones'}
        </span>
      </div>

      <div className="relative">
        <Search
          className="w-3.5 h-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
          aria-hidden="true"
        />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar por nombre, talla, SKU..."
          data-testid="swap-modal-search"
          className="w-full h-8 pl-8 pr-7 rounded-md border border-neutral-300 bg-white text-xs outline-none focus:border-black"
        />
        {query ? (
          <button
            type="button"
            onClick={() => setQuery('')}
            aria-label="Limpiar búsqueda"
            className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700 font-bold text-sm cursor-pointer"
          >
            ×
          </button>
        ) : null}
      </div>

      {filtered.length === 0 ? (
        <p className="py-5 text-center text-[11px] text-neutral-500">
          No hay variantes que coincidan con «{query}».
        </p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-64 overflow-y-auto pr-0.5">
          {filtered.map((v) => {
            const isSelected = selectedVariantId === v.shopifyVariantId;
            const hasStock = v.bsaleOfficeAvailable >= line.quantity;
            return (
              <button
                key={v.shopifyVariantId}
                type="button"
                aria-pressed={isSelected}
                data-testid={`swap-card-${v.shopifyVariantId}`}
                onClick={() => onSelect(v.shopifyVariantId)}
                className={`text-left rounded-lg p-2.5 transition flex items-start gap-2.5 cursor-pointer relative ${
                  isSelected
                    ? 'border-2 border-[#072C2C] bg-emerald-50/50 ring-1 ring-[#072C2C]'
                    : 'border border-neutral-200 bg-white hover:border-neutral-400 hover:bg-neutral-50'
                }`}
              >
                {v.imageUrl ? (
                  <img
                    src={v.imageUrl}
                    alt={v.productName}
                    className="w-12 h-12 rounded-md object-cover border border-neutral-200 bg-neutral-100 shrink-0"
                  />
                ) : (
                  <div
                    aria-hidden="true"
                    className="w-12 h-12 rounded-md bg-neutral-100 border border-neutral-200 flex items-center justify-center text-[10px] font-bold text-neutral-600 shrink-0"
                  >
                    {swapProductInitials(v.productName)}
                  </div>
                )}
                <div className="min-w-0 flex-1 space-y-1 pr-4">
                  <div className="font-semibold text-[11px] text-neutral-900 leading-tight line-clamp-2">
                    {v.productName}
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-neutral-100 border border-neutral-300 text-[9px] font-bold text-neutral-800">
                      {v.size || 'Única'}
                    </span>
                    <span
                      className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[9px] font-bold ${
                        hasStock
                          ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                          : 'bg-red-100 text-red-800 border-red-200'
                      }`}
                    >
                      {hasStock
                        ? `Stock BSale: ${v.bsaleOfficeAvailable}`
                        : `Sin stock (${v.bsaleOfficeAvailable})`}
                    </span>
                  </div>
                  <div className="font-mono text-[9px] text-neutral-500 truncate">
                    SKU {v.bsaleSku || '—'}
                  </div>
                </div>
                <span
                  aria-hidden="true"
                  className={`absolute top-2 right-2 w-4 h-4 rounded-full flex items-center justify-center border ${
                    isSelected
                      ? 'bg-[#072C2C] border-[#072C2C] text-white'
                      : 'border-neutral-300 bg-white'
                  }`}
                >
                  {isSelected ? <CheckCircle2 className="w-3 h-3" /> : null}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function fmtFechaHora(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('es-PE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Fecha/hora de la courier: ISO o texto tal cual venga (nunca «Invalid Date»). */
function fmtMoment(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('es-PE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Códigos de auditoría → texto de negocio (S6): el historial es para el
 * equipo de ventas, no para leer códigos internos.
 */
const HISTORY_CODE_LABELS: Record<string, string> = {
  GUIDE_EMITTED: 'Guía emitida con la courier',
  GUIDE_REGISTERED_MANUALLY: 'Guía registrada manualmente',
  OLVA_GUIDE_ATTACHED_FROM_EXTENSION: 'Guía Olva adjuntada (FUSE x Olva)',
  QUOTE_CONFIRMED: 'Cotización confirmada',
  ORDER_PREPARED: 'Pedido alistado en almacén',
  ORDER_DISPATCHED: 'Pedido despachado con la courier',
  ORDER_DELIVERED_STORE: 'Pedido entregado en tienda',
  SHIPPING_FLOW_RESET: 'Flujo de envío reiniciado al paso 1',
  SHIPPING_FLOW_REVERTED: 'Flujo retrocedido a fase inicial',
  DELIVERY_MODE_CHANGED_TO_PICKUP: 'Cambiado de Envío a Recojo en tienda',
  DELIVERY_MODE_CHANGED_TO_SHIPPING: 'Cambiado de Recojo en tienda a Envío',
  BSALE_DISPATCH_VOIDED_AND_REVERTED: 'Despacho BSale DC01 anulado y retrocedido',
  ORDER_FRAUD_HELD: 'Pedido retenido por contracargo',
  ORDER_FRAUD_RELEASED: 'Retención por contracargo liberada',
  CARRIER_SWITCHED: 'Courier del envío actualizada',
  ORDER_STOCK_OVERRIDE_APPROVED: 'Stock físico confirmado en tienda',
  ORDER_VARIANT_REPLACED: 'Prenda o talla cambiada',
  ORDER_CANCELLED_REVIEW: 'Pedido cancelado sin emitir en BSale',
  ORDER_REISSUED_AFTER_VOID: 'Pedido habilitado para re-emisión en BSale',
  CUSTOMER_DATA_UPDATED_FOR_EMISSION: 'Datos del cliente actualizados para emitir en BSale',
  SALE_DOCUMENT_EMITTED: 'Comprobante emitido en BSale',
  SALE_EMISSION_FAILED: 'El comprobante no se pudo emitir en BSale',
  REFLECTION_PENDING: 'Pendiente de reflejar en BSale',
  OBSERVATION_ADDED: 'Observación registrada',
  OBSERVATION_DELETED: 'Observación eliminada',
  OBSERVATION_MIRRORED_CLIENT: 'Observación copiada a BSale',
  OBSERVATION_MIRROR_FAILED: 'La observación no se pudo copiar a BSale',
  OBSERVATION_IMPORTED_FROM_BSALE: 'Observación importada desde BSale',
  SHALOM_SESSION_IMPORTED: 'Sesión de Shalom conectada',
};

const HISTORY_ACTOR_LABELS: Record<string, string> = {
  SUPER_ADMIN: 'Soporte TI',
  Sa: 'Soporte TI',
  OWNER: 'Dirección',
  Ow: 'Dirección',
  OPERATOR: 'Almacén',
  Op: 'Almacén',
  CATALOG: 'Catálogo',
  Cat: 'Catálogo',
};

function historyText(what: string): string {
  const mapped = HISTORY_CODE_LABELS[what] || what;
  return mapped
    .replace(/\bcaja_xs\b/gi, 'Caja XS')
    .replace(/\bcaja_s\b/gi, 'Caja S')
    .replace(/\bcaja_m\b/gi, 'Caja M')
    .replace(/·\s*sobre\s*·/gi, '· Sobre ·')
    .replace(/·\s*lima\s*·/gi, '· Lima / Callao ·')
    .replace(/·\s*provincia\s*·/gi, '· Provincia ·');
}

function historyActor(who: string): string {
  return HISTORY_ACTOR_LABELS[who] || who;
}

function CustomerDocumentTypeBadge({ docType }: { docType: CustomerDocumentType | null }) {
  const effective = docType ?? 'DNI';
  const styles: Record<CustomerDocumentType, { cls: string; label: string; Icon: React.ComponentType<{ className?: string }> }> = {
    DNI: {
      cls: 'bg-[#EEF4F4] text-[#072C2C] border-[#CCE0DF]',
      label: 'DNI',
      Icon: CreditCard,
    },
    CE: {
      cls: 'bg-violet-50 text-violet-800 border-violet-200',
      label: 'CE',
      Icon: Globe,
    },
    RUC: {
      cls: 'bg-sky-50 text-sky-800 border-sky-200',
      label: 'RUC',
      Icon: Building2,
    },
    PASAPORTE: {
      cls: 'bg-amber-50 text-amber-800 border-amber-200',
      label: 'PASAPORTE',
      Icon: Globe,
    },
  };
  const { cls, label, Icon } = styles[effective];
  return (
    <span
      data-testid="detail-customer-doc-type-badge"
      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide border ${cls}`}
    >
      <Icon className="w-2.5 h-2.5 shrink-0" />
      <span>{label}</span>
    </span>
  );
}

function sanitizeShippingDisplayText(raw?: string | null): string {
  return String(raw || '')
    .replace(/\s*(?:OLVA|SHALOM)\s*[-:]\s*(?:DOMICILIO|AGENCIA|OFICINA)[\s\S]*$/i, '')
    .replace(/\s*\|\s*[\s\S]*$/, '')
    .replace(/@[\w.]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractFallbackInstagram(raw?: string | null): string | null {
  const match = String(raw || '').match(/@([a-zA-Z0-9._]{2,30})/);
  return match ? `@${match[1]}` : null;
}

function modalidadLabel(order: OrderRecord, destinationProvince?: string | null): string {
  if (isOperationalPickup(order.documentTypeId, order.deliveryMode)) {
    return isPickupDocumentType(order.documentTypeId)
      ? 'Recojo en Tienda (S/ 0)'
      : 'Recojo en Tienda (cambiado desde Envío)';
  }
  return isProvinciaDestination(order, destinationProvince)
    ? 'Envío a Provincia'
    : 'Envío a Lima';
}

function stateLabel(state: string, errorCode?: string | null): string {
  if (isBsaleVoidedOrder({ state, errorCode })) return 'Anulada';
  switch (state) {
    case 'RECEIVED':
      return 'Recibida';
    case 'VALIDATED':
      return 'Validada';
    case 'COMPLETED':
      return 'Emitida en BSale';
    case 'RECONCILING':
      return 'Reconciliando';
    case 'REVIEW_REQUIRED':
      return 'Requiere Revisión';
    case 'CANCELLED_NO_STOCK':
    case 'CANCELED':
    case 'CANCELLED':
      return 'Cancelada';
    case 'FAILED':
      return 'Con error';
    default:
      return 'En proceso';
  }
}

/**
 * T37 / TK08-1118 — el flujo de guía ya cerró: el flujo lo dice (phase.done),
 * el estado final es DISPATCHED/DELIVERED_STORE o el pedido ya tiene correlativo
 * de despacho BSale (DC01). Un pedido cerrado JAMÁS se ofrece regenerar la guía
 * (ni el aviso, ni el botón, ni la sugerencia al descargar el documento).
 */
function isGuideRegenerationBlocked(
  order:
    | {
        shippingFlowState?: string | null;
        shippingDispatchSerial?: string | null;
      }
    | null
    | undefined,
  phaseDone = false,
): boolean {
  if (!order) return false;
  return (
    phaseDone ||
    order.shippingFlowState === 'DISPATCHED' ||
    order.shippingFlowState === 'DELIVERED_STORE' ||
    Boolean(order.shippingDispatchSerial)
  );
}

// ---- Código de barras Code39 (sin dependencias) para el rótulo 4×6 ----
// 9 elementos por carácter (barra/espacio alternados): 'n' = angosto, 'w' = ancho.
// Tabla verificada contra dos implementaciones independientes:
// zxing Code39Reader.CHARACTER_ENCODINGS (0x034…0x02A) y JsBarcode CODE39.encodings.
const CODE39: Record<string, string> = {
  '0': 'nnnwwnwnn',
  '1': 'wnnwnnnnw',
  '2': 'nnwwnnnnw',
  '3': 'wnwwnnnnn',
  '4': 'nnnwwnnnw',
  '5': 'wnnwwnnnn',
  '6': 'nnwwwnnnn',
  '7': 'nnnwnnwnw',
  '8': 'wnnwnnwnn',
  '9': 'nnwwnnwnn',
  A: 'wnnnnwnnw',
  B: 'nnwnnwnnw',
  C: 'wnwnnwnnn',
  D: 'nnnnwwnnw',
  E: 'wnnnwwnnn',
  F: 'nnwnwwnnn',
  G: 'nnnnnwwnw',
  H: 'wnnnnwwnn',
  I: 'nnwnnwwnn',
  J: 'nnnnwwwnn',
  K: 'wnnnnnnww',
  L: 'nnwnnnnww',
  M: 'wnwnnnnwn',
  N: 'nnnnwnnww',
  O: 'wnnnwnnwn',
  P: 'nnwnwnnwn',
  Q: 'nnnnnnwww',
  R: 'wnnnnnwwn',
  S: 'nnwnnnwwn',
  T: 'nnnnwnwwn',
  U: 'wwnnnnnnw',
  V: 'nwwnnnnnw',
  W: 'wwwnnnnnn',
  X: 'nwnnwnnnw',
  Y: 'wwnnwnnnn',
  Z: 'nwwnwnnnn',
  '-': 'nwnnnnwnw',
  '.': 'wwnnnnwnn',
  ' ': 'nwwnnnwnn',
  $: 'nwnwnwnnn',
  '/': 'nwnwnnnwn',
  '+': 'nwnnnwnwn',
  '%': 'nnnwnwnwn',
  '*': 'nwnnwnwnn',
};

function escHtml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** SVG Code39 autocontenido: filtra fuera del alfabeto y pone en mayúsculas. */
function code39Svg(raw: string, height = 64): string {
  const clean = String(raw || '')
    .toUpperCase()
    .replace(/[^0-9A-Z\-. $/+%]/g, '');
  const chars = `*${clean}*`.split('');
  const unit = 2; // px por módulo angosto (el ancho es 3×)
  let x = 0;
  const rects: string[] = [];
  chars.forEach((ch, i) => {
    const pattern = CODE39[ch];
    if (!pattern) return;
    pattern.split('').forEach((el, idx) => {
      const w = (el === 'w' ? 3 : 1) * unit;
      if (idx % 2 === 0) {
        rects.push(`<rect x="${x}" y="0" width="${w}" height="${height}" fill="#000000"/>`);
      }
      x += w;
    });
    if (i < chars.length - 1) x += unit; // separación entre caracteres
  });
  const width = Math.max(x, 1);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Código de barras Code39 ${escHtml(clean)}" data-barcode="code39">${rects.join('')}</svg>`;
}

/** Only an internal /sales path may be used by the explicit Volver buttons. */
function resolveSalesReturnPath(value: string | null): string {
  const candidate = String(value ?? '').trim();
  return /^\/sales(?:\?|$)/.test(candidate) && !candidate.startsWith('//')
    ? candidate
    : '/sales';
}

/**
 * Real BSale document reference for UI copy.
 * Prefers the human serial (p. ej. "RT09-1092"); falls back to the internal id.
 */
function bsaleDocRef(order: Pick<OrderRecord, 'bsaleSerialNumber' | 'bsaleDocumentId'>): string {
  const serial = String(order.bsaleSerialNumber ?? '').trim();
  if (serial) return serial;
  return order.bsaleDocumentId ? `#${order.bsaleDocumentId}` : 'el comprobante';
}

function carrierLabel(carrier?: string): string {
  if (carrier === 'olva') return 'Olva Courier';
  if (carrier === 'recojo') return 'Recojo en Tienda FUSE';
  if (carrier === 'shalom') return 'Shalom Pro';
  return '—';
}

function ChannelBrandIcon({ brand, className = 'w-3.5 h-3.5 shrink-0' }: { brand: ChannelBrand; className?: string }) {
  if (brand === 'instagram') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
        <rect width="20" height="20" x="2" y="2" rx="5" ry="5" />
        <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
        <line x1="17.5" x2="17.51" y1="6.5" y2="6.5" />
      </svg>
    );
  }
  if (brand === 'tiktok') {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
        <path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-5.2 1.74 2.89 2.89 0 0 1 2.31-4.64 2.93 2.93 0 0 1 .88.13V9.4a6.84 6.84 0 0 0-1-.05A6.33 6.33 0 0 0 5 20.1a6.34 6.34 0 0 0 10.86-4.43v-7a8.16 8.16 0 0 0 4.77 1.52v-3.4a4.85 4.85 0 0 1-1-.1z" />
      </svg>
    );
  }
  if (brand === 'facebook') {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
        <path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z" />
      </svg>
    );
  }
  if (brand === 'whatsapp') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
        <path d="M3 21l1.65-3.8a9 9 0 1 1 3.4 2.9L3 21" />
        <path d="M9 10a.5.5 0 0 0 1 0V9a.5.5 0 0 0-1 0v1a5 5 0 0 0 5 5h1a.5.5 0 0 0 0-1h-1a.5.5 0 0 0 0 1" />
      </svg>
    );
  }
  if (brand === 'tienda') {
    return <Store className={className} aria-hidden="true" />;
  }
  if (brand === 'web') {
    return <Globe className={className} aria-hidden="true" />;
  }
  return <Share2 className={className} aria-hidden="true" />;
}

interface PhaseInfo {
  n: number;
  total: number;
  title: string;
  detail: string;
  done: boolean;
  held: boolean;
}

/**
 * Fase actual derivada del FLUJO real del servidor (`shippingFlowState`, S8/S13),
 * nunca de un índice cosmético de lista:
 *   Recojo (3 pasos): null → 1 · QUOTE_CONFIRMED → 2 · PREPARED → 3 · DELIVERED_STORE → 3/3 (completado)
 *   Envío  (4 pasos): null → 1 · QUOTE_CONFIRMED sin guía → 2 · QUOTE_CONFIRMED con guía → 3 · PREPARED → 4 · DISPATCHED → 4/4 (completado)
 * La retención (`held`) se muestra con su motivo y no altera el paso actual.
 */
function derivePhase(
  order: OrderRecord,
  shipment: ShipmentLite | null,
  carrier: 'recojo' | 'shalom' | 'olva',
): PhaseInfo {
  const isRecojo = isOperationalPickup(order.documentTypeId, order.deliveryMode);
  const held = shipment?.status === 'held';
  const flowState = order.shippingFlowState || null;
  const hasGuide = Boolean(order.shippingGuideNumber);
  return deriveFlowPhase({
    kind: isRecojo ? 'recojo' : 'envio',
    flowState,
    hasGuide,
    carrier,
    held,
  });
}

interface HistItem {
  when: string;
  what: string;
  who: string;
  source: 'Sistema' | 'Courier' | 'Usuario' | 'BSale';
}

interface ObservationItem {
  id: string;
  text: string;
  kind: string;
  authorName: string;
  createdAt: string;
}

export default function SalesViewPage() {
  const router = useRouter();
  const [order, setOrder] = useState<OrderRecord | null>(null);
  const [shipment, setShipment] = useState<ShipmentLite | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [histOpen, setHistOpen] = useState(false);
  const [msgOpen, setMsgOpen] = useState(false);
  const [msgCopied, setMsgCopied] = useState(false);
  const [bsaleLoading, setBsaleLoading] = useState(false);
  const [bsaleError, setBsaleError] = useState<string | null>(null);
  const [dispatchDocumentLoading, setDispatchDocumentLoading] = useState(false);
  const [dispatchDocumentError, setDispatchDocumentError] = useState<string | null>(null);
  const [dispatchDocumentUrl, setDispatchDocumentUrl] = useState<string | null>(null);
  const [bsaleCorrelative, setBsaleCorrelative] = useState<string | null>(null);
  const [bsalePdfUrl, setBsalePdfUrl] = useState<string | null>(null);
  const [courierDocError, setCourierDocError] = useState<string | null>(null);
  const [courierDocStatus, setCourierDocStatus] = useState<CourierDocumentStatus | null>(null);
  const [rotuloOpen, setRotuloOpen] = useState(false);
  // Estados de UI (no persisten): courier/bulto/zona elegidos por el usuario.
  const [courierChoice, setCourierChoice] = useState<CarrierChoice | null>(null);
  const [bultoChoice, setBultoChoice] = useState<BultoId>('caja_xs');
  const [zonaChoice, setZonaChoice] = useState<ZonaId | null>(null);
  const [histItems, setHistItems] = useState<HistItem[]>([]);
  const [observations, setObservations] = useState<ObservationItem[]>([]);
  const [obsText, setObsText] = useState('');
  const [obsSaving, setObsSaving] = useState(false);
  const [obsError, setObsError] = useState<string | null>(null);
  const [obsDeleteError, setObsDeleteError] = useState<string | null>(null);
  // HU-009 CA-1 — lectura de las notas escritas EN BSale (botón manual:
  // la importación es una acción humana, auditada, no un sondeo automático)
  const [bsaleNotesBusy, setBsaleNotesBusy] = useState(false);
  const [bsaleNotesError, setBsaleNotesError] = useState<string | null>(null);
  const [bsaleNotesResult, setBsaleNotesResult] = useState<string | null>(null);
  // Confirmación reutilizable previa a acciones con consecuencia (artboard aprobado)
  const [obsToDelete, setObsToDelete] = useState<ObservationItem | null>(null);
  // T15 — diálogo de acción de flujo (confirmar cotización / emitir guía /
  // alistado / entrega en mostrador / despacho) sobre el ConfirmationDialog success.
  type FlowActionKind =
    | 'confirm-quote'
    | 'emit-guide'
    | 'prepare'
    | 'deliver-store'
    | 'dispatch'
    | 'revert-flow'
    | 'switch-to-pickup'
    | 'switch-to-shipping'
    | 'void-dispatch-and-revert';
  const [flowDialog, setFlowDialog] = useState<FlowActionKind | null>(null);
  const [flowReasonInput, setFlowReasonInput] = useState('');
  const [revertRestoreShipping, setRevertRestoreShipping] = useState(false);
  const [revertRestorePickup, setRevertRestorePickup] = useState(false);
  const [switchShipAddress, setSwitchShipAddress] = useState('');
  const [switchShipDistrict, setSwitchShipDistrict] = useState('');
  const [switchShipProvince, setSwitchShipProvince] = useState('');
  const [dispatchPhysicalConfirmed, setDispatchPhysicalConfirmed] = useState(false);
  const [currentUserRole, setCurrentUserRole] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/me', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data?.role) {
          setCurrentUserRole(String(data.role));
        }
      })
      .catch(() => {
        // Sin sesión/rol: las acciones exclusivas de Dirección/TI permanecen ocultas
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // Guía emitida desde este panel (resultado visible en la tarjeta Guía · PIN)
  const [emitResult, setEmitResult] = useState<string | null>(null);
  // Confirmación antifallos de distrito/ubigeo Olva antes de emitir guía a domicilio
  const [olvaUbigeos, setOlvaUbigeos] = useState<
    Array<{
      ubigeoId: string;
      ubigeoCode: string;
      department: string;
      province: string;
      district: string;
      label: string;
    }>
  >([]);
  const [olvaUbigeoLoading, setOlvaUbigeoLoading] = useState(false);
  const [olvaUbigeoQuery, setOlvaUbigeoQuery] = useState('');
  const [olvaSelectedUbigeoId, setOlvaSelectedUbigeoId] = useState('');
  const [olvaSuggestedLabel, setOlvaSuggestedLabel] = useState<string | null>(null);
  // Cotización real de Olva (registrodeenvios.olvacourier.com/shipment-record/ · partner_rate=true · origen Independencia 150112)
  const [olvaPackageId, setOlvaPackageId] = useState<OlvaPackageId>('xs');
  const [olvaCustomDims, setOlvaCustomDims] = useState({
    lengthCm: 25,
    widthCm: 16,
    heightCm: 15,
    weightKg: 1,
  });
  const [olvaDeliveryType, setOlvaDeliveryType] = useState<'D' | 'O'>('D');
  const [olvaOffices, setOlvaOffices] = useState<OlvaOfficeOption[]>([]);
  const [olvaOfficesLoading, setOlvaOfficesLoading] = useState(false);
  const [olvaSelectedOfficeId, setOlvaSelectedOfficeId] = useState('');
  const olvaManualDeliveryTypeRef = useRef<string | null>(null);
  const olvaManualOfficeRef = useRef<string | null>(null);
  const [olvaLiveAmountPen, setOlvaLiveAmountPen] = useState<number | null>(null);
  const [olvaQuoteLoading, setOlvaQuoteLoading] = useState(false);
  // F5 hallazgo #2 — tarifa Shalom devuelta por el backend (jamás calculada aquí)
  const [shalomTariffPen, setShalomTariffPen] = useState<string | null>(null);
  const [shalomQuoteLoading, setShalomQuoteLoading] = useState(false);
  const [quoteDeliveryAddress, setQuoteDeliveryAddress] = useState('');
  const olvaManualUbigeoRef = useRef(false);
  // Confirmación antifallos de agencia origen y destino Shalom antes de emitir guía
  const [shalomOriginAgencyId, setShalomOriginAgencyId] = useState<string>('532');
  // Modalidad de pago del flete: PREPAID (cubre FUSE) vs DESTINATION (paga el cliente en agencia)
  const [shippingPaymentMode, setShippingPaymentMode] = useState<'PREPAID' | 'DESTINATION'>('PREPAID');
  const shippingPaymentModeManualRef = useRef<string | null>(null);
  const [shalomAgencyQuery, setShalomAgencyQuery] = useState('');
  const [shalomSelectedAgencyId, setShalomSelectedAgencyId] = useState('');
  const [shalomSuggestedAgencyLabel, setShalomSuggestedAgencyLabel] = useState<string | null>(null);
  // Conversión RT (Recojo en Tienda, doc 49) → Envío (doc 50)
  const [convertRtModalOpen, setConvertRtModalOpen] = useState(false);
  const [convertRtCarrier, setConvertRtCarrier] = useState<CarrierChoice>('olva');
  const [convertRtZona, setConvertRtZona] = useState<ZonaId>('lima');
  const [convertRtAddress, setConvertRtAddress] = useState('');
  const [convertRtDistrict, setConvertRtDistrict] = useState('');
  const [convertRtShippingCost, setConvertRtShippingCost] = useState('');
  const [convertRtReason, setConvertRtReason] = useState('');
  const [convertRtBusy, setConvertRtBusy] = useState(false);
  const [convertRtError, setConvertRtError] = useState<string | null>(null);
  const [convertRtNotice, setConvertRtNotice] = useState<string | null>(null);
  // Cambio inverso: Envío (doc 50) → Recojo en Tienda (doc 49), descontando flete si fue pagado
  const [convertPickupModalOpen, setConvertPickupModalOpen] = useState(false);
  const [convertPickupReason, setConvertPickupReason] = useState('');
  const [convertPickupBusy, setConvertPickupBusy] = useState(false);
  const [convertPickupError, setConvertPickupError] = useState<string | null>(null);
  const [preparedByName, setPreparedByName] = useState('');
  const [dniChecked, setDniChecked] = useState(false);
  const [evidencePendingFiles, setEvidencePendingFiles] = useState<File[]>([]);
  const [evidencePreviews, setEvidencePreviews] = useState<Array<{ name: string; size: number; url: string }>>([]);
  const [evidenceUploaded, setEvidenceUploaded] = useState<UploadedEvidenceItem[]>([]);
  const [evidenceUploading, setEvidenceUploading] = useState(false);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);
  const evidenceInputRef = useRef<HTMLInputElement | null>(null);
  // Órdenes reales de la tienda: de aquí salen los nombres previos de alistado
  // (nunca se inventa una lista de personal — HU-010 “pendiente de Samir”).
  const [allOrders, setAllOrders] = useState<OrderRecord[]>([]);
  const [shalomSession, setShalomSession] = useState<{
    importedAt: string | null;
    valid: boolean;
  } | null>(null);
  // T18c — conexión AUTOMÁTICA (script Playwright): progreso honesto y
  // resultado honesto (éxito «Sesión lista ✅» o el motivo real del portal).
  const [shalomImportOpen, setShalomImportOpen] = useState(false);
  const [shalomStatusChecking, setShalomStatusChecking] = useState(false);
  const [shalomAutoRunning, setShalomAutoRunning] = useState<null | 'auto' | 'headed'>(null);
  const [shalomAutoResult, setShalomAutoResult] = useState<{
    ok: boolean;
    message: string;
    suggestion?: string;
  } | null>(null);
  // T22 — ÉXITO de la sesión Shalom: TOAST fugaz (se ve unos instantes y
  // desaparece solo a los ~4 s). La tarjeta «Guía · PIN» nunca acumula chips
  // de resultado; el FALLO vive más (~15 s) en chrome rojo con su acción de
  // respaldo («Abrir navegador») — nunca dentro de un modal.
  const [sessionToast, setSessionToast] = useState<{
    ok: boolean;
    message: string;
    suggestion?: string;
  } | null>(null);
  // T17 — «Registrar guía manual» (POST /api/shipping/shipments/:orderNumber/
  // register-guide): modal con guía + Código Shalom + Clave Shalom (4 dígitos).
  const [regModalOpen, setRegModalOpen] = useState(false);
  const [regConfirmOpen, setRegConfirmOpen] = useState(false);
  const [regGuide, setRegGuide] = useState('');
  const [regPin, setRegPin] = useState('');
  const [regShalomClave, setRegShalomClave] = useState('');
  const [regBusy, setRegBusy] = useState(false);
  const [regError, setRegError] = useState<string | null>(null);
  const [regResult, setRegResult] = useState<string | null>(null);
  // T17 — Clave Shalom al emitir y edición inline posterior desde FUSE
  const [shalomEmitClave, setShalomEmitClave] = useState('');
  const [shalomClaveEditOpen, setShalomClaveEditOpen] = useState(false);
  const [shalomClaveInput, setShalomClaveInput] = useState('');
  const [shalomClaveBusy, setShalomClaveBusy] = useState(false);
  const [shalomClaveFeedback, setShalomClaveFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [shalomClaveOverrides, setShalomClaveOverrides] = useState<Record<string, string>>({});
  // Cambio de talla/prenda (pre-emisión) y re-emisión tras anulación en BSale (post-emisión)
  const [swapModalOpen, setSwapModalOpen] = useState(false);
  const [swapCatalog, setSwapCatalog] = useState<SwapCatalogItem[]>([]);
  const [swapSelections, setSwapSelections] = useState<Record<string, string>>({});
  const [swapRemovedLines, setSwapRemovedLines] = useState<Record<string, boolean>>({});
  const [confirmSwapRemoveLine, setConfirmSwapRemoveLine] = useState<OrderLineItem | null>(null);
  const [swapActiveLineId, setSwapActiveLineId] = useState<string | null>(null);
  const [swapReason, setSwapReason] = useState('');
  const [swapBusy, setSwapBusy] = useState(false);
  const [swapError, setSwapError] = useState<string | null>(null);
  const [swapNotice, setSwapNotice] = useState<string | null>(null);
  // S5 — Completar datos del cliente (Tipo + Nro. documento + nombres) y re-emitir en BSale
  const [customerDocTypeInput, setCustomerDocTypeInput] = useState<CustomerDocumentType>('DNI');
  const [customerDniInput, setCustomerDniInput] = useState('');
  const [customerNameInput, setCustomerNameInput] = useState('');
  const [customerEmitBusy, setCustomerEmitBusy] = useState(false);
  const [customerEmitFeedback, setCustomerEmitFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // T18/T31 — Editar Datos del pedido (modo edición con warning de confirmación)
  const [editMode, setEditMode] = useState(false);
  const [editForm, setEditForm] = useState<CustomerEditFormValues>({
    customerName: '',
    customerDniRuc: '',
    customerPhone: '',
    customerAddress: '',
    customerDistrict: '',
    customerProvince: '',
    salesChannel: '',
    sellerName: '',
  });
  const [editFieldErrors, setEditFieldErrors] = useState<Partial<Record<CustomerEditField, string>>>({});
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [editSuccess, setEditSuccess] = useState<string | null>(null);
  const [editConfirmOpen, setEditConfirmOpen] = useState(false);
  // S3 — DNI/RUC change on an order with an issued BSale document: FUSE
  // verifies/voids the document automatically, so only the reason is required.
  const [changeDocReason, setChangeDocReason] = useState('');
  // Seguimiento REAL de la courier (solo despachos con guía emitida):
  // null = sin datos reales → la tarjeta NO se pinta (nunca placeholder).
  const [tracking, setTracking] = useState<TrackingData | null>(null);
  const [trackingMeta, setTrackingMeta] = useState<{
    reason?: string | null;
    source?: string | null;
    syncedAt?: string | null;
    trackingUrl?: string | null;
  } | null>(null);
  const histTriggerRef = useRef<HTMLButtonElement>(null);
  const msgTriggerRef = useRef<HTMLButtonElement>(null);
  const rotuloTriggerRef = useRef<HTMLButtonElement>(null);
  const obsSectionRef = useRef<HTMLDivElement>(null);
  const [waitingOlvaExtension, setWaitingOlvaExtension] = useState(false);
  // S32-detail — Live BSale cron countdown in top header (gracefully hidden when unavailable)
  const [cronStatus, setCronStatus] = useState<{
    payload: CronStatusPayload;
    fetchedAtMs: number;
  } | null>(null);
  const [cronNowMs, setCronNowMs] = useState<number>(() => Date.now());
  const cronRefetchedAtZeroRef = useRef<number>(0);

  // Carga/realimenta TODOS los datos reales del panel (pedido, envío,
  // observaciones e historial). Tras cada acción de flujo se vuelve a llamar
  // para avanzar la fase y refrescar el historial (T15).
  const refreshData = async () => {
    const uuid = new URLSearchParams(window.location.search).get('uuid');
    if (!uuid) {
      // T48/A2 — notFound y pedido cargado son excluyentes.
      setOrder(null);
      setShipment(null);
      setNotFound(true);
      return;
    }
    try {
      const [ordersRes, shipmentsRes] = await Promise.all([
        fetch('/api/sales/orders', { credentials: 'include' }),
        fetch('/api/shipping/shipments', { credentials: 'include' }),
      ]);
      const ordersData = ordersRes.ok ? await ordersRes.json().catch(() => ({})) : {};
      const items: OrderRecord[] = Array.isArray(ordersData?.items) ? ordersData.items : [];
      const fetchFn = (url: string, init?: RequestInit) => fetch(url, init);
      const found = await resolveOrderByUuid<OrderRecord>({
        uuid,
        initialOrders: items,
        fetchFn,
      });
      if (!found) {
        // T48/A2 — notFound y pedido cargado son excluyentes.
        setOrder(null);
        setShipment(null);
        setNotFound(true);
        return;
      }
      // T48/A2 (recíproca) — el pedido SÍ existe: la pantalla se recupera sola
      // de un notFound pasajero (fallo de red/401/500 en una recarga previa).
      // Antes de setOrder(found) para que ningún frame renderice notFound + pedido.
      setNotFound(false);
      const shipData = shipmentsRes.ok ? await shipmentsRes.json().catch(() => ({})) : {};
      const shipments: ShipmentLite[] = Array.isArray(shipData?.items) ? shipData.items : [];
      const foundShipment = await resolveShipmentForOrder<ShipmentLite>({
        orderNumber: found.orderNumber,
        initialShipments: shipments,
        fetchFn,
      });
      setShipment(foundShipment);
      setOrder(found);
      // T18/T31 — Inicializar formulario de edición con datos actuales del pedido
      setEditForm({
        customerName: found.customerName || '',
        customerDniRuc: found.customerDniRuc || '',
        customerPhone: found.customerPhone || foundShipment?.customerPhone || '',
        customerAddress: found.customerAddress || foundShipment?.destinationAddress || '',
        customerDistrict: found.customerDistrict || foundShipment?.destinationDistrict || '',
        customerProvince: found.customerProvince || foundShipment?.destinationProvince || '',
        salesChannel: found.salesChannel || found.channel || '',
        sellerName: found.sellerName || '',
      });
      setEditFieldErrors({});
      setEditError(null);
      setEditMode(false); // Resetear a modo vista al cambiar de pedido
      setAllOrders(items);

      // Datos reales de observaciones e historial del pedido (HU-009 / T15)
      try {
        const [obsRes, histRes] = await Promise.all([
          fetch(`/api/sales/orders/${found.id}/observations`, { credentials: 'include' }),
          fetch(`/api/sales/orders/${found.id}/history`, { credentials: 'include' }),
        ]);
        if (obsRes.ok) {
          const obsData = await obsRes.json();
          setObservations(Array.isArray(obsData) ? obsData : []);
        }
        if (histRes.ok) {
          const histData = await histRes.json();
          setHistItems(Array.isArray(histData) ? histData : []);
        }
      } catch {
        // Sin red: los paneles quedan en su estado vacío honesto
      }
    } catch {
      // T48/A2 — notFound y pedido cargado son excluyentes.
      setOrder(null);
      setShipment(null);
      setNotFound(true);
    }
  };

  useEffect(() => {
    void refreshData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // S32-detail — Fetch BSale cron status for topbar countdown (degrades silently if unavailable)
  useEffect(() => {
    let alive = true;
    const loadCronStatus = async () => {
      try {
        const res = await fetch('/api/sales/cron-status', { credentials: 'include' });
        if (!res.ok) {
          if (alive) setCronStatus(null);
          return;
        }
        const payload = (await res.json().catch(() => null)) as CronStatusPayload | null;
        if (alive && payload) {
          const now = Date.now();
          setCronStatus({ payload, fetchedAtMs: now });
          setCronNowMs(now);
        } else if (alive) {
          setCronStatus(null);
        }
      } catch {
        if (alive) setCronStatus(null);
      }
    };
    void loadCronStatus();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!cronStatus) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setCronNowMs(now);
      const rem = resolveCronRemainingSeconds(cronStatus.payload, cronStatus.fetchedAtMs, now);
      if (rem === 0 && now - cronRefetchedAtZeroRef.current > 15_000) {
        cronRefetchedAtZeroRef.current = now;
        void fetch('/api/sales/cron-status', { credentials: 'include' })
          .then((r) => (r.ok ? r.json() : null))
          .then((payload: CronStatusPayload | null) => {
            if (payload) {
              const t = Date.now();
              setCronStatus({ payload, fetchedAtMs: t });
              setCronNowMs(t);
            }
          })
          .catch(() => {});
      }
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [cronStatus]);

  useEffect(() => {
    if (!waitingOlvaExtension) return;
    if (order?.shippingGuideNumber) {
      setWaitingOlvaExtension(false);
      return;
    }

    let inFlight = false;
    const triggerRefresh = () => {
      if (inFlight) return;
      inFlight = true;
      void refreshData().finally(() => {
        inFlight = false;
      });
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') triggerRefresh();
    };

    window.addEventListener('focus', triggerRefresh);
    document.addEventListener('visibilitychange', onVisibility);
    const pollId = window.setInterval(triggerRefresh, 3000);
    const timeoutId = window.setTimeout(() => setWaitingOlvaExtension(false), 10 * 60 * 1000);

    return () => {
      window.removeEventListener('focus', triggerRefresh);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(pollId);
      window.clearTimeout(timeoutId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingOlvaExtension, order?.shippingGuideNumber]);

  useEffect(() => {
    if (!order) return;
    const initialDocNumber = order.customerDocumentNumber || order.customerDniRuc || '';
    setCustomerDniInput(initialDocNumber);
    setCustomerDocTypeInput(
      normalizeCustomerDocumentType(order.customerDocumentType) ||
        inferCustomerDocumentType(initialDocNumber) ||
        'DNI',
    );
    setCustomerNameInput(order.customerName || '');
  }, [order?.id, order?.customerDniRuc, order?.customerDocumentNumber, order?.customerDocumentType, order?.customerName]);

  const handleUpdateCustomerAndEmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!order || customerEmitBusy) return;
    const cleanDni = customerDniInput.trim().toUpperCase();
    const cleanName = customerNameInput.trim().replace(/\s+/g, ' ');
    const checkedDoc = validateCustomerDocument(cleanDni, customerDocTypeInput);
    if (!checkedDoc.valid) {
      setCustomerEmitFeedback({
        ok: false,
        message: checkedDoc.error || 'Documento inválido.',
      });
      return;
    }
    if (!cleanName || /^\d+$/.test(cleanName) || cleanName.length < 3) {
      setCustomerEmitFeedback({
        ok: false,
        message: 'Ingresa los nombres y apellidos completos del cliente.',
      });
      return;
    }

    setCustomerEmitBusy(true);
    setCustomerEmitFeedback(null);
    try {
      const res = await fetch(
        `/api/sales/orders/${encodeURIComponent(order.id)}/update-customer-and-emit`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            customerDniRuc: checkedDoc.documentNumber || cleanDni,
            customerDocumentType: checkedDoc.documentType || customerDocTypeInput,
            customerName: cleanName,
          }),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = Array.isArray(data?.message)
          ? data.message.join(', ')
          : data?.message || `Error HTTP ${res.status} al actualizar cliente y emitir.`;
        setCustomerEmitFeedback({ ok: false, message: String(msg) });
        return;
      }

      const outcome = data?.orderOutcome;
      if (outcome?.outcome === 'EMITTED') {
        const ref = outcome.bsaleSerialNumber
          ? `${outcome.bsaleSerialNumber} (Doc #${outcome.bsaleDocumentId})`
          : `Doc #${outcome.bsaleDocumentId}`;
        setCustomerEmitFeedback({
          ok: true,
          message: `Datos guardados y comprobante emitido en BSale: ${ref}.`,
        });
      } else if (outcome?.outcome === 'REVIEW_REQUIRED') {
        setCustomerEmitFeedback({
          ok: false,
          message: `Datos guardados, pero BSale devolvió revisión manual: ${outcome.error || 'verifica los datos del pedido.'}`,
        });
      } else if (data?.emission?.aborted) {
        setCustomerEmitFeedback({
          ok: false,
          message: `Datos guardados. La emisión en BSale se pospuso (${data.emission.abortReason || 'intenta nuevamente en unos segundos'}).`,
        });
      } else {
        setCustomerEmitFeedback({
          ok: true,
          message: 'Datos del cliente guardados y emisión procesada.',
        });
      }
      await refreshData();
    } catch {
      setCustomerEmitFeedback({
        ok: false,
        message: 'No se pudo conectar con el servidor para guardar y emitir.',
      });
    } finally {
      setCustomerEmitBusy(false);
    }
  };

  // Prefill from the persisted correction first, then the real shipment data.
  // An order change resets the manual-choice marker; address edits do not.
  useEffect(() => {
    olvaManualUbigeoRef.current = false;
    setQuoteDeliveryAddress(
      String(order?.customerAddress || shipment?.destinationAddress || shipment?.destination || '').trim(),
    );
  }, [order?.id, order?.customerAddress, shipment?.destinationAddress, shipment?.destination]);

  // Hidrata modalidad Olva (D vs O) y tienda/agente persistida para que refrescar
  // jamás reinicie 'O' (courier_branch) de vuelta a 'D'.
  useEffect(() => {
    if (!order) return;
    if (olvaManualDeliveryTypeRef.current && olvaManualDeliveryTypeRef.current !== order.id) {
      olvaManualDeliveryTypeRef.current = null;
    }
    if (olvaManualOfficeRef.current && olvaManualOfficeRef.current !== order.id) {
      olvaManualOfficeRef.current = null;
    }
    if (isOperationalPickup(order.documentTypeId, order.deliveryMode)) return;

    const persistedCarrier: CarrierChoice | null =
      order.shippingCarrier === 'shalom' || order.shippingCarrier === 'olva'
        ? order.shippingCarrier
        : null;
    const activeCarrier = courierChoice ?? persistedCarrier ?? preselectedCarrier(order, shipment);
    const effectiveDeliveryMode = order.deliveryMode || shipment?.deliveryMode || null;
    const effectiveDeliveryCourier = order.deliveryCourier || shipment?.deliveryCourier || null;
    const effectiveBranchId = String(order.deliveryBranchId || shipment?.deliveryBranchId || '').trim();
    const isPersistedOlvaBranch =
      effectiveDeliveryMode === 'courier_branch' &&
      (effectiveDeliveryCourier === 'olva' || activeCarrier === 'olva');

    if (olvaManualDeliveryTypeRef.current !== order.id) {
      if (isPersistedOlvaBranch) {
        setOlvaDeliveryType('O');
      } else if (effectiveDeliveryMode === 'home_delivery') {
        setOlvaDeliveryType('D');
      }
    }

    if (olvaManualOfficeRef.current !== order.id) {
      if (isPersistedOlvaBranch && effectiveBranchId) {
        setOlvaSelectedOfficeId(effectiveBranchId);
      } else if (effectiveDeliveryMode === 'home_delivery') {
        setOlvaSelectedOfficeId('');
      }
    }
  }, [
    order,
    shipment,
    courierChoice,
  ]);

  // Carga perezosa del catálogo oficial de Tiendas/Agentes Olva (428 sedes) y caché en estado.
  useEffect(() => {
    if (!order || isOperationalPickup(order.documentTypeId, order.deliveryMode)) return;
    const persistedCarrier: CarrierChoice | null =
      order.shippingCarrier === 'shalom' || order.shippingCarrier === 'olva'
        ? order.shippingCarrier
        : null;
    const activeCarrier = courierChoice ?? persistedCarrier ?? preselectedCarrier(order, shipment);
    const needsOffices =
      activeCarrier === 'olva' &&
      (olvaDeliveryType === 'O' || order.deliveryMode === 'courier_branch');
    if (!needsOffices || olvaOffices.length > 0) return;

    let cancelled = false;
    setOlvaOfficesLoading(true);
    fetch('/api/shipping/couriers/olva-offices', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        const items: OlvaOfficeOption[] = Array.isArray(data.items) ? data.items : [];
        setOlvaOffices(items);
      })
      .catch(() => {
        // Sin catálogo de agencias Olva: el selector queda vacío sin romper la vista
      })
      .finally(() => {
        if (!cancelled) setOlvaOfficesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [order, shipment, courierChoice, olvaDeliveryType, olvaOffices.length]);

  // Auto-sugerencia de Tienda/Agente Olva cuando la dirección coincide de forma única/fuerte
  // (ej. "Real Plaza Santa Clara" → officeId "755") y sincronización de ubigeo al hidratar oficina.
  useEffect(() => {
    if (!order || olvaDeliveryType !== 'O' || olvaOffices.length === 0) return;

    if (olvaSelectedOfficeId) {
      const existing = olvaOffices.find((o) => o.officeId === olvaSelectedOfficeId);
      if (existing?.ubigeoId && !olvaManualUbigeoRef.current && olvaSelectedUbigeoId !== existing.ubigeoId) {
        setOlvaSelectedUbigeoId(existing.ubigeoId);
      }
      return;
    }

    if (olvaManualOfficeRef.current === order.id) return;
    const hintSource =
      quoteDeliveryAddress.trim() ||
      String(order.customerAddress || shipment?.destinationAddress || shipment?.destination || '').trim();
    if (!hintSource) return;

    const match = findBestOlvaOfficeMatch(olvaOffices, hintSource);
    if (!match) return;
    setOlvaSelectedOfficeId(match.officeId);
    if (match.ubigeoId) {
      olvaManualUbigeoRef.current = true;
      setOlvaSelectedUbigeoId(match.ubigeoId);
    }
  }, [
    order,
    shipment,
    olvaDeliveryType,
    olvaSelectedOfficeId,
    olvaSelectedUbigeoId,
    olvaOffices,
    quoteDeliveryAddress,
  ]);

  // Carga el catálogo oficial de ubigeos de Olva + la sugerencia automática
  // tanto al cotizar con Olva (Fase 1) como al abrir el diálogo de emisión.
  useEffect(() => {
    if (!order || !shipment) return;
    if (isOperationalPickup(order.documentTypeId, order.deliveryMode)) return;
    const persistedCarrier: CarrierChoice | null =
      order.shippingCarrier === 'shalom' || order.shippingCarrier === 'olva'
        ? order.shippingCarrier
        : null;
    const activeCarrier = courierChoice ?? persistedCarrier ?? preselectedCarrier(order, shipment);
    if (activeCarrier !== 'olva' && flowDialog !== 'emit-guide') return;

    let cancelled = false;
    const controller = new AbortController();
    const isInitialLoad = olvaUbigeos.length === 0;
    if (isInitialLoad) setOlvaUbigeoLoading(true);
    setOlvaUbigeoQuery('');

    const runFetch = () => {
      const params = new URLSearchParams();
      if (quoteDeliveryAddress.trim()) params.set('addressCard', quoteDeliveryAddress.trim());
      if (shipment.destinationDistrict) params.set('city', shipment.destinationDistrict);
      if (shipment.destinationProvince) params.set('province', shipment.destinationProvince);
      fetch(`/api/shipping/couriers/olva-ubigeos?${params.toString()}`, {
        credentials: 'include',
        signal: controller.signal,
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (cancelled || !data) return;
          const items = Array.isArray(data.items) ? data.items : [];
          setOlvaUbigeos(items);
          if (!olvaManualUbigeoRef.current) {
            setOlvaSelectedUbigeoId(String(data.suggestedUbigeoId || ''));
          }
          setOlvaSuggestedLabel(data.suggestedLabel ? String(data.suggestedLabel) : null);
        })
        .catch(() => {
          // Sin catálogo o abortado: el backend resuelve automáticamente como respaldo
        })
        .finally(() => {
          if (!cancelled) setOlvaUbigeoLoading(false);
        });
    };

    const timer = window.setTimeout(runFetch, isInitialLoad ? 0 : 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
      if (isInitialLoad) setOlvaUbigeoLoading(false);
    };
  }, [flowDialog, order, shipment, courierChoice, quoteDeliveryAddress]);

  // Auto-selección de modalidad de pago del flete: la decide el BACKEND
  // (F5 hallazgo #3 — umbral de envío gratis en
  // `apps/api …/shipping/domain/free-shipping`). El navegador solo aplica el
  // modo que la API devolvió; jamás vuelve a calcular el umbral de S/ 500.
  useEffect(() => {
    if (!order?.id || isOperationalPickup(order.documentTypeId, order.deliveryMode)) return;
    if (shippingPaymentModeManualRef.current === order.id) return;
    if (order.shippingPaymentMode === 'PREPAID') {
      // Flete ya cobrado en la venta o envío gratis real: la tienda absorbe
      // el flete; nunca se cobra en destino/agencia.
      setShippingPaymentMode('PREPAID');
    } else {
      // Sin línea de pago de envío o S/ 0.00 por debajo del umbral (p. ej.
      // PAGAR EN AGENCIA): el flete lo paga el destinatario en destino/agencia.
      // Nunca inferirlo de grossTotal - productos (esa diferencia no es pago
      // de flete).
      setShippingPaymentMode('DESTINATION');
    }
  }, [order]);

  // Cotización en vivo de Olva (POST /api/shipping/quote → olva_calculate_shipping con partner_rate=true)
  useEffect(() => {
    if (!order || !shipment || isOperationalPickup(order.documentTypeId, order.deliveryMode)) return;
    const persistedCarrier: CarrierChoice | null =
      order.shippingCarrier === 'shalom' || order.shippingCarrier === 'olva'
        ? order.shippingCarrier
        : null;
    const activeCarrier = courierChoice ?? persistedCarrier ?? preselectedCarrier(order, shipment);
    if (activeCarrier !== 'olva') {
      setOlvaLiveAmountPen(null);
      setOlvaQuoteLoading(false);
      return;
    }
    const selectedOlvaOffice =
      olvaDeliveryType === 'O' && olvaSelectedOfficeId
        ? olvaOffices.find((o) => o.officeId === olvaSelectedOfficeId) || null
        : null;
    const selectedUbigeo = olvaUbigeos.find((u) => u.ubigeoId === olvaSelectedUbigeoId);
    const destUbigeoCode = selectedOlvaOffice?.ubigeoCode || selectedUbigeo?.ubigeoCode || '';
    const destUbigeoId = selectedOlvaOffice?.ubigeoId || selectedUbigeo?.ubigeoId || olvaSelectedUbigeoId || '';
    const city = shipment.destinationDistrict || '';
    const province = shipment.destinationProvince || '';
    if (!destUbigeoCode && !city) {
      setOlvaLiveAmountPen(null);
      return;
    }

    const pkg = OLVA_PACKAGES.find((p) => p.id === olvaPackageId) ?? OLVA_PACKAGES[2];
    const isCustom = olvaPackageId === 'custom';
    const dims = isCustom
      ? {
          weightKg: Math.max(0.1, Number(olvaCustomDims.weightKg) || 0.1),
          lengthCm: Math.min(110, Math.max(10, Number(olvaCustomDims.lengthCm) || 10)),
          widthCm: Math.min(110, Math.max(10, Number(olvaCustomDims.widthCm) || 10)),
          heightCm: Math.min(110, Math.max(2, Number(olvaCustomDims.heightCm) || 2)),
        }
      : {
          weightKg: pkg.weightKg,
          lengthCm: pkg.lengthCm,
          widthCm: pkg.widthCm,
          heightCm: pkg.heightCm,
        };

    let cancelled = false;
    const controller = new AbortController();
    setOlvaQuoteLoading(true);
    fetch('/api/shipping/quote', {
      method: 'POST',
      credentials: 'include',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        carrier: 'olva',
        originUbigeo: '150112',
        // Manual ubigeo wins. Otherwise the complete corrected address,
        // district and province resolve deterministically on the API (S9).
        addressCard: quoteDeliveryAddress.trim(),
        ...(destUbigeoCode ? { destinationUbigeo: destUbigeoCode } : { city, province }),
        ...(destUbigeoId ? { destinationUbigeoId: destUbigeoId } : {}),
        deliveryType: olvaDeliveryType,
        ...(olvaDeliveryType === 'O' && selectedOlvaOffice
          ? { officeId: selectedOlvaOffice.officeId }
          : {}),
        shipmentType: pkg.shipmentType,
        partnerRate: true,
        ...dims,
      }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return;
        const amount = Number(data?.amountPen);
        setOlvaLiveAmountPen(Number.isFinite(amount) && amount > 0 ? amount : null);
      })
      .catch(() => {
        if (!cancelled) setOlvaLiveAmountPen(null);
      })
      .finally(() => {
        if (!cancelled) setOlvaQuoteLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    order,
    shipment,
    courierChoice,
    olvaPackageId,
    olvaCustomDims,
    olvaUbigeos,
    olvaSelectedUbigeoId,
    olvaDeliveryType,
    olvaOffices,
    olvaSelectedOfficeId,
    quoteDeliveryAddress,
  ]);

  // Pre-selección automática de la sucursal destino Shalom solo cuando existe
  // un destinationAgencyId confirmado (> 0) o un hint inequívoco que resuelva
  // a exactamente 1 sede única. Si el destino es ambiguo (ej. varias sedes en la
  // misma ciudad/provincia), se deja vacío para que el operador elija la sucursal exacta.
  useEffect(() => {
    if (!order || !shipment || isOperationalPickup(order.documentTypeId, order.deliveryMode)) return;
    if (shalomSelectedAgencyId && flowDialog !== 'emit-guide') return;

    const byId =
      shipment.destinationAgencyId && shipment.destinationAgencyId > 0
        ? SHALOM_DEST_AGENCIES.find((a) => a.id === shipment.destinationAgencyId)
        : null;
    if (byId) {
      if (!shalomSelectedAgencyId) setShalomSelectedAgencyId(String(byId.id));
      setShalomSuggestedAgencyLabel(byId.label);
      return;
    }

    // 1b. Coincidencia por hint de agencia / dirección libre SOLO si resuelve a exactamente 1 sede única.
    const hintText = extractShalomAgencySearchHint(
      order?.customerAddress || shipment.destinationAddress || shipment.destination,
      order?.customerDistrict || shipment.destinationDistrict,
      shipment.shalomAgencyHint,
    );
    const hintMatches = hintText
      ? findMatchingShalomAgencies(SHALOM_DEST_AGENCIES, hintText, 2)
      : [];
    if (hintMatches.length === 1) {
      const uniqueMatch = hintMatches[0];
      if (!shalomSelectedAgencyId) setShalomSelectedAgencyId(String(uniqueMatch.id));
      setShalomSuggestedAgencyLabel(uniqueMatch.label);
      return;
    }

    setShalomSuggestedAgencyLabel(null);
  }, [shipment, order?.customerAddress, order?.customerDistrict, flowDialog, shalomSelectedAgencyId]);

  // T22 — el toast de éxito se quita SOLO a los ~4 s («mostralo unos
  // instantes y luego quítalo»); el de FALLO se queda ~15 s: hay tiempo de
  // leer el motivo real del portal y usar su respaldo sin buscarlo otra vez.
  // Jamás se apila dentro de la tarjeta.
  useEffect(() => {
    if (!sessionToast) return;
    const ttlMs = sessionToast.ok ? 4000 : 15000;
    const timer = window.setTimeout(() => setSessionToast(null), ttlMs);
    return () => window.clearTimeout(timer);
  }, [sessionToast]);

  // El botón «Importar sesión Shalom» corre la captura directa (sin modal):
  // el resultado se refleja como toast fugaz y actualiza el estado de la
  // tarjeta de seguimiento.
  useEffect(() => {
    if (!shalomAutoResult) return;
    setSessionToast({
      ok: shalomAutoResult.ok,
      message: shalomAutoResult.message,
      ...(shalomAutoResult.suggestion ? { suggestion: shalomAutoResult.suggestion } : {}),
    });
    if (shalomAutoResult.ok) {
      setShalomSession({ importedAt: new Date().toISOString(), valid: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shalomAutoResult]);

  // Estado de la sesión Shalom (importación manual): consulta NO bloqueante —
  // el endpoint sondea el portal y puede tardar; el panel no espera a él.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch('/api/shipping/couriers/session', { credentials: 'include' });
        if (!res.ok) return;
        const data = await res.json();
        if (alive) setShalomSession(data?.shalom?.manualSession ?? null);
      } catch {
        // Sin red: el estado queda «sin consultar» (honesto)
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // S11 — detección automática de guía expirada o documento no disponible al
  // cargar la vista y tras cambiar la guía (sin abrir manualmente el PDF).
  useEffect(() => {
    let alive = true;
    const orderNumber = order?.orderNumber;
    const guide = String(order?.shippingGuideNumber ?? '').trim();
    if (!order || isOperationalPickup(order.documentTypeId, order.deliveryMode) || !orderNumber || !guide) {
      setCourierDocStatus(null);
      return;
    }
    setCourierDocStatus(null);
    void fetchCourierDocumentStatus(orderNumber, (url, init) => fetch(url, init)).then((st) => {
      if (alive) {
        setCourierDocStatus(st);
        if (st?.available) {
          setCourierDocError(null);
        }
      }
    });
    return () => {
      alive = false;
    };
  }, [order?.orderNumber, order?.shippingGuideNumber, order?.documentTypeId]);

  // Seguimiento REAL del envío (T19/T22): solo DESPACHADO y con guía emitida se
  // consulta a la courier. Sin datos (o sin elegibilidad) `tracking` queda en
  // null y la tarjeta «Seguimiento del envío» muestra su estado vacío honesto
  // — la tarjeta NUNCA se oculta.
  useEffect(() => {
    let alive = true;
    const o = order;
    const eligible = Boolean(
      o && !isOperationalPickup(o.documentTypeId, o.deliveryMode) && o.shippingGuideNumber && o.shippingFlowState === 'DISPATCHED',
    );
    if (!eligible) {
      setTracking(null);
      setTrackingMeta(null);
      return;
    }
    (async () => {
      try {
        const res = await fetch(
          `/api/shipping/shipments/${encodeURIComponent(o!.orderNumber)}/tracking`,
          { credentials: 'include' },
        );
        if (!res.ok) {
          if (alive) {
            setTracking(null);
            setTrackingMeta(null);
          }
          return;
        }
        const data = await res.json();
        if (alive) {
          setTrackingMeta({
            reason: data?.reason ?? null,
            source: data?.source ?? null,
            syncedAt: data?.syncedAt ?? null,
            trackingUrl: data?.trackingUrl ?? null,
          });
          setTracking(data?.available ? (data as TrackingData) : null);
        }
      } catch {
        if (alive) {
          setTracking(null);
          setTrackingMeta(null);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [order]);


  const closeHist = () => {
    setHistOpen(false);
    histTriggerRef.current?.focus();
  };


  const closeMsg = () => {
    setMsgOpen(false);
    msgTriggerRef.current?.focus();
  };

  const closeRotulo = () => {
    setRotuloOpen(false);
    rotuloTriggerRef.current?.focus();
  };

  // S7 — correlativo REAL del comprobante (serialNumber de BSale). El API puede
  // devolver «Doc #<id>» como relleno cuando no hay serialNumber: eso es un ID
  // interno, no un correlativo de negocio, así que nunca se muestra.
  const readRealCorrelative = (data: any): string | null => {
    const candidates = [data?.raw?.serialNumber, data?.serialNumber];
    for (const c of candidates) {
      const v = typeof c === 'string' ? c.trim() : '';
      if (v && !/^Doc\s*#/i.test(v)) return v;
    }
    return null;
  };

  // S7 — carga el correlativo al abrir el detalle (sin esperar al clic).
  const [bsaleCorrelativeLoaded, setBsaleCorrelativeLoaded] = useState(false);
  useEffect(() => {
    const docId = order?.bsaleDocumentId;
    setBsaleCorrelative(null);
    setBsaleCorrelativeLoaded(false);
    if (!docId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/sales/orders/${docId}/document`, { credentials: 'include' });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled) setBsaleCorrelative(readRealCorrelative(data));
      } catch {
        // Sin respuesta: se muestra el texto honesto de sin correlativo
      } finally {
        if (!cancelled) setBsaleCorrelativeLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order?.bsaleDocumentId]);

  // F1 — consulta el comprobante real en BSale y abre su PDF en pestaña nueva.
  // Se abre la pestaña síncronamente dentro del clic (antes del await fetch)
  // para que Chrome/Firefox no la bloqueen como popup no solicitado.
  const openBsale = async () => {
    if (!order?.bsaleDocumentId || bsaleLoading) return;
    setBsaleError(null);
    setBsalePdfUrl(null);
    setBsaleLoading(true);
    const popup = window.open('about:blank', '_blank');
    try {
      const res = await fetch(`/api/sales/orders/${order.bsaleDocumentId}/document`, {
        credentials: 'include',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setBsaleCorrelative(readRealCorrelative(data));
      setBsaleCorrelativeLoaded(true);
      const pdfUrl = data?.urlPdf || data?.urlPublicView || null;
      if (pdfUrl) {
        setBsalePdfUrl(pdfUrl);
        if (popup && !popup.closed) {
          popup.opener = null;
          popup.location.replace(pdfUrl);
        } else {
          setBsaleError('Tu navegador bloqueó la apertura automática. Usa el enlace directo abajo.');
        }
      } else {
        if (popup && !popup.closed) popup.close();
        setBsaleError('No se pudo abrir el comprobante: BSale no devolvió un PDF para esta venta.');
      }
    } catch {
      if (popup && !popup.closed) popup.close();
      setBsaleError('No se pudo abrir el comprobante: sin respuesta de BSale. Intenta de nuevo.');
    } finally {
      setBsaleLoading(false);
    }
  };

  // Abre el documento real del despacho BSale (DC01), no la guía del courier.
  const openDispatchDocument = async () => {
    if (!order?.id || !order.shippingDispatchSerial || dispatchDocumentLoading) return;
    setDispatchDocumentError(null);
    setDispatchDocumentUrl(null);
    setDispatchDocumentLoading(true);
    const popup = window.open('about:blank', '_blank');
    try {
      const res = await fetch(`/api/sales/orders/${encodeURIComponent(order.id)}/dispatch-document`, {
        credentials: 'include',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
      const url = data?.urlPdf || data?.urlPublicView || null;
      if (!url) throw new Error('BSale no devolvió un enlace para este despacho.');
      setDispatchDocumentUrl(url);
      if (popup && !popup.closed) {
        popup.opener = null;
        popup.location.replace(url);
      } else {
        setDispatchDocumentError('Tu navegador bloqueó la apertura. Usa el enlace directo abajo.');
      }
    } catch (err: any) {
      if (popup && !popup.closed) popup.close();
      setDispatchDocumentError(String(err?.message || 'No se pudo abrir el despacho.'));
    } finally {
      setDispatchDocumentLoading(false);
    }
  };

  const openSwapModal = async () => {
    setSwapError(null);
    setSwapNotice(null);
    setSwapSelections({});
    setSwapRemovedLines({});
    setConfirmSwapRemoveLine(null);
    const firstProductLine = (order?.lines || []).find((l) => !l.isShippingService && l.id);
    setSwapActiveLineId(firstProductLine?.id || null);
    setSwapReason('');
    setSwapModalOpen(true);
    if (swapCatalog.length === 0) {
      try {
        const res = await fetch('/api/inventory/snapshots', { credentials: 'include' });
        if (res.ok) {
          const data = await res.json();
          const items = (data?.items || []).filter((i: any) => Number(i.bsaleVariantId) > 0);
          setSwapCatalog(items);
        }
      } catch {
        // Fallback silencioso: el modal avisará si no se pudo cargar el catálogo
      }
    }
  };

  const submitVariantSwap = async () => {
    if (!order || swapBusy) return;
    setSwapError(null);
    const isReissue = Boolean(order.bsaleDocumentId);
    const productLines = (order.lines || []).filter((l) => !l.isShippingService);
    const removedLines = !isReissue
      ? productLines.filter((l) => l.id && Boolean(swapRemovedLines[l.id]))
      : [];
    const remainingProductLines = productLines.filter(
      (l) => !l.id || !swapRemovedLines[l.id],
    );
    const replacements = productLines
      .filter((l) => l.id && swapSelections[l.id] && !swapRemovedLines[l.id])
      .map((l) => ({
        lineId: l.id as string,
        newShopifyVariantId: swapSelections[l.id as string],
      }));

    if (isReissue) {
      if (!swapReason.trim()) {
        setSwapError('Indica el motivo del cambio/anulación (viaja al comentario de BSale).');
        return;
      }
    } else if (removedLines.length > 0) {
      if (remainingProductLines.length === 0) {
        setSwapError(
          'No puedes eliminar todas las prendas del pedido. Si no queda stock, anula/cancela el pedido desde Revisión Manual.',
        );
        return;
      }
    } else if (replacements.length === 0) {
      setSwapError('Selecciona al menos una prenda/talla de reemplazo o elimina un producto sin stock.');
      return;
    }

    setSwapBusy(true);
    let reissueNotice: string | null = null;
    let reissueFailure: string | null = null;
    try {
      if (!isReissue && !order.shopifyOrderId) {
        throw new Error('Esta venta proviene directamente de BSale y no tiene orden en Shopify.');
      }
      const orderIdentifier = order.shopifyOrderId || order.salesId || order.orderNumber;
      if (!orderIdentifier) {
        throw new Error('El pedido no tiene un identificador usable para esta operación.');
      }

      if (!isReissue && replacements.length > 0) {
        const resReplace = await fetch(
          `/api/sales/orders/${encodeURIComponent(order.shopifyOrderId || order.salesId || order.orderNumber || order.id)}/resolve-review`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({
              resolution: 'replace_variant',
              note: swapReason.trim() || undefined,
              replacements,
            }),
          },
        );
        const replaceData = await resReplace.json().catch(() => ({}));
        if (!resReplace.ok) {
          throw new Error(replaceData?.message || `HTTP ${resReplace.status}`);
        }
      }

      if (!isReissue && removedLines.length > 0) {
        const removedSum = removedLines.reduce((acc, l) => {
          const unit = Number(l.unitPricePen ?? l.shopifyUnitPricePen ?? 0);
          return acc + (Number.isFinite(unit) ? unit * l.quantity : 0);
        }, 0);
        const recalculatedTotalPen = Math.max(
          0,
          Number(((Number(order.grossTotalPen) || 0) - removedSum).toFixed(2)),
        ).toFixed(2);
        const itemsText = removedLines
          .map((l) => {
            const label = l.productName
              ? `${l.productName}${l.size ? ` (${l.size})` : ''}`
              : `Variante ${l.shopifyVariantId}`;
            return `${label} x${l.quantity}`;
          })
          .join(', ');
        const extra = swapReason.trim();
        const bsaleComment =
          `Eliminado por falta de stock: ${itemsText}. Nuevo total: S/ ${recalculatedTotalPen}.` +
          (extra ? ` Motivo: ${extra}` : '');

        const resRemove = await fetch(
          `/api/sales/orders/${encodeURIComponent(order.shopifyOrderId || order.salesId || order.orderNumber || order.id)}/resolve-review`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({
              action: 'remove_lines_and_emit',
              resolution: 'remove_lines_and_emit',
              removedLineIds: removedLines.map((l) => l.id as string),
              recalculatedTotalPen,
              bsaleComment,
              note: extra || bsaleComment,
            }),
          },
        );
        const removeData = await resRemove.json().catch(() => ({}));
        if (!resRemove.ok) {
          throw new Error(removeData?.message || `HTTP ${resRemove.status}`);
        }
      } else if (isReissue) {
        const res = await fetch(
          `/api/sales/orders/${encodeURIComponent(orderIdentifier)}/reissue-after-void`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({
              reason: swapReason.trim(),
              replacements,
            }),
          },
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.message || `HTTP ${res.status}`);
        }
        const outcome = data?.orderOutcome;
        if (outcome?.outcome === 'EMITTED' && outcome?.bsaleDocumentId) {
          const serial = String(outcome.bsaleSerialNumber ?? '').trim();
          const ref = serial
            ? `${serial} (Doc #${outcome.bsaleDocumentId})`
            : `#${outcome.bsaleDocumentId}`;
          reissueNotice = `${order.orderNumber} re-emitida en BSale: comprobante ${ref} registrado.`;
        } else {
          const detail =
            outcome?.error || outcome?.outcome || 'la emisión no devolvió un resultado para este pedido';
          reissueFailure = `${order.orderNumber}: no se confirmó un comprobante nuevo en BSale (${detail}). Revisa el estado antes de reintentar.`;
        }
      }

      if (reissueFailure) {
        // Keep the existing modal open: rotation may have happened, but the
        // immediate emission did not confirm a replacement document.
        setSwapError(reissueFailure);
        await refreshData();
        return;
      }

      setSwapModalOpen(false);
      setSwapNotice(
        isReissue
          ? reissueNotice
          : removedLines.length > 0
            ? `${order.orderNumber} actualizada: producto(s) eliminado(s), total recalculado y lista para emitir a BSale.`
            : `Cambio de talla/prenda guardado en ${order.orderNumber} (observación lista para BSale).`,
      );
      await refreshData();
    } catch (err: any) {
      setSwapError(err?.message || 'No se pudo guardar el cambio.');
    } finally {
      setSwapBusy(false);
    }
  };

  // F4 — documento REAL de la courier (PDF): la API resuelve el rótulo/ticket
  // de la guía emitida y devuelve sus bytes (nunca un PDF inventado). Sin guía
  // emitida no hay documento: el botón queda deshabilitado con su motivo.
  const openCourierDocument = () => {
    setCourierDocError(null);
    if (!order?.shippingGuideNumber) return;
    const expired = deriveExpiredGuideNotice(courierDocStatus, order.shippingGuideNumber);
    if (expired) {
      // T37 — un pedido ya cerrado jamás sugiere «Volver a generar guía».
      setCourierDocError(
        isGuideRegenerationBlocked(order)
          ? expired.message
          : `${expired.message} Usa «${expired.ctaLabel}» para emitir una guía nueva.`,
      );
      return;
    }
    const url = `/api/shipping/shipments/${encodeURIComponent(order.orderNumber)}/courier-document`;
    const win = window.open(url, '_blank', 'noopener,noreferrer');
    if (!win) {
      setCourierDocError(
        'No se pudo abrir el documento: el navegador bloqueó la ventana nueva.',
      );
    }
  };

  // F2 — rótulo 4×6: vista previa en modal centrado (sin ventana nueva).
  // La guía aún no se emite → el rótulo muestra «Guía: pendiente» con datos reales.
  const openRotulo = () => {
    setRotuloOpen(true);
  };

  // F3 — copiar el mensaje al portapapeles (Clipboard API con fallback execCommand)
  const copyMessage = async () => {
    if (!order || !shipment) return;
    // MISMA resolución de courier que la ficha (elección en pantalla →
    // courier persistida → preselección): el texto copiado jamás nombra a
    // otra courier que la que se ve en pantalla.
    const persisted: CarrierChoice | null =
      order.shippingCarrier === 'shalom' || order.shippingCarrier === 'olva'
        ? order.shippingCarrier
        : null;
    const carrier: string =
      isOperationalPickup(order.documentTypeId, order.deliveryMode)
        ? 'recojo'
        : courierChoice ?? persisted ?? preselectedCarrier(order, shipment);
    const message = composeClientMessage(
      {
        ...order,
        shippingSecurityCode: order.shippingSecurityCode || shipment.securityCode || null,
        deliveryMode: order.deliveryMode || shipment.deliveryMode || null,
        deliveryBranchName: order.deliveryBranchName || shipment.deliveryBranchName || null,
      },
      carrier,
      shipment.destination,
    );
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(message);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      // Fallback: textarea + execCommand (contextos sin Clipboard API)
      const ta = document.createElement('textarea');
      ta.value = message;
      ta.setAttribute('readonly', 'true');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
      document.body.removeChild(ta);
    }
    setMsgCopied(copied);
    if (copied) window.setTimeout(() => setMsgCopied(false), 2500);
  };

  const submitObservation = async () => {
    const trimmed = obsText.trim();
    if (!trimmed || obsSaving || !order) return;
    setObsSaving(true);
    setObsError(null);
    try {
      const res = await fetch(`/api/sales/orders/${order.id}/observations`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: trimmed }),
      });
      if (!res.ok) {
        setObsError('No se pudo guardar la observación. Intenta de nuevo.');
        return;
      }
      const created: ObservationItem = await res.json();
      setObservations((prev) => [created, ...prev]);
      setObsText('');
      // Refresca también el historial con la nueva entrada auditada
      const histRes = await fetch(`/api/sales/orders/${order.id}/history`, {
        credentials: 'include',
      });
      if (histRes.ok) {
        const histData = await histRes.json();
        if (Array.isArray(histData)) setHistItems(histData);
      }
    } catch {
      setObsError('Sin conexión con la API: no se guardó la observación.');
    } finally {
      setObsSaving(false);
    }
  };

  /**
   * Eliminar una observación — DELETE /api/sales/orders/:orderId/observations/:obsId.
   * Borrado optimista: si el endpoint falla (p. ej. 404 mientras no esté desplegado),
   * se restaura la observación y se muestra un error honesto (nunca se finge el borrado).
   */
  const deleteObservation = async (obsId: string) => {
    if (!order) return;
    const snapshot = observations;
    setObservations((prev) => prev.filter((o) => o.id !== obsId));
    setObsDeleteError(null);
    try {
      const res = await fetch(`/api/sales/orders/${order.id}/observations/${obsId}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch {
      setObservations(snapshot);
      setObsDeleteError('No se pudo eliminar la observación. Intenta de nuevo.');
    }
  };

  /**
   * HU-009 CA-1 — Leer las notas/comentarios escritos EN BSale
   * (POST /api/sales/orders/:orderId/observations/from-bsale).
   * Importación auditada y silenciosa por defecto en la carga de la vista
   * (`{ silent: true }`: sin banner de éxito); si BSale no responde, el
   * backend responde 502 «No se pudo leer BSale ahora» y aquí se muestra tal
   * cual (estado de hueco honesto — nunca se pinta nada leído antes como
   * nuevo) sin bloquear la vista. El refresco manual (icono) sí muestra
   * resultado.
   */
  const readBsaleNotes = async (opts?: { silent?: boolean }) => {
    const silent = Boolean(opts?.silent);
    if (!order || bsaleNotesBusy) return;
    setBsaleNotesBusy(true);
    setBsaleNotesError(null);
    if (!silent) setBsaleNotesResult(null);
    try {
      const res = await fetch(`/api/sales/orders/${order.id}/observations/from-bsale`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setBsaleNotesError(
          data?.message || 'No se pudo leer BSale ahora. Intenta de nuevo en unos minutos.',
        );
        return;
      }
      const importedCount = Array.isArray(data?.imported) ? data.imported.length : 0;
      // Éxito visible SOLO en el refresco manual: la pull automática de la
      // carga es silenciosa (sin banner, sin toast, sin teatro de spinner).
      if (!silent) {
        setBsaleNotesResult(
          importedCount > 0
            ? `${importedCount} nota(s) leída(s) de BSale guardadas en este pedido.`
            : 'Sin notas nuevas en BSale: todo lo leído ya estaba en FUSE.',
        );
      }
      // Refresca observaciones + historial reales (la importación quedó auditada)
      const [obsRes, histRes] = await Promise.all([
        fetch(`/api/sales/orders/${order.id}/observations`, { credentials: 'include' }),
        fetch(`/api/sales/orders/${order.id}/history`, { credentials: 'include' }),
      ]);
      if (obsRes.ok) {
        const obsData = await obsRes.json();
        if (Array.isArray(obsData)) setObservations(obsData);
      }
      if (histRes.ok) {
        const histData = await histRes.json();
        if (Array.isArray(histData)) setHistItems(histData);
      }
    } catch {
      setBsaleNotesError('Sin conexión con la API: no se pudo leer BSale ahora.');
    } finally {
      setBsaleNotesBusy(false);
    }
  };

  // HU-009 CA-1 — importación AUTOMÁTICA al cargar la vista del pedido: UNA
  // pull silenciosa por pedido (sin toast, sin diálogo, sin spinner y SIN
  // polling). El guard por id del pedido evita duplicados (recarga /
  // StrictMode); si BSale falla queda solo la nota honesta «No se pudo leer
  // BSale ahora» — nunca bloquea la vista.
  const bsaleAutoImportedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!order?.id) return;
    if (bsaleAutoImportedRef.current === order.id) return;
    bsaleAutoImportedRef.current = order.id;
    void readBsaleNotes({ silent: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order?.id]);

  useEffect(() => {
    setEvidenceUploaded([]);
    setEvidencePendingFiles([]);
    setEvidenceError(null);
    setEvidencePreviews((prev) => {
      prev.forEach((p) => URL.revokeObjectURL(p.url));
      return [];
    });
    if (!order?.orderNumber) return;
    let alive = true;
    void listOrderEvidence(order.orderNumber).then((items) => {
      if (alive && items.length > 0) {
        setEvidenceUploaded(items);
      }
    });
    return () => {
      alive = false;
    };
  }, [order?.id, order?.orderNumber]);

  // F5 hallazgo #2 — tarifa Shalom desde el BACKEND (POST /api/shipping/quote
  // → domain/courier-tariffs): el navegador solo envía courier/bulto/zona y
  // muestra el valor que la API devuelve (mismos números de siempre).
  //
  // T48/A1 — este efecto vive ANTES de los guards de render, pero su callback
  // lee `envioCarrier`/`effectiveZona`/`effectiveBulto`, consts declaradas
  // DESPUÉS de `if (notFound)`/`if (!order)`: sin este guard, un render que
  // retorna temprano deja el closure apuntando a un binding en TDZ y, cuando
  // cambian las deps (refreshData / sondeo de 3 s), el callback lanza
  // `ReferenceError: Cannot access 'envioCarrier' before initialization`.
  // `notFound` es useState declarado ANTES de los guards: es TDZ-safe aquí y
  // va en las deps para que el guard se re-evalúe cuando el estado cambie.
  useEffect(() => {
    if (!order || notFound || isOperationalPickup(order.documentTypeId, order.deliveryMode)) return;
    if (envioCarrier !== 'shalom') {
      setShalomTariffPen(null);
      setShalomQuoteLoading(false);
      return;
    }
    let cancelled = false;
    setShalomQuoteLoading(true);
    fetch('/api/shipping/quote', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ carrier: 'shalom', bulto: effectiveBulto, zona: effectiveZona }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return;
        const tariff = String(data?.tariffPen ?? '').trim();
        setShalomTariffPen(tariff || null);
      })
      .catch(() => {
        if (!cancelled) setShalomTariffPen(null);
      })
      .finally(() => {
        if (!cancelled) setShalomQuoteLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order, notFound, courierChoice, shipment, zonaChoice, bultoChoice]);

  const salesReturnPath = resolveSalesReturnPath(
    new URLSearchParams(window.location.search).get('returnTo'),
  );

  const cronRemainingSeconds = resolveCronRemainingSeconds(
    cronStatus?.payload,
    cronStatus?.fetchedAtMs ?? cronNowMs,
    cronNowMs,
  );
  const cronCountdownText =
    cronRemainingSeconds !== null ? formatCountdownMmSs(cronRemainingSeconds) : null;

  const shellHeader = (subtitle?: string, titleOverride?: string) => (
    <Topbar title={titleOverride || 'Registro de Ventas'} subtitle={subtitle}>
      {cronCountdownText ? (
        <span
          data-testid="bsale-cron-countdown"
          title="Próxima sincronización automática con BSale"
          className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-mono font-semibold text-emerald-800 whitespace-nowrap"
        >
          <Clock className="w-3 h-3 text-emerald-700 shrink-0" aria-hidden="true" />
          <span>Sync BSale en {cronCountdownText}</span>
        </span>
      ) : null}
      <button
        onClick={() => router.push(salesReturnPath)}
        className="inline-flex items-center justify-center gap-1.5 rounded-md transition active:scale-[0.99] select-none hover:bg-neutral-50 border shadow-2xs min-h-[40px] sm:min-h-0 h-auto sm:h-7 px-2.5 text-xs sm:text-[11px] bg-white border-neutral-200 text-neutral-700 font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
      >
        <span>← Volver</span><span className="hidden sm:inline"> a Registro de Ventas</span>
      </button>
    </Topbar>
  );

  if (notFound) {
    return (
      <>
        {shellHeader('Pedido no encontrado')}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          <p className="text-sm text-op-muted">No se encontró el pedido solicitado.</p>
          <button
            onClick={() => router.push(salesReturnPath)}
            className="mt-4 underline text-op-info min-h-[44px] flex items-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
          >
            ← Volver a Registro de Ventas
          </button>
        </div>
      </>
    );
  }

  if (!order) {
    return (
      <>
        {shellHeader('Cargando detalle…')}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          <p className="text-sm text-op-muted motion-safe:animate-pulse">
            Cargando detalle del pedido…
          </p>
        </div>
      </>
    );
  }

  // S3 — detect a document number OR document type change that requires voiding +
  // re-emitting the already-issued BSale document (BSale never updates the
  // document number or isForeigner/companyOrPerson flags of an issued document).
  const editNormalized = validateCustomerEditForm(editForm).normalized;
  const currentOrderDocType =
    normalizeCustomerDocumentType(order.customerDocumentType) ||
    inferCustomerDocumentType(order.customerDocumentNumber || order.customerDniRuc);
  const editNextDocType =
    normalizeCustomerDocumentType(editNormalized.customerDocumentType) ||
    inferCustomerDocumentType(editNormalized.customerDniRuc);
  const editDocTypeChanged = Boolean(
    editNextDocType && currentOrderDocType !== editNextDocType,
  );
  const editDniChanged =
    String(editNormalized.customerDniRuc ?? '') !== String(order.customerDniRuc ?? '') ||
    editDocTypeChanged;
  const editNameChanged =
    String(editNormalized.customerName ?? '') !== String(order.customerName ?? '');
  const editDocFlowBlocked =
    order.shippingFlowState === 'DISPATCHED' || order.shippingFlowState === 'DELIVERED_STORE';
  const editDocRequiresVoid = editDniChanged && Boolean(order.bsaleDocumentId);
  const editConfirmDisabled =
    editDocRequiresVoid && (editDocFlowBlocked || !changeDocReason.trim());

  const isRecojo = isOperationalPickup(order.documentTypeId, order.deliveryMode);
  const isSwitchedToPickup =
    isRecojo && !isPickupDocumentType(order.documentTypeId);
  const isSwitchedToShipping =
    !isRecojo && isPickupDocumentType(order.documentTypeId);
  const products = (order.lines || []).filter((l) => !l.isShippingService);

  // T17 — contrato de la tarjeta «Guía · PIN de recojo»:
  //   · guía real persistida → se MUESTRA (nunca se oculta un dato real);
  //   · sin guía → estados pendientes honestos (cero datos simulados);
  //   · PIN solo si la courier lo devolvió (shipping_security_code real);
  //   · OLVA (envío a domicilio) → NO EXISTE PIN: la tarjeta no pinta ningún
  //     badge ni mención de PIN (título «Guía de la courier»).
  const hasRealGuide = Boolean(order.shippingGuideNumber);
  const isBsaleVoided = isBsaleVoidedOrder(order);
  const realPin = String(order.shippingSecurityCode || '').trim();
  const realShalomClave = String(
    order.shippingShalomClave ??
      order.shalomClave ??
      shipment?.shalomClave ??
      shalomClaveOverrides[order.orderNumber] ??
      '',
  ).trim();
  const channelDisplay = detectChannelBrand(order);
  const bsaleRedesDisplay = resolveBsaleRedesDisplay(order);
  const isBsaleRedesOrder =
    String(order.source ?? '').trim().toUpperCase() === 'BSALE' &&
    String(order.channel ?? '').trim().toUpperCase() === 'REDES';
  const paymentStatus = deriveOrderPaymentStatus(order);
  const displayPhone = String(order.customerPhone || shipment?.customerPhone || '').trim();
  const displayAddress = String(order.customerAddress || shipment?.destinationAddress || '').trim();
  const displayDistrict = String(order.customerDistrict || shipment?.destinationDistrict || '').trim();
  const displayProvince = String(order.customerProvince || shipment?.destinationProvince || '').trim();
  const shalomAddressHint = extractShalomAgencySearchHint(
    displayAddress || shipment?.destination,
    displayDistrict,
    shipment?.shalomAgencyHint,
  );
  const shalomHintMatches = shalomAddressHint
    ? findMatchingShalomAgencies(SHALOM_DEST_AGENCIES, shalomAddressHint, 3)
    : [];

  // Fase de la courier (4 «Documento de la courier» / 5 «PIN»): el respaldo
  // «Registrar guía manual» solo existe AHÍ y mientras no haya guía — nunca
  // en la fase 1, nunca en recojo y nunca con guía ya emitida.
  const inGuidePhase =
    !isRecojo &&
    (order.shippingFlowState === 'QUOTE_CONFIRMED' || order.shippingFlowState === 'PREPARED');
  const canRegisterGuide = !isBsaleVoided && inGuidePhase && !hasRealGuide;
  const registerReason = hasRealGuide
    ? `ya existe la guía ${order.shippingGuideNumber}`
    : isRecojo
      ? 'Recojo en tienda: no lleva guía de courier'
      : inGuidePhase
        ? ''
        : 'Solo en la fase de la courier: primero confirma la cotización';

  // Courier ELEGIDA: la elección del usuario → la courier ya confirmada en el
  // pedido → la preselección real de Shopify. Toda la ficha y la cotización
  // siguen a ESTE courier (fix: jamás datos de otro courier en pantalla).
  const persistedCarrier: CarrierChoice | null =
    order.shippingCarrier === 'shalom' || order.shippingCarrier === 'olva'
      ? order.shippingCarrier
      : null;
  const envioCarrier: CarrierChoice =
    courierChoice ?? persistedCarrier ?? preselectedCarrier(order, shipment);
  const displayCarrier: 'recojo' | 'shalom' | 'olva' = isRecojo ? 'recojo' : envioCarrier;
  const formattedGuideNumber = hasRealGuide
    ? displayCarrier === 'olva'
      ? formatOlvaGuideNumber(order.shippingGuideNumber)
      : String(order.shippingGuideNumber || '').trim()
    : '';
  // Rótulo: el código de barras imprime la guía REAL normalizada cuando existe
  const rotuloBarcodeValue = hasRealGuide ? formattedGuideNumber : order.orderNumber;
  // S8/S13 — pasos canónicos (transiciones reales del servidor): Recojo = 3
  // pasos; Envío = 4 pasos compartidos por Shalom y Olva (el detalle del paso 2
  // menciona el PIN solo para Shalom).
  const flow: readonly FlowStep[] = getFlowSteps(
    isRecojo ? 'recojo' : 'envio',
    displayCarrier,
  );
  const phase = derivePhase(order, shipment, displayCarrier);
  // Venta emitida directamente en BSale (sin flujo FUSE): solo documentos
  // de mostrador que NO son envío (45/50) ni recojo (49/51). Doc 45 (VENTA ENVIO)
  // y doc 51 (RT LN) SIEMPRE entran al flujo operativo de FUSE (S36-VIEW).
  const isBsaleOnlyNoFlow = isBsaleNoFlowOrder(order);
  // Venta en Tienda (mostrador): sin flujo ni CTA de despacho (S17).
  const isDirectStore = isDirectStoreSale(order);
  // T37 — un pedido ya cerrado (phase.done / DISPATCHED / DELIVERED_STORE /
  // con despacho BSale DC01) NUNCA ofrece «Volver a generar guía».
  const guideRegenerationBlocked = isGuideRegenerationBlocked(order, phase.done);
  const expiredGuideNotice =
    hasRealGuide && !guideRegenerationBlocked
      ? deriveExpiredGuideNotice(courierDocStatus, order.shippingGuideNumber)
      : null;
  const canEmitWithSelectedCarrier =
    envioCarrier === 'olva' || Boolean(shalomSession?.valid);
  const courierShort = envioCarrier === 'olva' ? 'Olva' : 'Shalom';
  const emitGuideConfirmTitle = expiredGuideNotice
    ? `Volver a generar guía con ${courierShort}`
    : `Emitir guía con ${courierShort}`;
  const emitGuideConfirmOkLabel = expiredGuideNotice
    ? `Volver a generar guía`
    : `Emitir guía con ${courierShort}`;
  const emitGuideConfirmCopy: React.ReactNode = expiredGuideNotice ? (
    <>
      El documento de la guía <strong>{expiredGuideNotice.guideNumber || order.shippingGuideNumber}</strong>{' '}
      ya no está disponible. Se emitirá una nueva guía real de{' '}
      <strong>{carrierLabel(envioCarrier)}</strong> para el pedido{' '}
      <strong>{order.orderNumber}</strong>, quedando registrada con tu nombre y hora. ¿Confirmar?
    </>
  ) : (
    <>
      Se emitirá la guía real de <strong>{carrierLabel(envioCarrier)}</strong> para el pedido{' '}
      <strong>{order.orderNumber}</strong> con el flete pagado por la tienda. Quedará registrada
      con tu nombre y hora, y el pedido pasará al alistado
      {envioCarrier === 'shalom' ? ' (incluyendo el código y la clave de recojo)' : ''}. ¿Confirmar?
    </>
  );
  // Superficie PIN Shalom: SOLO Shalom. Olva Domicilio y Recojo en tienda nunca llevan PIN.
  const showPinSurface = displayCarrier === 'shalom';
  const selectedOlvaOffice =
    olvaSelectedOfficeId
      ? olvaOffices.find((o) => o.officeId === olvaSelectedOfficeId) ?? null
      : null;
  const isOlvaAgencyMode =
    displayCarrier === 'olva' &&
    (order.deliveryMode === 'courier_branch' || shipment?.deliveryMode === 'courier_branch');
  const olvaAgencyName = String(
    order.deliveryBranchName ||
      shipment?.deliveryBranchName ||
      selectedOlvaOffice?.name ||
      '',
  ).trim();
  const olvaAgencyAddress = String(
    order.deliveryBranchAddress ||
      shipment?.deliveryBranchAddress ||
      selectedOlvaOffice?.address ||
      '',
  ).trim();
  const rawOlvaPin = String(shipment?.securityCode || order.shippingSecurityCode || '').trim();
  const validOlvaPin = isOlvaAgencyMode && isValidOlvaPin(rawOlvaPin) ? rawOlvaPin : '';
  const olvaOfficeMissing =
    !isRecojo && envioCarrier === 'olva' && olvaDeliveryType === 'O' && !olvaSelectedOfficeId;
  // Cambio de prenda / re-emisión tras anulación en BSale: SOLO en fase inicial
  // (antes de alistar, cotizar/confirmar courier o generar guía).
  const canSwapOrReissue =
    // Todo pedido anulado puede reemitirse, haya nacido en Shopify o en BSale.
    (Boolean(order.shopifyOrderId) || isBsaleVoided) &&
    (order.bsaleDocumentId
      ? isBsaleVoided
      : !phase.done &&
        !hasRealGuide &&
        !order.shippingFlowState);
  const shalomDestAgency = shipment?.destinationAgencyId
    ? SHALOM_DEST_AGENCIES.find((a) => a.id === shipment.destinationAgencyId) ?? null
    : null;
  const resolvedDestinationProvince =
    shipment?.destinationProvince ||
    shipment?.deliveryBranchDepartment ||
    (shalomDestAgency
      ? shalomDestAgency.department.toUpperCase() === 'LIMA' &&
        shalomDestAgency.province &&
        shalomDestAgency.province.toUpperCase() !== 'LIMA'
        ? shalomDestAgency.province
        : shalomDestAgency.department
      : null);
  const effectiveZona: ZonaId = zonaChoice ?? preselectedZona(order, resolvedDestinationProvince);
  const bultoOptions =
    envioCarrier === 'olva' ? BULTOS.filter((b) => OLVA_BULTOS.includes(b.id)) : BULTOS;
  const effectiveBulto: BultoId = bultoOptions.some((b) => b.id === bultoChoice)
    ? bultoChoice
    : 'caja_xs';

  const quote: QuoteResult =
    envioCarrier === 'olva'
      ? olvaLiveAmountPen !== null
        ? { amount: `S/ ${olvaLiveAmountPen.toFixed(2)}` }
        : olvaQuoteLoading
          ? { amount: 'Cotizando…' }
          : olvaDeliveryType === 'O' && !olvaSelectedOfficeId
            ? { amount: 'Selecciona tienda / agente' }
            : !olvaSelectedUbigeoId
              ? { amount: 'Selecciona distrito' }
              : { amount: 'No disponible' }
      : shalomTariffPen !== null
        ? { amount: shalomTariffPen }
        : shalomQuoteLoading
          ? { amount: 'Cotizando…' }
          : { amount: 'No disponible' };

  // Ficha del envío: la cotización CONFIRMADA manda; sin confirmar se muestra
  // la vigente en pantalla. Siempre del courier elegido y de la calculadora
  // real (nada de campos derivados del envío con otro courier).
  const bultoLabel = (id: BultoId) => BULTOS.find((b) => b.id === id)?.label ?? '—';
  const fichaBultoId: BultoId = (order.quoteBulto as BultoId) || effectiveBulto;
  const fichaZona: ZonaId = (order.quoteZona as ZonaId) || effectiveZona;
  // T22 — el flete guardado puede venir como número crudo («22»): se muestra
  // como dinero peruano («S/ 22.00»); los rangos oficiales («S/ 13.00 – 16.00»)
  // se conservan tal cual. Sin dato guardado manda la tarifa vigente.
  const fichaFleteRaw = isRecojo ? 'S/ 0.00' : String(order.quoteTariffPen || quote.amount);
  const fichaFlete = /^S\//.test(fichaFleteRaw.trim())
    ? fichaFleteRaw
    : /^\d+(\.\d+)?$/.test(fichaFleteRaw.trim())
      ? `S/ ${Number(fichaFleteRaw.trim()).toFixed(2)}`
      : fichaFleteRaw;
  // T22 — el bulto guardado puede traer el id («caja_xs») o la etiqueta
  // («Caja XS»): se resuelve cualquiera de las dos. Sin cotización guardada
  // manda la vigente en pantalla; con un valor que la calculadora no conoce →
  // «Sin definir» honesto (nunca el «—» que se veía antes).
  const savedBulto = String(order.quoteBulto || '').trim();
  const olvaLimaCallaoOnly = shouldRestrictOlvaToLimaCallao({
    envioCarrier,
    effectiveBulto,
    shippingServiceVariantId: order.shippingServiceVariantId,
    fichaZona,
  });
  const scopedOlvaUbigeos = olvaLimaCallaoOnly
    ? olvaUbigeos.filter(isLimaOrCallaoMetroUbigeo)
    : olvaUbigeos;
  const olvaSelectedInScope = Boolean(
    olvaSelectedUbigeoId &&
      scopedOlvaUbigeos.some((u) => u.ubigeoId === olvaSelectedUbigeoId),
  );
  const effectiveOlvaUbigeoId = olvaSelectedInScope ? olvaSelectedUbigeoId : '';
  const savedBultoLabel = !savedBulto
    ? bultoLabel(fichaBultoId)
    : (BULTOS.find((b) => b.id === savedBulto) ??
        BULTOS.find((b) => b.label.toLowerCase() === savedBulto.toLowerCase()))?.label ??
      'Sin definir';
  const fichaBulto = isRecojo
    ? 'Recojo en Tienda FUSE'
    : `${savedBultoLabel} · ${fichaZona === 'lima' ? 'Lima / Callao' : 'Provincia'}`;
  const showEnvioControls = !isBsaleVoided && !isRecojo && !phase.done && !phase.held && !order.shippingFlowState;

  // F3 — mensaje honesto al cliente + enlace de WhatsApp SOLO con teléfono real
  const clientMessage = shipment
    ? composeClientMessage(
        {
          ...order,
          shippingSecurityCode: order.shippingSecurityCode || shipment.securityCode || null,
          deliveryMode: order.deliveryMode || shipment.deliveryMode || null,
          deliveryBranchName: order.deliveryBranchName || shipment.deliveryBranchName || null,
        },
        displayCarrier,
        shipment.destination,
      )
    : '';
  // T28 — el número sale SOLO de la orden (Shopify). Sin él → sin WhatsApp:
  // jamás se arma un enlace con un número derivado del DNI.
  const waRawDigits = displayPhone.replace(/\D/g, '');
  const waDigits = !waRawDigits
    ? ''
    : waRawDigits.startsWith('51') && waRawDigits.length >= 11
      ? waRawDigits
      : `51${waRawDigits}`;
  const hasWhatsApp = Boolean(clientMessage && waDigits);
  const waHref = hasWhatsApp
    ? `https://wa.me/${waDigits}?text=${encodeURIComponent(clientMessage)}`
    : '';

  const buildOlvaExtensionUrl = (): string => {
    const effectiveDelivery: 'D' | 'O' =
      order.deliveryMode === 'courier_branch' ? 'O' : olvaDeliveryType;
    const effectiveOfficeId =
      effectiveDelivery === 'O'
        ? String(olvaSelectedOfficeId || order.deliveryBranchId || '').trim()
        : '';
    const matchedOffice = effectiveOfficeId
      ? olvaOffices.find((o) => o.officeId === effectiveOfficeId) || null
      : null;
    const selectedUbigeoCode =
      (effectiveDelivery === 'O' ? matchedOffice?.ubigeoCode : '') ||
      olvaUbigeos.find((u) => u.ubigeoId === olvaSelectedUbigeoId)?.ubigeoCode ||
      '';
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const params = new URLSearchParams({
      fuseOrder: order.orderNumber,
      fuseUbigeo: selectedUbigeoCode,
      fusePkg: olvaPackageId,
      fuseDelivery: effectiveDelivery,
      fuseWhoPays: effectiveShippingPaymentMode === 'DESTINATION' ? 'DESTINATION' : 'ONLINE',
      fuseApi: origin,
    });
    if (effectiveOfficeId) {
      params.set('fuseOfficeId', effectiveOfficeId);
    }
    return `https://registrodeenvios.olvacourier.com/?${params.toString()}`;
  };

  // ---- Próxima acción (hero): botón real o deshabilitado con motivo visible ----
  let ctaLabel: string;
  let ctaEnabled = false;
  let ctaReason: string;
  let heroTitle: string;
  let heroDesc: string;
  // Confirmación SUCCESS previa a las acciones que avanzan de paso (artboard).
  // Solo se usa cuando la acción está habilitada; las deshabilitadas conservan
  // su motivo visible y NUNCA abren diálogo (nunca acciones falsas).
  let heroConfirmTitle = '';
  let heroConfirmCopy: React.ReactNode | null = null;
  let heroConfirmOkLabel = 'Confirmar';
  // Acción de flujo (T15) que abrirá su diálogo de confirmación al hacer clic.
  let flowAction: FlowActionKind | null = null;

  if (isBsaleVoided) {
    ctaLabel = 'Anulada · sin acciones operativas';
    ctaEnabled = false;
    ctaReason = 'El comprobante está anulado. Puedes modificar el pedido y emitir un comprobante nuevo desde esta vista.';
    flowAction = null;
    heroTitle = 'Venta anulada en BSale';
    heroDesc = 'El documento fiscal está anulado: el pedido no debe alistarse, cotizarse, emitir guía ni despacharse.';
  } else if (isBsaleOnlyNoFlow) {
    // La venta se emitió en BSale; FUSE solo la refleja. Sin flujo no hay
    // acciones operativas: ni alistado, ni cotización, ni guía, ni despacho.
    ctaLabel = 'Sin acciones en FUSE';
    ctaEnabled = false;
    ctaReason =
      'Venta emitida directamente en BSale: FUSE solo refleja el comprobante y no gestiona alistado, guía ni despacho.';
    flowAction = null;
    heroTitle = 'Documento BSale emitido';
    heroDesc = `Venta ${order.orderNumber} registrada en BSale. No tiene flujo de envío ni de recojo en FUSE, por eso no hay acciones operativas en esta vista.`;
  } else if (isDirectStore) {
    // Venta en Tienda (mostrador): se entrega al momento de la compra (S17).
    ctaLabel = 'Sin acciones en FUSE';
    ctaEnabled = false;
    ctaReason =
      'Venta en tienda: la entrega es directa en mostrador y no requiere cotización, guía ni despacho.';
    flowAction = null;
    heroTitle = 'Venta en Tienda';
    heroDesc = `Venta ${order.orderNumber} entregada en mostrador. FUSE no gestiona envío ni despacho para ventas en tienda.`;
  } else if (phase.done) {
    ctaLabel = 'Sin acciones pendientes';
    ctaReason = 'Este pedido ya completó su flujo: no quedan acciones pendientes.';
    heroTitle = 'Flujo completado';
    heroDesc = 'Entrega conforme registrada en FUSE Control. El pedido no requiere más acciones.';
  } else if (phase.held) {
    ctaLabel = 'Continuar con la fase';
    ctaReason = 'Retención preventiva activa: resuelve la revisión del pedido antes de continuar.';
    heroTitle = 'Retención preventiva activa';
    heroDesc = `Estado del envío: ${shipment?.statusLabel || 'RETENIDO'}. El pedido está bloqueado por revisión antes de avanzar de fase.`;
  } else if (!order.shippingFlowState) {
    if (isRecojo) {
      // Recojo en tienda no requiere cotización de flete: va directo a Alistar pedido.
      flowAction = 'prepare';
      ctaLabel = 'Alistar pedido';
      ctaEnabled = true;
      ctaReason = 'Registra el responsable del alistado: obligatorio antes de entregar en mostrador.';
      heroTitle = 'Alistar el pedido';
      heroDesc =
        'Confirma el nombre de quien alista el pedido para el retiro en mostrador; el sistema guarda nombre, fecha y hora.';
    } else {
      // T15 — fase 1 (envío): confirmar la cotización acordada con el cliente.
      flowAction = 'confirm-quote';
      ctaLabel = 'Confirmar cotización';
      ctaEnabled = !olvaOfficeMissing;
      ctaReason = olvaOfficeMissing
        ? 'Selecciona una tienda o agente Olva antes de confirmar la cotización.'
        : 'Confirma la tarifa acordada con el cliente; queda registrada con tu nombre y hora.';
      heroConfirmTitle = 'Confirmar cotización';
      heroConfirmOkLabel = 'Confirmar cotización';
      const bultoLabel = bultoOptions.find((b) => b.id === effectiveBulto)?.label ?? '—';
      const zonaLabel = effectiveZona === 'lima' ? 'Lima / Callao' : 'Provincia';
      const olvaModeSummary =
        envioCarrier === 'olva'
          ? olvaDeliveryType === 'O'
            ? ` · Olva Tienda / Agente${selectedOlvaOffice?.name ? ` (${selectedOlvaOffice.name})` : ''}`
            : ' · Olva Domicilio'
          : '';
      heroConfirmCopy = `Se confirmará la cotización de ${quote.amount} (${bultoLabel} · ${zonaLabel}${olvaModeSummary}) con ${carrierLabel(envioCarrier)} para el pedido ${order.orderNumber}, y quedará registrada con tu nombre y hora. ¿Confirmar?`;
      heroTitle = 'Cotizar y confirmar con el cliente';
      heroDesc = `Elige courier, bulto y zona con la tarifa oficial (tarifa actual: ${quote.amount}) y confirma el precio con el cliente.`;
    }
  } else if (order.shippingFlowState === 'QUOTE_CONFIRMED') {
    if (isRecojo || order.shippingGuideNumber) {
      // Alistado obligatorio antes de avanzar
      flowAction = 'prepare';
      ctaLabel = 'Alistar pedido';
      ctaEnabled = true;
      ctaReason = 'Registra el responsable del alistado: obligatorio antes de avanzar.';
      heroTitle = 'Alistar el pedido';
      heroDesc = isRecojo
        ? 'Confirma el nombre de quien alista el pedido para el retiro en mostrador; el sistema guarda nombre, fecha y hora.'
        : 'Confirma el nombre de quien alista el envío; el sistema guarda nombre, fecha y hora.';
    } else {
      // Fase 2 — «Emitir guía y documento de la courier»: la acción REAL de este
      // panel es emitir la guía con el courier elegido. El respaldo de la misma
      // fase es «Registrar guía manual» (por eso ese botón solo existe aquí).
      ctaLabel = `Emitir guía con ${courierShort}`;
      heroTitle = 'Emitir guía y documento de la courier';
      heroConfirmTitle = emitGuideConfirmTitle;
      heroConfirmOkLabel = emitGuideConfirmOkLabel;
      heroDesc =
        envioCarrier === 'olva'
          ? 'Emite la guía y documento de la courier aquí para pasar al alistado y al despacho. Si ya te la dieron por fuera, anótala con «Registrar guía manual».'
          : 'Emite la guía (y el PIN de recojo en agencia) aquí para pasar al alistado y al despacho. Si ya te la dieron por fuera, anótala con «Registrar guía manual».';
      if (canEmitWithSelectedCarrier) {
        flowAction = 'emit-guide';
        ctaEnabled = true;
        ctaReason =
          envioCarrier === 'olva'
            ? 'Abre Olva pre-llenado en SEDE LIMA para pagar y adjuntar la guía y rótulo automáticamente.'
            : `Emite la guía real de ${carrierLabel(envioCarrier)} para este pedido; queda registrada con tu nombre y hora.`;
        heroConfirmCopy = emitGuideConfirmCopy;
      } else {
        // Shalom sin sesión importada: estado honesto + el respaldo manual.
        ctaEnabled = false;
        ctaReason =
          'Shalom necesita la sesión de pro.shalom.pe importada: primero impórtala desde la tarjeta Guía · PIN, o registra la guía que te dio la courier.';
        heroConfirmCopy = null;
      }
    }
  } else if (order.shippingFlowState === 'PREPARED') {
    if (isRecojo) {
      // Entrega en mostrador con DNI físico
      flowAction = 'deliver-store';
      ctaLabel = 'Entregar en mostrador';
      ctaEnabled = true;
      ctaReason = 'Exige la confirmación del DNI físico del cliente.';
      heroTitle = 'Entregar en mostrador';
      heroDesc = 'El cliente presenta su DNI físico: confírmalo para registrar la entrega y reflejarla en BSale.';
    } else if (order.shippingGuideNumber) {
      // Despacho con guía real + reflejo en BSale
      flowAction = 'dispatch';
      ctaLabel = 'Despachar';
      ctaEnabled = true;
      ctaReason = `Registra el despacho con la guía ${formattedGuideNumber} y lo refleja en BSale.`;
      heroTitle = 'Despachar el envío';
      heroDesc = `Confirma el despacho con la guía ${formattedGuideNumber}: queda registrado con tu nombre y se refleja en BSale.`;
    } else {
      ctaLabel = 'Despachar';
      ctaReason = 'Sin guía registrada no se puede despachar: regístrala primero (fase de la courier).';
      heroTitle = 'Guía pendiente para despachar';
      heroDesc =
        'Este envío aún no tiene guía registrada: emítela o regístrala en la fase de la courier para continuar.';
    }
  } else {
    ctaLabel = phase.title;
    ctaReason = 'Esta acción se habilita en el próximo slice.';
    heroTitle = phase.title;
    heroDesc = phase.detail;
  }

  // Clic del CTA del hero: el atributo disabled es la guarda real (deshabilitado
  // = sin diálogo, con su motivo visible). Las acciones habilitadas que avanzan
  // de paso piden confirmación success con su consecuencia antes de ejecutarse.
  const handleHeroClick = () => {
    if (!flowAction || actionBusy) return;
    setActionError(null);
    if (flowAction === 'emit-guide' && envioCarrier === 'olva') {
      setWaitingOlvaExtension(true);
      window.open(buildOlvaExtensionUrl(), '_blank', 'noopener,noreferrer');
      return;
    }
    if (flowAction === 'emit-guide') {
      setShalomEmitClave(realShalomClave);
    }
    if (flowAction === 'prepare') {
      setPreparedByName(order.responsibleName || '');
    }
    if (flowAction === 'deliver-store') {
      setDniChecked(false);
      setEvidenceError(null);
      setEvidencePendingFiles([]);
      setEvidencePreviews((prev) => {
        prev.forEach((p) => URL.revokeObjectURL(p.url));
        return [];
      });
    }
    if (flowAction === 'dispatch') {
      setDispatchPhysicalConfirmed(false);
    }
    setFlowDialog(flowAction);
  };

  const handleEvidenceFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (picked.length === 0) return;

    const combined = [...evidencePendingFiles, ...picked];
    const check = validateEvidenceFiles(combined, evidenceUploaded.length);
    if (!check.ok) {
      setEvidenceError(check.error);
      return;
    }

    setEvidenceError(null);
    setEvidencePendingFiles(combined);
    setEvidencePreviews((prev) => [
      ...prev,
      ...picked.map((file) => ({
        name: file.name,
        size: file.size,
        url: URL.createObjectURL(file),
      })),
    ]);
  };

  const removePendingEvidence = (index: number) => {
    setEvidencePendingFiles((prev) => prev.filter((_, i) => i !== index));
    setEvidencePreviews((prev) => {
      const removed = prev[index];
      if (removed) URL.revokeObjectURL(removed.url);
      return prev.filter((_, i) => i !== index);
    });
    setEvidenceError(null);
  };

  const handleUploadEvidence = async () => {
    if (!order || evidenceUploading || actionBusy) return;
    const check = validateEvidenceFiles(evidencePendingFiles, evidenceUploaded.length);
    if (!check.ok) {
      setEvidenceError(check.error);
      return;
    }

    setEvidenceUploading(true);
    setEvidenceError(null);
    try {
      const { uploaded } = await uploadOrderEvidence({
        orderNumber: order.orderNumber,
        files: evidencePendingFiles,
        existingCount: evidenceUploaded.length,
      });
      setEvidenceUploaded((prev) => [...prev, ...uploaded]);
      setEvidencePendingFiles([]);
      setEvidencePreviews((prev) => {
        prev.forEach((p) => URL.revokeObjectURL(p.url));
        return [];
      });
    } catch (err: any) {
      setEvidenceError(String(err?.message || 'No se pudo subir la evidencia.'));
    } finally {
      setEvidenceUploading(false);
    }
  };

  // ---- Ejecución real de las acciones de flujo (T15) ----
  // Cada acción hace POST a su endpoint, muestra errores honestos y
  // realimenta el panel (la fase avanza con shipping_flow_state y el
  // historial se refresca con los eventos auditados).
  const runFlowAction = async (path: string, payload: Record<string, unknown>) => {
    if (!order || actionBusy) return;
    setActionBusy(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/sales/orders/${order.id}/${path}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        let msg = `La acción no se registró (HTTP ${res.status}).`;
        try {
          const data = await res.json();
          msg = String(data?.message || data?.error || msg);
        } catch {
          // Sin cuerpo JSON: se conserva el mensaje honesto genérico
        }
        setFlowDialog(null);
        setActionError(msg);
        return;
      }
      setFlowDialog(null);
      await refreshData();
    } catch {
      setFlowDialog(null);
      setActionError('Sin conexión con la API: la acción no se registró.');
    } finally {
      setActionBusy(false);
    }
  };

  const confirmQuoteAction = () => {
    if (isRecojo) {
      // Recojo: flete S/ 0.00, sin courier (la modalidad 49 no tiene paquetería).
      // F5 hallazgo #2 — sin monto: el servidor deriva el flete S/ 0.00.
      void runFlowAction('confirm-quote', {
        courier: 'recojo',
        bulto: 'recojo',
        zona: effectiveZona,
      });
      return;
    }
    if (envioCarrier === 'olva' && olvaDeliveryType === 'O' && !olvaSelectedOfficeId) {
      setFlowDialog(null);
      setActionError('Selecciona una tienda o agente Olva antes de confirmar la cotización.');
      return;
    }
    const olvaOffice =
      envioCarrier === 'olva' && olvaDeliveryType === 'O'
        ? olvaOffices.find((o) => o.officeId === olvaSelectedOfficeId) ?? null
        : null;
    // F5 hallazgo #2 — el navegador envía SOLO la elección (courier/bulto/zona);
    // la tarifa la deriva y valida el servidor en confirm-quote.
    void runFlowAction('confirm-quote', {
      courier: envioCarrier,
      bulto: effectiveBulto,
      zona: effectiveZona,
      deliveryAddress: quoteDeliveryAddress.trim(),
      ...(envioCarrier === 'olva'
        ? {
            olvaDeliveryType,
            ...(olvaDeliveryType === 'O'
              ? {
                  olvaOfficeId: olvaOffice?.officeId || olvaSelectedOfficeId,
                  olvaOfficeName:
                    olvaOffice?.name || order.deliveryBranchName || undefined,
                  olvaOfficeAddress:
                    olvaOffice?.address ||
                    order.deliveryBranchAddress ||
                    quoteDeliveryAddress.trim() ||
                    undefined,
                }
              : {}),
          }
        : {}),
    });
  };

  const confirmPrepareAction = () => {
    void runFlowAction('prepare', { preparedByName: preparedByName.trim() });
  };

  const confirmDeliverAction = () => {
    void runFlowAction('deliver-store', { dniVerified: true, confirmed: true });
  };

  const confirmDispatchAction = () => {
    // El responsable ya está persistido desde el alistado (HU-010)
    void runFlowAction('dispatch', { responsibleName: (order.responsibleName || '').trim() });
  };

  const confirmRevertFlowAction = () => {
    void runFlowAction('revert-flow', {
      reason: flowReasonInput.trim(),
      restoreShipping: revertRestoreShipping,
      restorePickup: revertRestorePickup,
    });
  };

  const confirmSwitchToPickupAction = () => {
    void runFlowAction('switch-to-pickup', {
      reason: flowReasonInput.trim(),
    });
  };

  const confirmSwitchToShippingAction = () => {
    void runFlowAction('switch-to-shipping', {
      reason: flowReasonInput.trim(),
      customerAddress: switchShipAddress.trim(),
      customerDistrict: switchShipDistrict.trim() || undefined,
      customerProvince: switchShipProvince.trim() || undefined,
    });
  };

  const confirmVoidDispatchAndRevertAction = () => {
    void runFlowAction('void-dispatch-and-revert', {
      reason: flowReasonInput.trim(),
    });
  };

  const showRevertFlowButton = canRevertShippingFlow({
    shippingFlowState: order.shippingFlowState,
    shippingDispatchSerial: order.shippingDispatchSerial,
    isBsaleVoided,
    isDirectStore,
    isBsaleNoFlow: isBsaleOnlyNoFlow,
    deliveryMode: order.deliveryMode,
    documentTypeId: order.documentTypeId,
    isPickup: isRecojo,
  });

  const showSwitchToPickupButton = canSwitchShippingToPickup({
    shippingFlowState: order.shippingFlowState,
    shippingDispatchSerial: order.shippingDispatchSerial,
    isBsaleVoided,
    isDirectStore,
    isBsaleNoFlow: isBsaleOnlyNoFlow,
    deliveryMode: order.deliveryMode,
    documentTypeId: order.documentTypeId,
    isPickup: isRecojo,
  });

  const showSwitchToShippingButton = canSwitchPickupToShipping({
    shippingFlowState: order.shippingFlowState,
    shippingDispatchSerial: order.shippingDispatchSerial,
    isBsaleVoided,
    isDirectStore,
    isBsaleNoFlow: isBsaleOnlyNoFlow,
    deliveryMode: order.deliveryMode,
    documentTypeId: order.documentTypeId,
    isPickup: isRecojo,
  });

  const showVoidDispatchButton = canVoidDispatchAndRevert({
    shippingFlowState: order.shippingFlowState,
    shippingDispatchSerial: order.shippingDispatchSerial,
    isBsaleVoided,
    isDirectStore,
    isBsaleNoFlow: isBsaleOnlyNoFlow,
    deliveryMode: order.deliveryMode,
    documentTypeId: order.documentTypeId,
    isPickup: isRecojo,
    userRole: currentUserRole,
  });

  /**
   * Emisión REAL de la guía — POST /api/shipping/shipments/:orderNumber/emit-guide.
   * Éxito → la guía queda persistida, el panel se realimenta y la fase avanza
   * (PIN → alistado → despacho). Error → mensaje honesto, sin fingir avance.
   */
  const shalomEmitClaveValidation = validateShalomClave(shalomEmitClave);

  const confirmEmitGuide = async () => {
    if (!order || actionBusy) return;
    if (envioCarrier === 'shalom' && !shalomEmitClaveValidation.valid) {
      setActionError(shalomEmitClaveValidation.error || 'Ingresa una clave Shalom válida de 4 dígitos.');
      return;
    }
    setActionBusy(true);
    setActionError(null);
    const trimmedShalomClave = shalomEmitClave.trim();
    try {
      const res = await fetch(
        `/api/shipping/shipments/${encodeURIComponent(order.orderNumber)}/emit-guide`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          // T19b — courier elegida + ubigeo Olva o agencias origen/destino Shalom confirmadas por el operador
          body: JSON.stringify({
            carrier: envioCarrier,
            destinationAddress: quoteDeliveryAddress.trim(),
            ...(envioCarrier === 'olva' && effectiveOlvaUbigeoId
              ? { ubigeoId: effectiveOlvaUbigeoId }
              : {}),
            ...(envioCarrier === 'shalom' && shalomOriginAgencyId
              ? { originAgencyId: Number(shalomOriginAgencyId) }
              : {}),
            ...(envioCarrier === 'shalom' && shalomSelectedAgencyId
              ? { destinationAgencyId: Number(shalomSelectedAgencyId) }
              : {}),
            ...(envioCarrier === 'shalom' ? { shalomClave: trimmedShalomClave } : {}),
            ...(envioCarrier === 'shalom'
              ? { payAtDestination: effectiveShippingPaymentMode === 'DESTINATION' }
              : {}),
          }),
        },
      );
      const data = await res.json().catch(() => ({} as any));
      if (!res.ok || data?.success === false) {
        const raw = data?.error ?? data?.message;
        const msg = Array.isArray(raw)
          ? raw.join(' · ')
          : String(raw || `La guía no se pudo emitir (HTTP ${res.status}).`);
        setFlowDialog(null);
        setActionError(msg);
        return;
      }
      if (envioCarrier === 'shalom' && trimmedShalomClave) {
        setShalomClaveOverrides((prev) => ({
          ...prev,
          [order.orderNumber]: trimmedShalomClave,
        }));
      }
      setFlowDialog(null);
      setCourierDocError(null);
      setCourierDocStatus(null);
      setEmitResult(data?.guideNumber ? `Guía emitida: ${data.guideNumber}` : 'Guía emitida con la courier');
      await refreshData();
      void fetchCourierDocumentStatus(order.orderNumber, (url, init) => fetch(url, init)).then(
        (st) => setCourierDocStatus(st),
      );
    } catch {
      setFlowDialog(null);
      setActionError('Sin conexión con la API: la guía no se pudo emitir.');
    } finally {
      setActionBusy(false);
    }
  };

  const openConvertRtModal = () => {
    setConvertRtError(null);
    setConvertRtCarrier('olva');
    setConvertRtZona('lima');
    const prefillAddr = String(shipment?.destinationAddress || '').trim();
    setConvertRtAddress(prefillAddr.toLowerCase().includes('tienda fuse') ? '' : prefillAddr);
    setConvertRtDistrict(String(shipment?.destinationDistrict || '').trim());
    setConvertRtShippingCost('');
    setConvertRtReason('');
    setConvertRtModalOpen(true);
  };

  const shippingLines = (order?.lines || []).filter((l) => l.isShippingService);
  const paidShippingLinesAmountPen = Number(
    (shippingLines
      .reduce(
        (acc, l) =>
          acc +
          Math.max(
            0,
            Number(l.shopifyUnitPricePen ?? 0) * Number(l.quantity ?? 1) -
              Number((l as { allocatedDiscountPen?: number | string | null }).allocatedDiscountPen ?? 0),
          ),
        0,
      )).toFixed(2),
  );
  // Sin línea de envío explícita no hay pago de flete que inferir:
  // grossTotal - productos nunca cuenta como flete pagado.
  const hasShippingPaymentInfo = shippingLines.length > 0;
  // F5 hallazgo #3 — el BACKEND decide el pago del flete: estos tres campos
  // los calcula GET /api/sales/orders (y /:id) con el dominio
  // `shipping/domain/free-shipping` — umbral de S/ 500 incluido — y aquí solo
  // se muestran. El navegador jamás vuelve a aplicar el umbral: una línea a
  // S/ 0.00 por debajo de S/ 500.00 sigue siendo "PAGAR EN AGENCIA" (pago en
  // destino, no envío gratis) porque así lo resolvió el servidor.
  const effectivePaidShippingAmountPen = Number(order?.paidShippingAmountPen ?? 0);
  const isShippingAlreadyPaid = hasShippingPaymentInfo && effectivePaidShippingAmountPen > 0;
  const isFreeShipping = order?.isFreeShipping === true;
  const effectiveShippingPaymentMode: 'PREPAID' | 'DESTINATION' =
    isShippingAlreadyPaid || isFreeShipping || order?.shippingPaymentMode === 'PREPAID'
      ? 'PREPAID'
      : shippingPaymentMode;
  const shippingPaymentStatus = isRecojo
    ? 'No aplica · recojo en tienda'
    : isShippingAlreadyPaid
      ? 'Envío pagado'
      : isFreeShipping
        ? 'Envío gratis'
        : 'Envío no pagado';

  const openConvertPickupModal = () => {
    setConvertPickupError(null);
    setConvertPickupReason('');
    setConvertPickupModalOpen(true);
  };

  const submitConvertShippingToPickup = async () => {
    if (!order || convertPickupBusy) return;
    const cleanReason = convertPickupReason.trim();
    if (!cleanReason) {
      setConvertPickupError('Indica el motivo u observación del cambio a recojo en tienda.');
      return;
    }

    setConvertPickupBusy(true);
    setConvertPickupError(null);
    try {
      const res = await fetch(
        `/api/sales/orders/${encodeURIComponent(order.shopifyOrderId || order.salesId || order.orderNumber || order.id)}/convert-to-pickup`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            reason: cleanReason,
          }),
        },
      );
      const data = await res.json().catch(() => ({} as any));
      if (!res.ok) {
        const msg = Array.isArray(data?.message)
          ? data.message.join(' · ')
          : data?.message || data?.error || `HTTP ${res.status}`;
        setConvertPickupError(String(msg));
        return;
      }
      setConvertPickupModalOpen(false);
      setConvertRtNotice(
        paidShippingLinesAmountPen > 0
          ? `Pedido convertido a Recojo en Tienda (se descontó S/ ${paidShippingLinesAmountPen.toFixed(2)} de envío del comprobante).`
          : 'Pedido convertido a Recojo en Tienda correctamente.',
      );
      await refreshData();
    } catch {
      setConvertPickupError('Sin conexión con la API al convertir el pedido a recojo en tienda.');
    } finally {
      setConvertPickupBusy(false);
    }
  };

  const submitConvertRtToShipping = async () => {
    if (!order || convertRtBusy) return;
    const cleanAddress = convertRtAddress.trim();
    const cleanDistrict = convertRtDistrict.trim();
    const cleanReason = convertRtReason.trim();
    if (!cleanAddress) {
      setConvertRtError('Ingresa la dirección de entrega.');
      return;
    }
    if (!cleanDistrict) {
      setConvertRtError('Ingresa el distrito de entrega.');
      return;
    }
    if (!cleanReason) {
      setConvertRtError('Ingresa el motivo u observación para BSale y seguimiento.');
      return;
    }

    let parsedCost: number | undefined;
    if (convertRtShippingCost.trim()) {
      const n = Number(convertRtShippingCost.trim().replace(',', '.'));
      if (!Number.isFinite(n) || n < 0) {
        setConvertRtError('El costo de envío debe ser un monto válido mayor o igual a 0.');
        return;
      }
      parsedCost = n;
    }

    setConvertRtBusy(true);
    setConvertRtError(null);
    try {
      const res = await fetch(
        `/api/sales/orders/${encodeURIComponent(order.shopifyOrderId || order.salesId || order.orderNumber || order.id)}/convert-to-shipping`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            shippingCarrier: convertRtCarrier,
            zone: convertRtZona,
            shippingAddress: cleanAddress,
            shippingDistrict: cleanDistrict,
            ...(parsedCost !== undefined ? { shippingAmountPen: parsedCost } : {}),
            reason: cleanReason,
          }),
        },
      );
      const data = await res.json().catch(() => ({} as any));
      if (!res.ok || data?.success === false) {
        const raw = data?.error ?? data?.message;
        const msg = Array.isArray(raw)
          ? raw.join(' · ')
          : String(raw || `No se pudo convertir el pedido a Envío (HTTP ${res.status}).`);
        setConvertRtError(msg);
        return;
      }
      setConvertRtModalOpen(false);
      setCourierChoice(convertRtCarrier);
      setZonaChoice(convertRtZona);
      setConvertRtNotice(
        `Pedido ${order.orderNumber} cambiado de Recojo en Tienda a Envío (${convertRtCarrier === 'shalom' ? 'Shalom Pro' : 'Olva Courier'}). Ya puedes continuar con la cotización y emisión.`,
      );
      await refreshData();
    } catch {
      setConvertRtError('Sin conexión con el servidor: no se pudo convertir el pedido a Envío.');
    } finally {
      setConvertRtBusy(false);
    }
  };

  // Nombres REALES de alistados previos (otras órdenes de la tienda):
  // nunca se inventa una lista de personal (HU-010, pendiente de Samir).
  const preparerSuggestions: string[] = Array.from(
    new Set(allOrders.map((o) => (o.responsibleName || '').trim()).filter(Boolean)),
  ).slice(0, 8);

  // T18c — conexión AUTOMÁTICA de la sesión Shalom (Playwright): FUSE lanza
  // el script que acuña el token en pro.shalom.pe, inicia sesión con las
  // credenciales del runtime y guarda la cookie (nunca se muestra ni loguea).
  const runShalomCapture = async (headed: boolean) => {
    if (shalomAutoRunning) return;
    setShalomAutoRunning(headed ? 'headed' : 'auto');
    setShalomAutoResult(null);
    try {
      const res = await fetch('/api/shipping/couriers/shalom-session/capture', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ headed }),
      });
      const data = await res.json().catch(() => ({} as any));
      const ok = Boolean(data?.ok);
      setShalomAutoResult({
        ok,
        message: String(
          data?.message || (res.ok ? 'Respuesta sin detalle del portal.' : `HTTP ${res.status}`),
        ),
        ...(typeof data?.suggestion === 'string' ? { suggestion: data.suggestion } : {}),
      });
      if (ok) {
        setShalomSession({
          importedAt: data.importedAt || new Date().toISOString(),
          valid: true,
        });
        // T22 — el éxito se ve UNOS INSTANTES (toast ~4 s), nunca como un
        // chip permanente dentro de la tarjeta Guía · PIN.
        setSessionToast({
          ok: true,
          message: String(data?.message || 'Sesión lista ✅'),
        });
      }
    } catch {
      setShalomAutoResult({
        ok: false,
        message: 'Sin conexión con la API: la conexión no se completó.',
      });
    } finally {
      setShalomAutoRunning(null);
    }
  };

  const shalomSessionLabel = !shalomSession
    ? 'Sesión Shalom: sin consultar'
    : !shalomSession.importedAt
      ? 'Sesión Shalom: sin importar'
      : shalomSession.valid
        ? `Sesión Shalom: activa desde ${fmtFechaHora(shalomSession.importedAt)}`
        : 'Sesión Shalom: vencida — importa una nueva';

  // ---- Registro manual de guía (T17) ----
  // El endpoint ya existía (auditado como GUIDE_REGISTERED_MANUALLY); aquí está
  // su UI: modal con guía (+ PIN SOLO para Shalom) → confirmación success con
  // la consecuencia → POST. Olva = domicilio: diálogo SOLO con número de guía
  // (sin campo, sin pistas y sin validación de PIN).
  const regNeedsPin = displayCarrier === 'shalom';
  const regPinValid = !regNeedsPin || isValidShalomSecurityCode(regPin);
  const regShalomClaveValidation = validateShalomClave(regShalomClave);
  const regShalomClaveValid = !regNeedsPin || regShalomClaveValidation.valid;
  const regCanContinue =
    regGuide.trim().length > 0 && regPinValid && regShalomClaveValid && !regBusy;

  const openRegisterGuide = () => {
    setRegGuide('');
    setRegPin('');
    setRegShalomClave(realShalomClave);
    setRegError(null);
    setRegResult(null);
    setRegConfirmOpen(false);
    setRegModalOpen(true);
  };

  const closeRegisterGuide = () => {
    if (regBusy) return;
    setRegModalOpen(false);
    setRegConfirmOpen(false);
    setRegError(null);
  };

  const submitRegisterGuide = async () => {
    if (!order || regBusy) return;
    const guideNumber = regGuide.trim();
    if (!guideNumber || !regPinValid || !regShalomClaveValid) return;
    setRegBusy(true);
    setRegError(null);
    const trimmedRegClave = regShalomClave.trim();
    try {
      const res = await fetch(
        `/api/shipping/shipments/${encodeURIComponent(order.orderNumber)}/register-guide`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            guideNumber,
            // Código y clave Shalom se envían SOLO cuando el pedido es Shalom
            ...(regNeedsPin && regPin ? { securityCode: regPin } : {}),
            ...(regNeedsPin && trimmedRegClave ? { shalomClave: trimmedRegClave } : {}),
            // T19b — courier elegida en el panel (conflicto con la persistida → 400)
            carrier: envioCarrier,
          }),
        },
      );
      const data = await res.json().catch(() => ({} as any));
      if (!res.ok || data?.success === false) {
        const raw = data?.message ?? data?.error;
        const msg = Array.isArray(raw)
          ? raw.join(' · ')
          : String(raw || `La guía no se registró (HTTP ${res.status}).`);
        setRegConfirmOpen(false);
        setRegError(msg);
        return;
      }
      if (regNeedsPin && trimmedRegClave) {
        setShalomClaveOverrides((prev) => ({
          ...prev,
          [order.orderNumber]: trimmedRegClave,
        }));
      }
      setRegConfirmOpen(false);
      setRegModalOpen(false);
      setCourierDocError(null);
      setCourierDocStatus(null);
      setRegResult(`Guía registrada manualmente: ${data.guideNumber || guideNumber}`);
      setRegGuide('');
      setRegPin('');
      setRegShalomClave('');
      await refreshData();
      void fetchCourierDocumentStatus(order.orderNumber, (url, init) => fetch(url, init)).then(
        (st) => setCourierDocStatus(st),
      );
    } catch {
      setRegConfirmOpen(false);
      setRegError('Sin conexión con la API: la guía no se registró.');
    } finally {
      setRegBusy(false);
    }
  };

  const shalomInlineValidation = validateShalomClave(shalomClaveInput);

  const openShalomClaveEditor = () => {
    setShalomClaveInput(realShalomClave);
    setShalomClaveFeedback(null);
    setShalomClaveEditOpen(true);
  };

  const submitUpdateShalomClave = async () => {
    if (!order || shalomClaveBusy) return;
    const validation = validateShalomClave(shalomClaveInput);
    if (!validation.valid) {
      setShalomClaveFeedback({
        ok: false,
        message: validation.error || 'Clave Shalom inválida.',
      });
      return;
    }
    const cleanClave = shalomClaveInput.trim();
    setShalomClaveBusy(true);
    setShalomClaveFeedback(null);
    try {
      const res = await fetch(
        `/api/shipping/shipments/${encodeURIComponent(order.orderNumber)}/update-shalom-clave`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ shalomClave: cleanClave }),
        },
      );
      const data = await res.json().catch(() => ({} as any));
      if (!res.ok || data?.success === false) {
        const raw = data?.message ?? data?.error;
        const msg = Array.isArray(raw)
          ? raw.join(' · ')
          : String(raw || `No se pudo actualizar la clave Shalom (HTTP ${res.status}).`);
        setShalomClaveFeedback({ ok: false, message: msg });
        return;
      }
      setShalomClaveOverrides((prev) => ({
        ...prev,
        [order.orderNumber]: cleanClave,
      }));
      setOrder((prev) =>
        prev
          ? {
              ...prev,
              shippingShalomClave: cleanClave,
              shalomClave: cleanClave,
            }
          : prev,
      );
      setShalomClaveEditOpen(false);
      setShalomClaveFeedback({
        ok: true,
        message: String(data?.message || `Clave Shalom actualizada a ${cleanClave}.`),
      });
      await refreshData();
    } catch {
      setShalomClaveFeedback({
        ok: false,
        message: 'Sin conexión con la API: no se pudo actualizar la clave Shalom.',
      });
    } finally {
      setShalomClaveBusy(false);
    }
  };

  // ---- Historial de la venta: eventos reales de GET /orders/:id/history ----

  const cardH2 = 'text-[11px] uppercase tracking-wider text-op-muted font-semibold';
  const labelCls = 'text-[11px] uppercase tracking-wider text-op-muted font-semibold';
  const focusCls =
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2';

  const isPendingEmission = !order.bsaleDocumentId && order.state !== 'COMPLETED';
  const shortageLines = isPendingEmission
    ? products.filter((l) => typeof l.bsaleStock === 'number' && l.bsaleStock < l.quantity)
    : [];
  const isReviewRequired = order.state === 'REVIEW_REQUIRED';
  const CUSTOMER_REVIEW_CODES = new Set([
    'CLIENT_DNI_INVALID',
    'CLIENT_DNI_UNVERIFIED',
    'CLIENT_NAME_MISSING',
    'CLIENT_CREATION_FAILED',
    'AMBIGUOUS_CLIENT',
  ]);
  const isCustomerReviewError = CUSTOMER_REVIEW_CODES.has(String(order.errorCode || ''));
  const showCustomerCompletionCard =
    !order.bsaleDocumentId &&
    isReviewRequired &&
    (isCustomerReviewError ||
      order.errorCode !== 'INSUFFICIENT_BSALE_STOCK' ||
      !String(order.customerDniRuc || '').trim() ||
      !String(order.customerName || '').trim());
  const showStockOrReviewAlert = isReviewRequired || shortageLines.length > 0;
  const headerSummary = formatOrderHeaderSummary({
    bsaleSerialNumber: order.bsaleSerialNumber,
    orderNumber: order.orderNumber,
    channelLabel: channelDisplay.label,
  });

  return (
    <>
      {shellHeader(headerSummary.subtitle, headerSummary.title)}
      <div className="flex-1 overflow-y-auto p-3 sm:p-6 space-y-4 sm:space-y-6 overflow-x-hidden">
        {showStockOrReviewAlert ? (
          <section
            role="alert"
            data-testid="banner-stock-review"
            className="bg-[#FEF2F2] border border-[#FECACA] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-[#DC2626] shrink-0 mt-0.5" />
              <div className="text-[12px] text-[#7F1D1D] space-y-1">
                <p className="font-semibold text-[13px] text-[#991B1B]">
                  {isReviewRequired && order.errorCode === 'INSUFFICIENT_BSALE_STOCK'
                    ? 'Emisión pausada por falta de stock en BSale (Oficina 3)'
                    : isReviewRequired && isCustomerReviewError
                      ? `Emisión pausada por datos del cliente (${order.errorCode})`
                      : isReviewRequired
                        ? `Pedido en Revisión Manual${order.errorCode ? ` (${order.errorCode})` : ''}`
                        : 'Stock insuficiente en BSale (Oficina 3) para emitir este pedido'}
                </p>
                {shortageLines.length > 0 ? (
                  <p>
                    {shortageLines
                      .map((l) => {
                        const label = l.productName
                          ? `${l.productName}${l.size ? ` (${l.size})` : ''}`
                          : l.shopifyVariantId;
                        return `${label}: pide ${l.quantity}, BSale tiene ${l.bsaleStock}`;
                      })
                      .join(' · ')}
                  </p>
                ) : isCustomerReviewError ? (
                  <p>
                    {order.errorCode === 'CLIENT_DNI_UNVERIFIED'
                      ? 'El DNI del cliente no fue encontrado en RENIEC (p. ej. menor de edad o error de tipeo). Completa o corrige los datos abajo para emitir automáticamente en BSale.'
                      : 'Faltan o hay errores en el DNI/RUC o nombre del cliente. Completa los datos abajo para emitir automáticamente en BSale.'}
                  </p>
                ) : (
                  <p>
                    Este pedido no se emitirá en BSale hasta que se resuelva en Revisión Manual o
                    se cambie la prenda/talla.
                  </p>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {isPendingEmission ? (
                <button
                  type="button"
                  onClick={() => void openSwapModal()}
                  className={`h-8 px-3 rounded-md bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-semibold cursor-pointer ${focusCls}`}
                >
                  Cambiar prenda / talla
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => router.push('/sales/review')}
                className={`h-8 px-3 rounded-md border border-[#FCA5A5] bg-white hover:bg-[#FEF2F2] text-[#991B1B] text-xs font-semibold cursor-pointer ${focusCls}`}
              >
                Ir a Revisión Manual
              </button>
            </div>
          </section>
        ) : null}

        {showCustomerCompletionCard ? (
          <section
            aria-labelledby="completar-cliente-bsale-h"
            data-testid="card-customer-completion"
            className="bg-white border border-amber-300 rounded-xl p-4 sm:p-5 shadow-2xs"
          >
            <div className="mb-3">
              <h2
                id="completar-cliente-bsale-h"
                className="text-sm font-semibold text-[#072C2C]"
              >
                Completar datos del cliente para emitir en BSale
              </h2>
              <p className="text-xs text-op-muted mt-0.5">
                Verifica o corrige el DNI/RUC y los nombres completos. Al guardar, el pedido se
                marcará como verificado y se emitirá automáticamente en BSale.
              </p>
            </div>
            <form
              onSubmit={(e) => void handleUpdateCustomerAndEmit(e)}
              className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
            >
              <div className="md:col-span-4">
                <label
                  htmlFor="customer-dni-input"
                  className="block text-[11px] uppercase tracking-wider text-op-muted font-semibold mb-1"
                >
                  Tipo y Nro. de documento
                </label>
                <div className="flex gap-1.5">
                  <select
                    id="customer-doc-type-input"
                    aria-label="Tipo de documento"
                    value={customerDocTypeInput}
                    onChange={(e) => setCustomerDocTypeInput(e.target.value as CustomerDocumentType)}
                    disabled={customerEmitBusy}
                    className="h-9 px-2 rounded-md border border-neutral-300 bg-white text-xs font-semibold text-op-text outline-none focus:border-[#072C2C]"
                  >
                    {CUSTOMER_DOCUMENT_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                  <input
                    id="customer-dni-input"
                    type="text"
                    inputMode={customerDocTypeInput === 'PASAPORTE' ? 'text' : 'numeric'}
                    maxLength={12}
                    value={customerDniInput}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setCustomerDniInput(
                        customerDocTypeInput === 'PASAPORTE'
                          ? raw.toUpperCase().replace(/[^A-Z0-9]/g, '')
                          : raw.replace(/[^\d]/g, ''),
                      );
                    }}
                    placeholder={
                      customerDocTypeInput === 'CE'
                        ? 'Ej. 007860485'
                        : customerDocTypeInput === 'RUC'
                          ? 'Ej. 20611213388'
                          : customerDocTypeInput === 'PASAPORTE'
                            ? 'Ej. AB123456'
                            : 'Ej. 72849102'
                    }
                    disabled={customerEmitBusy}
                    className="w-full h-9 px-3 rounded-md border border-neutral-300 bg-white text-xs font-mono outline-none focus:border-[#072C2C]"
                  />
                </div>
              </div>
              <div className="md:col-span-4">
                <label
                  htmlFor="customer-name-input"
                  className="block text-[11px] uppercase tracking-wider text-op-muted font-semibold mb-1"
                >
                  Nombres y apellidos
                </label>
                <input
                  id="customer-name-input"
                  type="text"
                  value={customerNameInput}
                  onChange={(e) => setCustomerNameInput(e.target.value)}
                  placeholder="Ej. María Fernanda Ríos"
                  disabled={customerEmitBusy}
                  className="w-full h-9 px-3 rounded-md border border-neutral-300 bg-white text-xs outline-none focus:border-[#072C2C]"
                />
              </div>
              <div className="md:col-span-4">
                <button
                  type="submit"
                  disabled={customerEmitBusy}
                  className={`w-full h-9 px-4 rounded-md bg-[#072C2C] hover:bg-[#0B3D3D] disabled:opacity-60 text-white text-xs font-semibold cursor-pointer ${focusCls}`}
                >
                  {customerEmitBusy
                    ? 'Guardando y emitiendo...'
                    : 'Guardar datos y emitir en BSale'}
                </button>
              </div>
            </form>
            {customerEmitFeedback ? (
              <p
                role="status"
                className={`mt-3 text-xs font-medium px-3 py-2 rounded-md border ${
                  customerEmitFeedback.ok
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-red-50 text-red-800 border-red-200'
                }`}
              >
                {customerEmitFeedback.message}
              </p>
            ) : null}
          </section>
        ) : customerEmitFeedback?.ok ? (
          <p
            role="status"
            className="text-xs font-medium px-4 py-3 rounded-xl border bg-emerald-50 text-emerald-800 border-emerald-200"
          >
            {customerEmitFeedback.message}
          </p>
        ) : null}

        {/* (1) Franja de identidad — Datos del pedido (bento compacto sin scroll) — T16/T18/T31 */}
        <section
          aria-labelledby="datos-pedido-h"
          className="bg-white border border-op-border rounded-xl p-3.5 sm:p-4 space-y-3"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-[#F3F4F6]">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="datos-pedido-h" className={cardH2}>
                Datos del pedido
              </h2>
              {bsaleRedesDisplay.show && bsaleRedesDisplay.channelLabel ? (
                <span
                  data-testid="order-channel-badge"
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold border whitespace-nowrap ${
                    bsaleRedesDisplay.brand === 'instagram'
                      ? 'bg-pink-50 text-pink-700 border-pink-200'
                      : bsaleRedesDisplay.brand === 'tiktok'
                        ? 'bg-neutral-900 text-white border-neutral-900'
                        : bsaleRedesDisplay.brand === 'facebook'
                          ? 'bg-blue-50 text-blue-700 border-blue-200'
                          : bsaleRedesDisplay.brand === 'whatsapp'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                  }`}
                >
                  <ChannelBrandIcon brand={bsaleRedesDisplay.brand} className="w-3 h-3 shrink-0" />
                  <span>{bsaleRedesDisplay.channelLabel}</span>
                </span>
              ) : null}
              {editMode ? (
                <span className="inline-flex items-center rounded-full bg-amber-50 border border-amber-200 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 whitespace-nowrap">
                  Modo edición
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
              <Button
                ref={histTriggerRef}
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setHistOpen(true)}
                className={focusCls}
              >
                Ver historial de esta venta
              </Button>
              {!editMode ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  data-testid="btn-edit-order-data"
                  onClick={() => {
                    setEditForm({
                      customerName: order.customerName || '',
                      customerDniRuc: order.customerDniRuc || '',
                      customerPhone: displayPhone,
                      customerAddress: displayAddress,
                      customerDistrict: displayDistrict,
                      customerProvince: displayProvince,
                      salesChannel: order.salesChannel || order.channel || '',
                      sellerName: order.sellerName || '',
                    });
                    setEditFieldErrors({});
                    setEditError(null);
                    setEditSuccess(null);
                    setEditMode(true);
                  }}
                  className={`border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 ${focusCls}`}
                  aria-label="Editar datos del pedido"
                >
                  <Edit className="w-3.5 h-3.5" aria-hidden="true" />
                  Editar
                </Button>
              ) : (
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    data-testid="btn-cancel-edit-order"
                    onClick={() => {
                      setEditForm({
                        customerName: order.customerName || '',
                        customerDniRuc: order.customerDniRuc || '',
                        customerPhone: displayPhone,
                        customerAddress: displayAddress,
                        customerDistrict: displayDistrict,
                        customerProvince: displayProvince,
                        salesChannel: order.salesChannel || order.channel || '',
                        sellerName: order.sellerName || '',
                      });
                      setEditFieldErrors({});
                      setEditError(null);
                      setEditMode(false);
                    }}
                    disabled={editBusy}
                    className={focusCls}
                    aria-label="Cancelar edición"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                    Cancelar
                  </Button>
                  <Button
                    type="button"
                    variant="amber"
                    size="sm"
                    data-testid="btn-save-edit-order"
                    onClick={() => {
                      const check = validateCustomerEditForm(editForm);
                      if (!check.valid) {
                        setEditFieldErrors(check.errors);
                        setEditError('Revisa los campos marcados antes de guardar.');
                        return;
                      }
                      setEditFieldErrors({});
                      setEditError(null);
                      setChangeDocReason('');
                      setEditConfirmOpen(true);
                    }}
                    disabled={editBusy}
                    className={focusCls}
                    aria-label="Guardar cambios (requiere confirmación)"
                  >
                    <Shield className="w-3.5 h-3.5" aria-hidden="true" />
                    Guardar
                  </Button>
                </div>
              )}
            </div>
          </div>

          {editSuccess ? (
            <p
              role="status"
              data-testid="edit-order-success"
              className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800"
            >
              {editSuccess}
            </p>
          ) : null}

          {editError && !editConfirmOpen ? (
            <p
              role="alert"
              data-testid="edit-order-error"
              className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700"
            >
              {editError}
            </p>
          ) : null}

          {editMode ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-start">
              <div className="lg:col-span-4">
                <label htmlFor="edit-customer-name" className={`block mb-1 ${labelCls}`}>
                  Cliente <span className="text-red-500" aria-hidden="true">*</span>
                </label>
                <input
                  type="text"
                  id="edit-customer-name"
                  data-testid="edit-customer-name"
                  value={editForm.customerName}
                  onChange={(e) => {
                    const next = { ...editForm, customerName: e.target.value };
                    setEditForm(next);
                    if (editFieldErrors.customerName) {
                      const check = validateCustomerEditForm(next);
                      setEditFieldErrors((prev) => ({ ...prev, customerName: check.errors.customerName }));
                    }
                  }}
                  onBlur={() => {
                    const check = validateCustomerEditForm(editForm);
                    setEditFieldErrors((prev) => ({ ...prev, customerName: check.errors.customerName }));
                  }}
                  className={`w-full min-h-[44px] px-3 py-2 rounded-lg border text-sm text-op-text bg-white transition ${
                    editFieldErrors.customerName
                      ? 'border-red-400 focus:border-red-500 focus:ring-2 focus:ring-red-200'
                      : 'border-op-border focus:border-[#072C2C] focus:ring-2 focus:ring-[#072C2C]/20'
                  }`}
                  disabled={editBusy}
                  aria-required="true"
                  aria-invalid={Boolean(editFieldErrors.customerName)}
                  aria-describedby={editFieldErrors.customerName ? 'edit-name-error' : undefined}
                />
                {editFieldErrors.customerName ? (
                  <p id="edit-name-error" role="alert" className="mt-1 text-[11px] text-red-600 font-medium">
                    {editFieldErrors.customerName}
                  </p>
                ) : null}
              </div>

              <div className="lg:col-span-2">
                <label htmlFor="edit-customer-dni" className={`block mb-1 ${labelCls}`}>
                  Tipo y Nro. de documento <span className="text-red-500" aria-hidden="true">*</span>
                </label>
                <div className="flex gap-1.5">
                  <select
                    id="edit-customer-doc-type"
                    data-testid="edit-customer-doc-type"
                    aria-label="Tipo de documento"
                    value={
                      editForm.customerDocumentType ||
                      normalizeCustomerDocumentType(order.customerDocumentType) ||
                      inferCustomerDocumentType(editForm.customerDniRuc) ||
                      'DNI'
                    }
                    onChange={(e) => {
                      const docType = e.target.value as CustomerDocumentType;
                      const next = { ...editForm, customerDocumentType: docType };
                      setEditForm(next);
                      const check = validateCustomerEditForm(next);
                      setEditFieldErrors((prev) => ({ ...prev, customerDniRuc: check.errors.customerDniRuc }));
                    }}
                    className="min-h-[44px] px-2 py-2 rounded-lg border border-op-border text-xs font-semibold text-op-text bg-white focus:border-[#072C2C] focus:ring-2 focus:ring-[#072C2C]/20"
                    disabled={editBusy}
                  >
                    {CUSTOMER_DOCUMENT_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    id="edit-customer-dni"
                    data-testid="edit-customer-dni"
                    value={editForm.customerDniRuc}
                    onChange={(e) => {
                      const value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
                      const next = { ...editForm, customerDniRuc: value };
                      setEditForm(next);
                      if (editFieldErrors.customerDniRuc) {
                        const check = validateCustomerEditForm(next);
                        setEditFieldErrors((prev) => ({ ...prev, customerDniRuc: check.errors.customerDniRuc }));
                      }
                    }}
                    onBlur={() => {
                      const check = validateCustomerEditForm(editForm);
                      setEditFieldErrors((prev) => ({ ...prev, customerDniRuc: check.errors.customerDniRuc }));
                    }}
                    className={`w-full min-h-[44px] px-3 py-2 rounded-lg border text-sm text-op-text font-mono num-tabular bg-white transition ${
                      editFieldErrors.customerDniRuc
                        ? 'border-red-400 focus:border-red-500 focus:ring-2 focus:ring-red-200'
                        : 'border-op-border focus:border-[#072C2C] focus:ring-2 focus:ring-[#072C2C]/20'
                    }`}
                    disabled={editBusy}
                    aria-required="true"
                    aria-invalid={Boolean(editFieldErrors.customerDniRuc)}
                    aria-describedby={editFieldErrors.customerDniRuc ? 'edit-dni-error' : undefined}
                  />
                </div>
                {editFieldErrors.customerDniRuc ? (
                  <p id="edit-dni-error" role="alert" className="mt-1 text-[11px] text-red-600 font-medium">
                    {editFieldErrors.customerDniRuc}
                  </p>
                ) : null}
              </div>

              <div className="lg:col-span-3">
                <label htmlFor="edit-customer-phone" className={`block mb-1 ${labelCls}`}>
                  Teléfono
                </label>
                <input
                  type="tel"
                  id="edit-customer-phone"
                  data-testid="edit-customer-phone"
                  value={editForm.customerPhone}
                  onChange={(e) => {
                    const next = { ...editForm, customerPhone: e.target.value };
                    setEditForm(next);
                    if (editFieldErrors.customerPhone) {
                      const check = validateCustomerEditForm(next);
                      setEditFieldErrors((prev) => ({ ...prev, customerPhone: check.errors.customerPhone }));
                    }
                  }}
                  onBlur={() => {
                    const check = validateCustomerEditForm(editForm);
                    setEditFieldErrors((prev) => ({ ...prev, customerPhone: check.errors.customerPhone }));
                  }}
                  className={`w-full min-h-[44px] px-3 py-2 rounded-lg border text-sm text-op-text font-mono num-tabular bg-white transition ${
                    editFieldErrors.customerPhone
                      ? 'border-red-400 focus:border-red-500 focus:ring-2 focus:ring-red-200'
                      : 'border-op-border focus:border-[#072C2C] focus:ring-2 focus:ring-[#072C2C]/20'
                  }`}
                  disabled={editBusy}
                  placeholder="9XXXXXXXX"
                  aria-invalid={Boolean(editFieldErrors.customerPhone)}
                  aria-describedby={editFieldErrors.customerPhone ? 'edit-phone-error' : undefined}
                />
                {editFieldErrors.customerPhone ? (
                  <p id="edit-phone-error" role="alert" className="mt-1 text-[11px] text-red-600 font-medium">
                    {editFieldErrors.customerPhone}
                  </p>
                ) : null}
              </div>

              {isBsaleRedesOrder ? (
                <div className="lg:col-span-3">
                  <label htmlFor="edit-sales-channel" className={`block mb-1 ${labelCls}`}>
                    Canal de venta
                  </label>
                  <select
                    id="edit-sales-channel"
                    data-testid="edit-sales-channel"
                    value={editForm.salesChannel.trim().toUpperCase()}
                    onChange={(e) => setEditForm({ ...editForm, salesChannel: e.target.value })}
                    disabled={editBusy}
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg border border-op-border focus:border-[#072C2C] focus:ring-2 focus:ring-[#072C2C]/20 text-sm text-op-text bg-white transition"
                  >
                    <option value="">— Sin definir —</option>
                    <option value="ING">Instagram (ING)</option>
                    <option value="WSP">WhatsApp (WSP)</option>
                    <option value="FB">Facebook (FB)</option>
                    <option value="TT">TikTok (TT)</option>
                    {editForm.salesChannel &&
                    !['ING', 'IG', 'INSTAGRAM', 'WSP', 'WA', 'WHATSAPP', 'FB', 'FACEBOOK', 'TT', 'TK', 'TIKTOK'].includes(
                      editForm.salesChannel.trim().toUpperCase(),
                    ) ? (
                      <option value={editForm.salesChannel.trim().toUpperCase()}>
                        {editForm.salesChannel.trim().toUpperCase()}
                      </option>
                    ) : null}
                  </select>
                </div>
              ) : null}

              <div className="lg:col-span-4">
                <label htmlFor="edit-customer-address" className={`block mb-1 ${labelCls}`}>
                  Dirección
                </label>
                <input
                  type="text"
                  id="edit-customer-address"
                  data-testid="edit-customer-address"
                  value={editForm.customerAddress}
                  onChange={(e) => setEditForm({ ...editForm, customerAddress: e.target.value })}
                  className="w-full min-h-[44px] px-3 py-2 rounded-lg border border-op-border focus:border-[#072C2C] focus:ring-2 focus:ring-[#072C2C]/20 text-sm text-op-text bg-white transition"
                  disabled={editBusy}
                  placeholder="Calle, número, referencia"
                />
              </div>

              <div className="lg:col-span-2">
                <label htmlFor="edit-customer-district" className={`block mb-1 ${labelCls}`}>
                  Distrito
                </label>
                <input
                  type="text"
                  id="edit-customer-district"
                  data-testid="edit-customer-district"
                  value={editForm.customerDistrict}
                  onChange={(e) => setEditForm({ ...editForm, customerDistrict: e.target.value })}
                  className="w-full min-h-[44px] px-3 py-2 rounded-lg border border-op-border focus:border-[#072C2C] focus:ring-2 focus:ring-[#072C2C]/20 text-sm text-op-text bg-white transition"
                  disabled={editBusy}
                  placeholder="Distrito"
                />
              </div>

              <div className="lg:col-span-3">
                <label htmlFor="edit-customer-province" className={`block mb-1 ${labelCls}`}>
                  Provincia / Departamento
                </label>
                <input
                  type="text"
                  id="edit-customer-province"
                  data-testid="edit-customer-province"
                  value={editForm.customerProvince}
                  onChange={(e) => setEditForm({ ...editForm, customerProvince: e.target.value })}
                  className="w-full min-h-[44px] px-3 py-2 rounded-lg border border-op-border focus:border-[#072C2C] focus:ring-2 focus:ring-[#072C2C]/20 text-sm text-op-text bg-white transition"
                  disabled={editBusy}
                  placeholder="Provincia"
                />
              </div>

              {isBsaleRedesOrder ? (
                <div className="lg:col-span-3">
                  <label htmlFor="edit-seller-name" className={`block mb-1 ${labelCls}`}>
                    Usuario de redes
                  </label>
                  <input
                    type="text"
                    id="edit-seller-name"
                    data-testid="edit-seller-name"
                    value={editForm.sellerName}
                    onChange={(e) => setEditForm({ ...editForm, sellerName: e.target.value })}
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg border border-op-border focus:border-[#072C2C] focus:ring-2 focus:ring-[#072C2C]/20 text-sm text-op-text bg-white transition"
                    disabled={editBusy}
                    placeholder="Ej. @yessxfs"
                  />
                </div>
              ) : null}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-2.5 items-stretch">
              {/* Q1: Cliente (y Canal social solo para BSALE REDES) */}
              <div className="rounded-lg bg-[#F9FAFB] border border-[#F3F4F6] p-3 flex flex-col justify-between gap-1.5 min-w-0">
                <div>
                  <p className={labelCls}>{bsaleRedesDisplay.show ? 'Cliente & Canal' : 'Cliente'}</p>
                  <p className="text-[14px] font-semibold text-op-text mt-1 leading-snug truncate" title={order.customerName}>
                    {order.customerName}
                  </p>
                  <p className="text-[11px] text-op-muted mt-0.5 leading-snug flex flex-wrap items-center gap-1.5">
                    <CustomerDocumentTypeBadge
                      docType={
                        normalizeCustomerDocumentType(order.customerDocumentType) ||
                        inferCustomerDocumentType(order.customerDocumentNumber || order.customerDniRuc)
                      }
                    />
                    <span className="font-mono num-tabular font-semibold text-op-text">
                      {order.customerDocumentNumber || order.customerDniRuc || '—'}
                    </span>
                    <span>·</span>
                    <span className="font-mono num-tabular font-medium text-op-text">
                      {displayPhone || 'Sin teléfono'}
                    </span>
                  </p>
                  {(() => {
                    const cleanAddr = sanitizeShippingDisplayText(displayAddress);
                    const parts = [cleanAddr, displayDistrict, displayProvince].filter(Boolean);
                    return parts.length > 0 ? (
                      <p className="text-[11px] text-op-muted mt-0.5 leading-snug line-clamp-2">
                        {parts.join(' · ')}
                      </p>
                    ) : null;
                  })()}
                </div>
                {(() => {
                  const igHandle =
                    order.customerInstagram ||
                    extractFallbackInstagram(displayAddress) ||
                    extractFallbackInstagram(shipment?.destination);
                  if (!igHandle || bsaleRedesDisplay.show) return null;
                  const formattedIg = igHandle.startsWith('@') ? igHandle : `@${igHandle}`;
                  return (
                    <div className="pt-1.5 border-t border-[#ECEEF0] flex items-center gap-1.5 text-[11px]">
                      <ChannelBrandIcon brand="instagram" className="w-3.5 h-3.5 shrink-0 text-[#072C2C]" />
                      <span className="text-op-muted">Instagram:</span>
                      <strong
                        data-testid="detail-customer-instagram"
                        className="font-semibold text-op-text truncate"
                        title={formattedIg}
                      >
                        {formattedIg}
                      </strong>
                    </div>
                  );
                })()}
                {bsaleRedesDisplay.show ? (
                  <div className="pt-1.5 border-t border-[#ECEEF0] flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
                    {bsaleRedesDisplay.channelLabel ? (
                      <span
                        data-testid="detail-sales-channel"
                        className="inline-flex items-center gap-1 font-semibold text-op-text whitespace-nowrap"
                      >
                        <ChannelBrandIcon brand={bsaleRedesDisplay.brand} className="w-3.5 h-3.5 shrink-0 text-[#072C2C]" />
                        <span>{bsaleRedesDisplay.channelLabel}</span>
                      </span>
                    ) : null}
                    {bsaleRedesDisplay.sellerName ? (
                      <span
                        data-testid="detail-seller-name"
                        className="text-op-muted truncate max-w-full"
                        title={bsaleRedesDisplay.sellerName}
                      >
                        {bsaleRedesDisplay.channelLabel ? '· ' : ''}Usuario de redes:{' '}
                        <strong className="font-medium text-op-text">{bsaleRedesDisplay.sellerName}</strong>
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {/* Q2: Estado de Pago */}
              <div className="rounded-lg bg-[#F9FAFB] border border-[#F3F4F6] p-3 flex flex-col justify-between gap-1.5 min-w-0">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <p className={labelCls}>Estado de pago</p>
                    <span
                      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide whitespace-nowrap ${
                        paymentStatus.isPaid
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {paymentStatus.label}
                    </span>
                  </div>
                  <p className="text-[16px] font-mono num-tabular font-bold text-op-text mt-1">
                    {paymentStatus.amountFormatted}
                  </p>
                  <p className="text-[11px] text-op-muted mt-0.5 num-tabular">
                    {paymentStatus.isPaid
                      ? `Pagado: ${fmtFechaHora(paymentStatus.paidAt || '')}`
                      : `Creado: ${fmtFechaHora(order.shopifyCreatedAt || '')}`}
                  </p>
                </div>
                <p
                  data-testid="shipping-payment-status"
                  className={`pt-1.5 border-t border-[#ECEEF0] inline-flex items-center gap-1.5 text-[11px] font-semibold leading-tight ${
                    shippingPaymentStatus === 'Envío pagado' || shippingPaymentStatus === 'Envío gratis'
                      ? 'text-emerald-700'
                      : shippingPaymentStatus === 'Envío no pagado'
                        ? 'text-red-700'
                        : 'text-op-muted font-medium'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      shippingPaymentStatus === 'Envío pagado' || shippingPaymentStatus === 'Envío gratis'
                        ? 'bg-emerald-500'
                        : shippingPaymentStatus === 'Envío no pagado'
                          ? 'bg-red-500'
                          : 'bg-neutral-300'
                    }`}
                  />
                  {shippingPaymentStatus}
                </p>
              </div>

              {/* Q3: Resumen BSale */}
              <div className="rounded-lg bg-[#F9FAFB] border border-[#F3F4F6] p-3 flex flex-col justify-between gap-1.5 min-w-0">
                <div>
                  <p className={labelCls}>Resumen BSale</p>
                  <div className="mt-1 space-y-1 text-[12px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-op-muted">Comprobante</span>
                      <span className="font-mono num-tabular font-semibold text-op-text truncate">
                        {order.bsaleDocumentId ? bsaleDocRef(order) : 'Sin emitir'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-op-muted">N° Despacho</span>
                      <span className="font-mono num-tabular font-semibold text-op-text truncate">
                        {order.shippingDispatchSerial || 'Pendiente'}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="pt-1.5 border-t border-[#ECEEF0] flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-semibold text-op-text whitespace-nowrap">
                    {`Estado BSale: ${stateLabel(order.state, order.errorCode)}`}
                  </span>
                  <span className="text-op-muted truncate">{order.salesId}</span>
                </div>
              </div>

              {/* Q4: Resumen del Envío */}
              <div className="rounded-lg bg-[#F9FAFB] border border-[#F3F4F6] p-3 flex flex-col justify-between gap-1.5 min-w-0">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <p className={labelCls}>Resumen del envío</p>
                    <span className="text-[11px] font-semibold text-[#072C2C] whitespace-nowrap">
                      {isDirectStore ? 'Mostrador' : carrierLabel(displayCarrier)}
                    </span>
                  </div>
                  <p
                    className="text-[12px] font-semibold text-op-text mt-1 leading-snug line-clamp-1"
                    title={sanitizeShippingDisplayText(shipment?.destination || displayAddress) || ''}
                  >
                    {isDirectStore
                      ? 'Venta en Tienda (entrega directa)'
                      : isRecojo
                        ? 'Tienda FUSE Los Olivos'
                        : sanitizeShippingDisplayText(shipment?.destination) ||
                          sanitizeShippingDisplayText(displayAddress) ||
                          shipment?.destination ||
                          '—'}
                  </p>
                  {!isDirectStore &&
                  !hasRealGuide &&
                  (displayCarrier === 'shalom' || shipment?.carrier === 'shalom') &&
                  !shipment?.destinationAgencyId ? (
                    <span
                      className="mt-1 inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 leading-tight"
                      data-testid="shalom-agency-unconfirmed-badge"
                    >
                      Sede por confirmar · Selecciona la agencia exacta antes de emitir
                    </span>
                  ) : null}
                  {/* Petición P2/P4 — avisos de la elección del cliente */}
                  {shipment?.deliveryChoiceConflict || order.deliveryChoiceConflict ? (
                    <span
                      className="mt-1 inline-flex items-center gap-1 rounded-md border border-red-300 bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-800 leading-tight"
                      data-testid="delivery-choice-conflict-badge"
                    >
                      La elección difiere del checkout · revísala antes de emitir la guía
                    </span>
                  ) : null}
                  {shipment?.deliveryBranchFound === false || order.deliveryBranchFound === false ? (
                    <span
                      className="mt-1 inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 leading-tight"
                      data-testid="delivery-branch-not-found-badge"
                    >
                      Agencia elegida(
                      {shipment?.deliveryBranchName || order.deliveryBranchName || 'sin nombre'})
                      ya no está en el catálogo
                    </span>
                  ) : null}
                  <p className="text-[11px] text-op-muted mt-0.5">
                    {isDirectStore
                      ? 'Sin flujo de envío'
                      : isOlvaAgencyMode
                        ? `Olva Tienda / Agente${olvaAgencyName ? ` · ${olvaAgencyName}` : ''}`
                        : modalidadLabel(order, resolvedDestinationProvince)}
                  </p>
                </div>
                {!isDirectStore && !isRecojo ? (
                  <div className="pt-1.5 border-t border-[#ECEEF0] flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono num-tabular">
                    <span className="font-semibold text-op-text">
                      Guía: {formattedGuideNumber || 'Pendiente'}
                    </span>
                    {showPinSurface ? (
                      <>
                        <span className="text-emerald-700 font-semibold">
                          Cód: {realPin || '—'}
                        </span>
                        <span className="text-amber-800 font-semibold">
                          Clave: {realShalomClave || '—'}
                        </span>
                      </>
                    ) : isOlvaAgencyMode ? (
                      <span className="text-emerald-700 font-semibold">
                        Clave Olva: {validOlvaPin || 'pendiente'}
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <p className="pt-1.5 border-t border-[#ECEEF0] text-[11px] text-op-muted">
                    {isDirectStore ? 'Entrega inmediata en tienda' : 'Recojo presencial con DNI'}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* T18/T31 — Confirmación con warning reutilizando ConfirmationDialog.tsx */}
          <ConfirmationDialog
            isOpen={editConfirmOpen}
            onClose={() => {
              if (!editBusy) setEditConfirmOpen(false);
            }}
            onConfirm={async () => {
              const check = validateCustomerEditForm(editForm);
              if (!check.valid) {
                setEditFieldErrors(check.errors);
                setEditConfirmOpen(false);
                setEditError('Revisa los campos obligatorios antes de guardar.');
                return;
              }
              setEditBusy(true);
              setEditError(null);
              const nextDocType =
                normalizeCustomerDocumentType(check.normalized.customerDocumentType) ||
                inferCustomerDocumentType(check.normalized.customerDniRuc);
              const docTypeChanged = Boolean(
                nextDocType && currentOrderDocType !== nextDocType,
              );
              const dniChanged =
                String(check.normalized.customerDniRuc ?? '') !==
                  String(order.customerDniRuc ?? '') || docTypeChanged;
              // S3 — changing the document number OR document type of an order
              // that already has a BSale document requires voiding and re-emitting.
              if (dniChanged && order.bsaleDocumentId) {
                if (editDocFlowBlocked || !changeDocReason.trim()) {
                  // The confirm button is disabled in this state; guard anyway.
                  setEditBusy(false);
                  return;
                }
                try {
                  const res = await fetch(
                    `/api/sales/orders/${encodeURIComponent(order.id)}/change-customer-document`,
                    {
                      method: 'POST',
                      credentials: 'include',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        customerDniRuc: check.normalized.customerDniRuc,
                        customerDocumentType: check.normalized.customerDocumentType || undefined,
                        customerName: check.normalized.customerName,
                        reason: changeDocReason.trim(),
                      }),
                    },
                  );
                  const data = await res.json().catch(() => ({} as any));
                  if (!res.ok || data?.success === false) {
                    const raw = data?.message ?? data?.error;
                    const msg = Array.isArray(raw)
                      ? raw.join(' · ')
                      : String(
                          raw ||
                            `No se pudo anular ni re-emitir el comprobante (HTTP ${res.status}).`,
                        );
                    setEditError(msg);
                    return;
                  }
                  setEditMode(false);
                  setEditConfirmOpen(false);
                  setEditFieldErrors({});
                  const outcome = data?.orderOutcome;
                  if (outcome?.outcome === 'EMITTED' && outcome?.bsaleDocumentId) {
                    const serial = String(outcome.bsaleSerialNumber ?? '').trim();
                    const ref = serial
                      ? `${serial} (Doc #${outcome.bsaleDocumentId})`
                      : `#${outcome.bsaleDocumentId}`;
                    setEditSuccess(
                      `DNI/RUC actualizado. El comprobante ${bsaleDocRef(order)} fue anulado en BSale y ${order.orderNumber} se re-emitió: ${ref}.`,
                    );
                  } else if (outcome?.outcome === 'REVIEW_REQUIRED') {
                    setEditSuccess(
                      `DNI/RUC actualizado y comprobante ${bsaleDocRef(order)} anulado. La re-emisión quedó en revisión manual: ${outcome.error || 'verifica los datos del cliente.'}`,
                    );
                  } else {
                    setEditSuccess(
                      `DNI/RUC actualizado y comprobante ${bsaleDocRef(order)} anulado en BSale. Revisa el estado de ${order.orderNumber} antes de reintentar la emisión.`,
                    );
                  }
                  await refreshData();
                } catch {
                  setEditError(
                    'No se pudo conectar con el servidor para anular y re-emitir el comprobante.',
                  );
                } finally {
                  setEditBusy(false);
                }
                return;
              }
              try {
                const res = await fetch(
                  `/api/sales/orders/${encodeURIComponent(order.id)}/update-customer`,
                  {
                    method: 'POST',
                    credentials: 'include',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(check.normalized),
                  },
                );
                const data = await res.json().catch(() => ({} as any));
                if (!res.ok || data?.success === false) {
                  const raw = data?.message ?? data?.error;
                  const msg = Array.isArray(raw)
                    ? raw.join(' · ')
                    : String(raw || `No se pudieron guardar los cambios (HTTP ${res.status}).`);
                  setEditError(msg);
                  return;
                }
                setOrder((prev) =>
                  prev
                    ? {
                        ...prev,
                        customerName: check.normalized.customerName,
                        customerDniRuc: check.normalized.customerDniRuc,
                        customerDocumentType: check.normalized.customerDocumentType || undefined,
                        customerPhone: check.normalized.customerPhone || null,
                        customerAddress: check.normalized.customerAddress || null,
                        customerDistrict: check.normalized.customerDistrict || null,
                        customerProvince: check.normalized.customerProvince || null,
                        salesChannel: check.normalized.salesChannel || null,
                        sellerName: check.normalized.sellerName || null,
                      }
                    : prev,
                );
                setShipment((prev) =>
                  prev
                    ? {
                        ...prev,
                        customerName: check.normalized.customerName,
                        customerDoc: check.normalized.customerDniRuc,
                        customerPhone: check.normalized.customerPhone || prev.customerPhone,
                        destinationAddress:
                          check.normalized.customerAddress || prev.destinationAddress,
                        destinationDistrict:
                          check.normalized.customerDistrict || prev.destinationDistrict,
                        destinationProvince:
                          check.normalized.customerProvince || prev.destinationProvince,
                      }
                    : prev,
                );
                setEditMode(false);
                setEditConfirmOpen(false);
                setEditFieldErrors({});
                setEditSuccess('Datos del pedido actualizados correctamente.');
                await refreshData();
              } catch {
                setEditError('No se pudo conectar con el servidor para guardar los cambios.');
              } finally {
                setEditBusy(false);
              }
            }}
            title="Confirmar cambios en datos del pedido"
            variant="warning"
            confirmText={editDocRequiresVoid ? 'Anular en BSale y re-emitir' : 'Confirmar y guardar'}
            cancelText="Cancelar"
            isLoading={editBusy}
            confirmDisabled={editConfirmDisabled}
            message={
              <>
                Se guardarán los cambios de <strong>{order.orderNumber}</strong> (cliente, DNI/RUC,
                teléfono, dirección, distrito, provincia y canal/usuario de red). Estos cambios
                pueden afectar el comprobante BSale y la guía de envío. ¿Deseas continuar?
              </>
            }
          >
            {editDocRequiresVoid ? (
              <div
                data-testid="change-document-warning"
                className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-[11px] text-amber-950"
              >
                <p className="text-[12px] font-bold">
                  Cambiar el DNI/RUC exige anular y re-emitir el comprobante
                </p>
                <dl className="space-y-1 font-mono">
                  <div>
                    DNI/RUC: <span className="font-bold">{order.customerDniRuc || '—'}</span>
                    {' → '}
                    <span className="font-bold">{editNormalized.customerDniRuc || '—'}</span>
                  </div>
                  <div>
                    Nombre: <span className="font-bold">{order.customerName || '—'}</span>
                    {' → '}
                    <span className="font-bold">{editNormalized.customerName || '—'}</span>
                  </div>
                  <div>
                    Comprobante BSale: <span className="font-bold">{bsaleDocRef(order)}</span>
                  </div>
                </dl>
                <p className="font-semibold">
                  BSale nunca actualiza el DNI/RUC de un comprobante ya emitido: hay que anular el
                  comprobante y re-emitir uno nuevo con el nuevo documento.
                </p>
                {editDocFlowBlocked ? (
                  <p
                    role="alert"
                    className="rounded-md border border-red-200 bg-red-50 px-2 py-1.5 font-semibold text-red-700"
                  >
                    No se puede anular: el envío ya está despachado o entregado en tienda, así que
                    el stock y el despacho ya se movieron.
                  </p>
                ) : (
                  <>
                    <p className="font-medium">
                      FUSE Control verificará el comprobante <strong>{bsaleDocRef(order)}</strong> en
                      BSale: si ya está anulado continúa sin tocar nada; si sigue vigente lo anula
                      (nota de crédito por el total) y lo re-emite con el nuevo DNI/RUC.
                    </p>
                    <div>
                      <label htmlFor="change-document-reason" className="mb-1 block font-bold">
                        Motivo del cambio (obligatorio)
                      </label>
                      <textarea
                        id="change-document-reason"
                        data-testid="change-document-reason"
                        rows={2}
                        value={changeDocReason}
                        onChange={(e) => setChangeDocReason(e.target.value)}
                        placeholder="Ej. El cliente corrigió su DNI/RUC para el comprobante."
                        className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-op-text outline-none focus:border-black"
                      />
                    </div>
                  </>
                )}
              </div>
            ) : null}
            {!editDniChanged && editNameChanged && order.bsaleDocumentId ? (
              <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                El comprobante ya emitido en BSale conserva el nombre/DNI originales.
              </p>
            ) : null}
            {editError ? (
              <p
                role="alert"
                className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700"
              >
                {editError}
              </p>
            ) : null}
          </ConfirmationDialog>
        </section>

        {/* (2) Productos | Comentarios — UNA tarjeta, dos columnas SIEMPRE visibles
            (artboard aprobado: con colapsables «se pierde el flujo») */}
        <section
          aria-label="Productos y comentarios"
          className="bg-white border border-op-border rounded-xl overflow-hidden"
        >
          <div className="grid grid-cols-1 lg:grid-cols-2">
            {/* Columna izquierda — Productos del envío */}
            <div data-testid="col-productos" className="p-5">
              <h2 className={`${cardH2} flex items-center gap-2 mb-3`}>
                Productos del envío
                <span className="bg-[#EDEADE] text-[#072C2C] rounded-full px-2 py-px text-[10px] font-bold">
                  {products.length}
                </span>
              </h2>
              {products.length === 0 ? (
                <p className="text-[12px] text-op-muted">
                  Aún sin productos registrados en este pedido.
                </p>
              ) : (
                <>
                  {products.map((l, i) => (
                    <div
                      key={l.id || `${l.shopifyVariantId}-${i}`}
                      className="grid grid-cols-[44px_1fr_64px_88px] items-center gap-3 py-2 border-b border-[#F3F4F6] text-[12px]"
                    >
                      {/* Miniatura: imagen real de Shopify cuando existe; si no, placeholder honesto */}
                      {l.imageUrl ? (
                        <img
                          src={l.imageUrl}
                          alt=""
                          width={44}
                          height={44}
                          loading="lazy"
                          className="w-11 h-11 rounded-lg object-cover border border-op-border bg-[#F3F4F6]"
                        />
                      ) : (
                        <span
                          aria-hidden="true"
                          title="Imagen pendiente: esta línea no tiene imagen en Shopify"
                          className="w-11 h-11 rounded-lg bg-[#F3F4F6] border border-op-border flex items-center justify-center text-[9px] font-semibold text-op-muted text-center leading-tight"
                        >
                          Sin
                          <br />
                          imagen
                        </span>
                      )}
                      <div className="min-w-0">
                        <p className="font-semibold text-op-text truncate">
                          {l.productName
                            ? `${l.productName}${l.size ? ` · Talla ${l.size}` : ''}`
                            : 'Producto Shopify'}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                          <span className="font-mono text-[11px] text-op-muted truncate">
                            {l.bsaleSku || l.shopifyVariantId}
                          </span>
                          {typeof l.bsaleStock === 'number' ? (
                            isPendingEmission && l.bsaleStock < l.quantity ? (
                              <span
                                data-testid="badge-bsale-stock-shortage"
                                className="inline-flex items-center rounded-full bg-[#FEE2E2] text-[#991B1B] border border-[#FECACA] px-2 py-0.5 text-[10px] font-semibold"
                              >
                                {l.bsaleStock === 0
                                  ? 'Sin stock en BSale (0)'
                                  : `BSale Of. 3: ${l.bsaleStock} (faltan ${l.quantity - l.bsaleStock})`}
                              </span>
                            ) : (
                              <span
                                data-testid="badge-bsale-stock-ok"
                                className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                  isPendingEmission
                                    ? 'bg-[#DCFCE7] text-[#166534] border border-[#BBF7D0]'
                                    : 'bg-[#F3F4F6] text-op-muted border border-[#E5E7EB]'
                                }`}
                              >
                                BSale Of. 3: {l.bsaleStock}
                              </span>
                            )
                          ) : (
                            <span className="inline-flex items-center rounded-full bg-[#FEF3C7] text-[#92400E] border border-[#FDE68A] px-2 py-0.5 text-[10px] font-semibold">
                              Sin mapeo BSale
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="text-right text-op-muted">Cant. {l.quantity}</div>
                      <div className="text-right font-mono num-tabular text-op-text">
                        S/ {l.unitPricePen || l.shopifyUnitPricePen || '—'}
                      </div>
                    </div>
                  ))}
                  {!isRecojo ? (
                    <div
                      data-testid="payment-shipping-line"
                      className="grid grid-cols-[44px_1fr_64px_88px] items-center gap-3 pt-2 text-[12px]"
                    >
                      <span />
                      <span className="text-op-text">
                        Pago de envío · {shippingPaymentStatus}
                      </span>
                      <span />
                      <span className="text-right font-mono num-tabular text-op-text">
                        {hasShippingPaymentInfo
                          ? `S/ ${effectivePaidShippingAmountPen.toFixed(2)}`
                          : 'Pendiente'}
                      </span>
                    </div>
                  ) : null}
                  <div className="grid grid-cols-[44px_1fr_64px_88px] items-center gap-3 pt-2 text-[12px]">
                    <span />
                    <strong className="text-op-text">Total del pedido</strong>
                    <span />
                    <strong className="text-right font-mono num-tabular text-op-text">
                      S/ {order.grossTotalPen}
                    </strong>
                  </div>
                  {products.some((l) => !l.imageUrl) ? (
                    <p className="text-[10px] text-op-muted pt-2">
                      Imágenes de producto pendientes: se cargarán desde Shopify en un próximo
                      slice.
                    </p>
                  ) : null}
                </>
              )}
            </div>

            {/* Columna derecha — Comentarios y observaciones */}
            <div
              id="comentarios-pedido"
              ref={obsSectionRef}
              tabIndex={-1}
              data-testid="col-comentarios"
              className="p-5 border-t border-[#F3F4F6] lg:border-t-0 lg:border-l focus:outline-none"
            >
              <h2 className={`${cardH2} flex items-center gap-2 mb-3`}>
                Comentarios y observaciones
                <span className="bg-[#EDEADE] text-[#072C2C] rounded-full px-2 py-px text-[10px] font-bold">
                  {observations.length}
                </span>
                {/* HU-009 CA-1 — la lectura es AUTOMÁTICA al cargar la vista;
                    este icono es solo el refresco manual, silencioso y pegado a
                    la derecha de la cabecera (sin botón de texto grande). */}
                <button
                  onClick={() => void readBsaleNotes()}
                  disabled={bsaleNotesBusy || !order}
                  data-testid="bsale-read-notes"
                  title="Actualizar notas de BSale"
                  aria-label="Actualizar notas de BSale"
                  className={`ml-auto h-7 w-7 shrink-0 inline-flex items-center justify-center rounded-md border border-op-border bg-white hover:bg-op-bg text-op-muted hover:text-op-text disabled:opacity-50 disabled:pointer-events-none ${focusCls}`}
                >
                  <RefreshCw
                    aria-hidden="true"
                    className={`h-3.5 w-3.5 ${bsaleNotesBusy ? 'animate-spin' : ''}`}
                  />
                </button>
              </h2>
              {bsaleNotesResult ? (
                <p data-testid="bsale-read-result" className="text-[11px] font-semibold text-emerald-700 mb-2">
                  {bsaleNotesResult}
                </p>
              ) : null}
              {bsaleNotesError ? (
                <p role="alert" data-testid="bsale-read-error" className="text-[12px] font-semibold text-[#DC2626] mb-2">
                  {bsaleNotesError}
                </p>
              ) : null}
              {observations.length === 0 ? (
                <p className="text-[12px] text-op-muted py-2">
                  Aún sin observaciones registradas
                </p>
              ) : (
                <div className="pb-1" data-testid="obs-list">
                  {/* Entradas de línea calmadas (artboard): cabecera con autor + fecha/hora,
                      «Eliminar» como botón de texto silencioso (gris → rojo al hover),
                      separadores finos. UNIR_PEDIDOS conserva prioridad como franja roja. */}
                  {observations.map((obs) => (
                    <div
                      key={obs.id}
                      data-testid={obs.kind === 'UNIR_PEDIDOS' ? 'obs-alert' : 'obs-entry'}
                      className={
                        obs.kind === 'UNIR_PEDIDOS'
                          ? 'my-2 border-l-[3px] border-l-[#DC2626] bg-[#FEF2F2] rounded-r-md px-3 py-2'
                          : 'py-2.5 border-b border-[#F3F4F6] last:border-b-0'
                      }
                    >
                      <div className="flex items-baseline gap-2">
                        <span className="text-[12px] font-semibold text-[#111827]">
                          {obs.authorName}
                        </span>
                        {obs.authorName === 'Nota en BSale' ? (
                          <span
                            data-testid="obs-bsale-badge"
                            className="rounded-full bg-[#E5E7EB] text-[#374151] border border-[#D1D5DB] px-1.5 py-px text-[9px] font-bold uppercase tracking-wide"
                          >
                            BSale
                          </span>
                        ) : null}
                        <span className="text-[11px] font-mono num-tabular text-[#6B7280]">
                          {fmtFechaHora(obs.createdAt)}
                        </span>
                        <button
                          data-testid="obs-delete"
                          onClick={() => setObsToDelete(obs)}
                          title={`Eliminar el comentario de ${obs.authorName}`}
                          className={`ml-auto shrink-0 border-0 bg-transparent text-[#9CA3AF] text-[11px] font-semibold rounded-md px-1.5 py-0.5 hover:text-[#DC2626] hover:bg-[#FEF2F2] ${focusCls}`}
                        >
                          Eliminar
                        </button>
                      </div>
                      <p
                        className={`text-[13px] leading-[1.5] mt-0.5 ${
                          obs.kind === 'UNIR_PEDIDOS' ? 'text-[#991B1B]' : 'text-[#374151]'
                        }`}
                      >
                        {obs.kind === 'UNIR_PEDIDOS' ? <strong>⚠ Unir pedidos: </strong> : null}
                        “{obs.text}”
                        {obs.kind === 'UNIR_PEDIDOS' ? ' — avisar a quien alista.' : null}
                      </p>
                    </div>
                  ))}
                  {obsDeleteError ? (
                    <p
                      role="alert"
                      data-testid="obs-delete-error"
                      className="text-[12px] font-semibold text-[#DC2626] py-2"
                    >
                      {obsDeleteError}
                    </p>
                  ) : null}
                </div>
              )}
              <div className="mt-3 pt-3 border-t border-[#F3F4F6]">
                <label
                  htmlFor="obsInput"
                  className="block text-[11px] uppercase tracking-wider text-op-muted font-semibold mb-2"
                >
                  Registrar nuevo comentario
                </label>
                <textarea
                  id="obsInput"
                  value={obsText}
                  onChange={(e) => setObsText(e.target.value)}
                  placeholder="Escribe una observación para este pedido…"
                  className="w-full min-h-[72px] border border-op-border rounded-lg p-3 text-[12px] text-op-text bg-white resize-y focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
                />
                <div className="flex items-center gap-3 mt-2">
                  <button
                    onClick={submitObservation}
                    disabled={obsSaving || obsText.trim().length === 0}
                    className={`h-8 px-3.5 rounded-md bg-op-success hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50 disabled:pointer-events-none ${focusCls}`}
                  >
                    {obsSaving ? 'Guardando…' : 'Guardar comentario'}
                  </button>
                  <span className="text-[10px] text-op-muted">
                    Se guarda en FUSE con tu nombre y hora, y queda en el historial.
                  </span>
                </div>
                {obsError ? (
                  <p role="alert" className="text-[11px] text-[#DC2626] mt-2">
                    {obsError}
                  </p>
                ) : null}
              </div>
            </div>
          </div>
        </section>

        {/* (3) Hero de acción — la próxima acción primero */}
        <section
          aria-label="Próxima acción del pedido"
          className="rounded-xl bg-[#072C2C] text-white p-6 flex flex-col gap-5"
        >
          <div className="flex flex-col lg:flex-row items-start lg:items-center gap-6">
            <span
              aria-hidden="true"
              className="w-[52px] h-[52px] rounded-xl bg-[#00D4AA] text-[#072C2C] flex items-center justify-center text-[22px] font-extrabold shrink-0"
            >
              {phase.n}
            </span>
            <div className="min-w-0">
              <p
                data-testid="hero-phase"
                className="text-[11px] font-bold uppercase tracking-wider text-[#00D4AA]"
              >
                Fase {phase.n} de {phase.total} · {phase.title}
              </p>
              <h1 className="text-[22px] font-bold mt-1 mb-1">{heroTitle}</h1>
              <p className="text-[13px] text-white/70 max-w-[560px]">{heroDesc}</p>
            </div>
            <div className="lg:ml-auto flex flex-col items-start lg:items-end gap-2 shrink-0">
              <button
                data-testid="sales-hero-action"
                onClick={handleHeroClick}
                disabled={!ctaEnabled}
                title={ctaReason}
                className={`h-11 px-5 rounded-lg text-[14px] font-bold inline-flex items-center gap-2 ${
                  ctaEnabled
                    ? 'bg-op-success hover:bg-emerald-700 text-white motion-safe:transition'
                    : 'bg-white/15 text-white/60 cursor-not-allowed'
                } ${focusCls}`}
              >
                {flowAction === 'emit-guide' && envioCarrier === 'olva' ? (
                  <ExternalLink size={15} aria-hidden="true" />
                ) : null}
                {ctaLabel}
              </button>
              {waitingOlvaExtension && !hasRealGuide ? (
                <span className="text-[11px] font-semibold text-[#00D4AA] text-left lg:text-right max-w-[320px]">
                  Esperando pago en Olva… esta pantalla se actualizará automáticamente.
                </span>
              ) : null}
              <span
                data-testid="hero-cta-reason"
                className="text-[11px] text-white/60 text-left lg:text-right max-w-[320px]"
              >
                {ctaReason}
              </span>
              {actionError ? (
                <span
                  role="alert"
                  data-testid="hero-action-error"
                  className="text-[11px] font-semibold text-red-300 text-left lg:text-right max-w-[320px]"
                >
                  {actionError}
                </span>
              ) : null}
            </div>
          </div>

          {/* Envío — preparación previa (no numerada): preselección de Shopify + calculadora oficial */}
          {showEnvioControls ? (
            <div
              data-testid="envio-quote-controls"
              className="border-t border-white/10 pt-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] font-semibold text-white/75">
                  Preparación de cotización · Preselección Shopify:{' '}
                  <span className="text-white">
                    {preselectedCarrier(order, shipment) === 'shalom'
                      ? 'Shalom Pro'
                      : 'Olva Courier'}
                  </span>
                  {shipment?.customerCarrierHint || order.customerCarrierHint ? (
                    <span className="ml-2 inline-flex items-center rounded bg-white/10 border border-white/15 px-1.5 py-0.5 text-[10px] font-bold text-[#00D4AA]">
                      Cliente indicó: &ldquo;{shipment?.customerCarrierHint || order.customerCarrierHint}&rdquo;
                    </span>
                  ) : null}
                </p>
                <div className="inline-flex items-center gap-2 rounded-lg bg-white/10 border border-white/15 px-3 py-1.5">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-white/70">
                    {envioCarrier === 'olva' && olvaLiveAmountPen !== null
                      ? 'Tarifa Olva (Independencia)'
                      : 'Tarifa oficial'}
                  </span>
                  <span
                    data-testid="quote-amount"
                    className="text-[18px] font-extrabold font-mono num-tabular leading-none text-[#00D4AA]"
                  >
                    {quote.amount}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
                <div className="lg:col-span-8">
                  <label
                    htmlFor="quote-delivery-address"
                    className="block text-[10px] font-bold uppercase tracking-wider text-[#00D4AA] mb-1"
                  >
                    {envioCarrier === 'olva' && olvaDeliveryType === 'O'
                      ? 'Dirección de tienda / agente Olva'
                      : 'Dirección de entrega'}
                  </label>
                  <textarea
                    id="quote-delivery-address"
                    data-testid="quote-delivery-address"
                    rows={2}
                    value={quoteDeliveryAddress}
                    onChange={(e) => setQuoteDeliveryAddress(e.target.value)}
                    placeholder={
                      envioCarrier === 'olva' && olvaDeliveryType === 'O'
                        ? 'Se completa al elegir la tienda o agente Olva'
                        : 'Calle, número, urbanización, distrito y provincia'
                    }
                    className="w-full rounded-md border border-white/20 bg-white px-2.5 py-2 text-[12px] font-semibold text-op-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00D4AA]"
                  />
                  <p className="mt-1 text-[10px] text-white/65">
                    {envioCarrier === 'olva' && olvaDeliveryType === 'O'
                      ? 'Se sincroniza al seleccionar la tienda/agente Olva y queda guardada para la guía.'
                      : 'Se usa para recalcular el distrito Olva y queda guardada para la guía.'}
                  </p>
                </div>

                <div className="lg:col-span-4">
                  <label
                    htmlFor="shipping-payment-mode"
                    className="block text-[10px] font-bold uppercase tracking-wider text-[#00D4AA] mb-1"
                  >
                    Pago del flete ({envioCarrier === 'shalom' ? 'Shalom' : 'Olva'})
                  </label>
                  {isShippingAlreadyPaid ? (
                    <div
                      data-testid="shipping-payment-mode"
                      className="h-9 w-full rounded-md border border-[#00D4AA]/40 bg-emerald-950/60 px-2.5 text-[12px] font-bold text-[#00D4AA] flex items-center justify-between gap-2"
                    >
                      <span className="truncate">✓ Flete pagado (cubre FUSE)</span>
                      <span className="font-mono num-tabular text-white shrink-0">
                        S/ {effectivePaidShippingAmountPen.toFixed(2)}
                      </span>
                    </div>
                  ) : (
                    <select
                      id="shipping-payment-mode"
                      data-testid="shipping-payment-mode"
                      value={effectiveShippingPaymentMode}
                      onChange={(e) => {
                        shippingPaymentModeManualRef.current = order?.id ?? null;
                        setShippingPaymentMode(e.target.value as 'PREPAID' | 'DESTINATION');
                      }}
                      className="h-9 w-full rounded-md border border-white/20 bg-white px-2.5 text-[12px] font-bold text-op-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00D4AA]"
                    >
                      <option value="DESTINATION">Pago en destino (paga el cliente)</option>
                      <option value="PREPAID">Flete pagado (cubre FUSE)</option>
                    </select>
                  )}
                  <p className="mt-1 text-[10px] text-white/65">
                    {isShippingAlreadyPaid
                      ? 'Bloqueado: el cliente ya pagó el envío en esta venta (evita doble cobro).'
                      : effectiveShippingPaymentMode === 'DESTINATION'
                        ? 'El cliente paga el flete al recoger en agencia (Shalom / Olva).'
                        : 'Flete asumido por FUSE (origen / cortesía o envío gratis).'}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-start">
                <div className="lg:col-span-2">
                  <label
                    htmlFor="courier-select"
                    className="block text-[10px] font-bold uppercase tracking-wider text-[#00D4AA] mb-1"
                  >
                    Courier
                  </label>
                  <select
                    id="courier-select"
                    data-testid="courier-select"
                    value={envioCarrier}
                    onChange={(e) => setCourierChoice(e.target.value as CarrierChoice)}
                    className="h-9 w-full rounded-md border border-white/20 bg-white px-2.5 text-[12px] font-bold text-op-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00D4AA]"
                  >
                    <option value="shalom">Shalom Pro</option>
                    <option value="olva">Olva Courier</option>
                  </select>
                </div>

                <div className={envioCarrier === 'olva' ? 'lg:col-span-3' : 'lg:col-span-2'}>
                  <label
                    htmlFor="quote-package"
                    className="block text-[10px] font-bold uppercase tracking-wider text-[#00D4AA] mb-1"
                  >
                    Tipo de bulto
                  </label>
                  {envioCarrier === 'olva' ? (
                    <select
                      id="quote-package"
                      data-testid="quote-package"
                      value={olvaPackageId}
                      onChange={(e) => {
                        const nextId = e.target.value as OlvaPackageId;
                        setOlvaPackageId(nextId);
                        const found = OLVA_PACKAGES.find((p) => p.id === nextId);
                        if (found) setBultoChoice(found.bultoFallback);
                      }}
                      className="h-9 w-full rounded-md border border-white/20 bg-white px-2.5 text-[12px] font-bold text-op-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00D4AA]"
                    >
                      {OLVA_PACKAGES.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label} · {p.note}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <select
                      id="quote-package"
                      data-testid="quote-package"
                      value={effectiveBulto}
                      onChange={(e) => setBultoChoice(e.target.value as BultoId)}
                      className="h-9 w-full rounded-md border border-white/20 bg-white px-2.5 text-[12px] font-bold text-op-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00D4AA]"
                    >
                      {bultoOptions.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.label} · {b.note}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                {envioCarrier === 'olva' ? (
                  <div className="lg:col-span-2">
                    <label
                      htmlFor="quote-zone"
                      className="block text-[10px] font-bold uppercase tracking-wider text-[#00D4AA] mb-1"
                    >
                      Zona de destino
                    </label>
                    <select
                      id="quote-zone"
                      data-testid="quote-zone"
                      value={effectiveZona}
                      onChange={(e) => setZonaChoice(e.target.value as ZonaId)}
                      className="h-9 w-full rounded-md border border-white/20 bg-white px-2.5 text-[12px] font-bold text-op-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00D4AA]"
                    >
                      <option value="lima">Lima / Callao</option>
                      <option value="provincia">Provincia</option>
                    </select>
                  </div>
                ) : null}

                {envioCarrier === 'olva' ? (
                  <>
                    <div className="lg:col-span-2">
                      <label
                        htmlFor="olva-delivery-type"
                        className="block text-[10px] font-bold uppercase tracking-wider text-[#00D4AA] mb-1"
                      >
                        Modalidad Olva
                      </label>
                      <select
                        id="olva-delivery-type"
                        data-testid="olva-delivery-type"
                        value={olvaDeliveryType}
                        onChange={(e) => {
                          const nextMode = e.target.value as 'D' | 'O';
                          olvaManualDeliveryTypeRef.current = order.id;
                          setOlvaDeliveryType(nextMode);
                          if (nextMode === 'D') {
                            olvaManualOfficeRef.current = order.id;
                            setOlvaSelectedOfficeId('');
                          } else if (olvaManualOfficeRef.current === order.id && !olvaSelectedOfficeId) {
                            olvaManualOfficeRef.current = null;
                          }
                        }}
                        className="h-9 w-full rounded-md border border-white/20 bg-white px-2.5 text-[12px] font-bold text-op-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00D4AA]"
                      >
                        <option value="D">Olva Domicilio</option>
                        <option value="O">Olva Tienda / Agente</option>
                      </select>
                    </div>

                    {olvaDeliveryType === 'O' ? (
                      <div className="sm:col-span-2 lg:col-span-3">
                        <label
                          htmlFor="olva-quote-office"
                          className="block text-[10px] font-bold uppercase tracking-wider text-[#00D4AA] mb-1"
                        >
                          Tienda / Agente Olva (todo el Perú)
                        </label>
                        <SearchableCombobox
                          id="olva-quote-office"
                          testId="olva-quote-office"
                          loading={olvaOfficesLoading}
                          value={olvaSelectedOfficeId}
                          onChange={(value) => {
                            olvaManualOfficeRef.current = order.id;
                            setOlvaSelectedOfficeId(value);
                            const picked = olvaOffices.find((o) => o.officeId === value) ?? null;
                            if (picked) {
                              if (picked.ubigeoId) {
                                olvaManualUbigeoRef.current = true;
                                setOlvaSelectedUbigeoId(picked.ubigeoId);
                              }
                              setQuoteDeliveryAddress(
                                picked.address ? `${picked.name} — ${picked.address}` : picked.name,
                              );
                              setZonaChoice(
                                isLimaOrCallaoMetroUbigeo(picked) ? 'lima' : 'provincia',
                              );
                            }
                          }}
                          placeholder="Buscar tienda o agente Olva…"
                          searchPlaceholder="Buscar tienda/agente (ej. Real Plaza Santa Clara, Ate, Trujillo…)"
                          emptyText="No se encontraron tiendas o agentes Olva"
                          options={olvaOffices.map((o) => ({
                            value: o.officeId,
                            label: o.label || `${o.name} · ${o.district} · ${o.department}`,
                            sublabel: o.address || undefined,
                            searchKey:
                              o.searchKey ||
                              `${o.name} ${o.address} ${o.district} ${o.province} ${o.department} ${o.officeCode} ${o.officeId}`,
                          }))}
                        />
                        {selectedOlvaOffice ? (
                          <p
                            data-testid="olva-selected-office-meta"
                            className="mt-1 text-[10px] text-[#00D4AA] truncate"
                            title={`${selectedOlvaOffice.name} — ${selectedOlvaOffice.address} (${selectedOlvaOffice.district}, ${selectedOlvaOffice.department})`}
                          >
                            ✓ {selectedOlvaOffice.address || selectedOlvaOffice.name} ·{' '}
                            {selectedOlvaOffice.district}, {selectedOlvaOffice.department}
                          </p>
                        ) : (
                          <p className="mt-1 text-[10px] text-amber-300">
                            Obligatorio para confirmar cotización en modalidad Tienda / Agente.
                          </p>
                        )}
                      </div>
                    ) : (
                      <div className="sm:col-span-2 lg:col-span-3">
                        <label
                          htmlFor="olva-quote-ubigeo"
                          className="block text-[10px] font-bold uppercase tracking-wider text-[#00D4AA] mb-1"
                        >
                          Distrito destino ({effectiveZona === 'lima' ? 'Lima / Callao' : 'Provincia'})
                        </label>
                        <SearchableCombobox
                          id="olva-quote-ubigeo"
                          testId="olva-quote-ubigeo"
                          loading={olvaUbigeoLoading}
                          value={olvaSelectedUbigeoId}
                          onChange={(value) => {
                            olvaManualUbigeoRef.current = true;
                            setOlvaSelectedUbigeoId(value);
                          }}
                          placeholder="Seleccionar distrito destino…"
                          searchPlaceholder={
                            effectiveZona === 'lima'
                              ? 'Buscar distrito (ej. Puente Piedra, Ate…)'
                              : 'Buscar distrito (ej. Trujillo, Arequipa…)'
                          }
                          emptyText="No se encontraron distritos"
                          options={(effectiveZona === 'lima'
                            ? olvaUbigeos.filter(isLimaOrCallaoMetroUbigeo)
                            : olvaUbigeos.filter((u) => !isLimaOrCallaoMetroUbigeo(u))
                          ).map((u) => ({
                            value: u.ubigeoId,
                            label: u.label,
                            searchKey: `${u.label} ${u.ubigeoCode}`,
                          }))}
                        />
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <div className="lg:col-span-3">
                      <label
                        htmlFor="shalom-origin-agency"
                        className="block text-[10px] font-bold uppercase tracking-wider text-[#00D4AA] mb-1"
                      >
                        Origen Shalom
                      </label>
                      <select
                        id="shalom-origin-agency"
                        data-testid="shalom-origin-agency"
                        value={shalomOriginAgencyId}
                        onChange={(e) => setShalomOriginAgencyId(e.target.value)}
                        className="h-9 w-full rounded-md border border-white/20 bg-white px-2.5 text-[12px] font-bold text-op-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00D4AA]"
                      >
                        {SHALOM_ORIGIN_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="sm:col-span-2 lg:col-span-5">
                      <label
                        htmlFor="shalom-quote-agency"
                        className="block text-[10px] font-bold uppercase tracking-wider text-[#00D4AA] mb-1"
                      >
                        Sucursal Shalom destino
                      </label>
                      <SearchableCombobox
                        id="shalom-quote-agency"
                        testId="shalom-quote-agency"
                        value={shalomSelectedAgencyId}
                        onChange={setShalomSelectedAgencyId}
                        placeholder="Buscar y elegir sucursal Shalom…"
                        searchPlaceholder="Buscar sucursal (ej. Santa Clara, Ate, Trujillo…)"
                        emptyText="No se encontraron sucursales Shalom"
                        options={SHALOM_DEST_AGENCIES.map((a) => ({
                          value: String(a.id),
                          label: a.label,
                          searchKey: a.searchKey,
                        }))}
                      />
                    </div>
                  </>
                )}
              </div>

              {envioCarrier !== 'olva' && shalomAddressHint ? (
                <div
                  data-testid="shalom-agency-hint-chip"
                  className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]"
                >
                  <span className="text-[#00D4AA] font-semibold">
                    Sugerido desde dirección: {shalomAddressHint}
                  </span>
                  {shalomHintMatches.map((m) => {
                    const selected = shalomSelectedAgencyId === String(m.id);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setShalomSelectedAgencyId(String(m.id))}
                        className={`rounded-full px-2.5 py-0.5 font-semibold transition cursor-pointer ${
                          selected
                            ? 'bg-[#00D4AA] text-[#072C2C]'
                            : 'bg-white/10 hover:bg-white/20 text-white border border-white/20'
                        }`}
                      >
                        {selected ? `✓ ${m.name}` : `Usar ${m.name} · ${m.district}`}
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {envioCarrier === 'olva' && olvaPackageId === 'custom' ? (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1 max-w-[440px]">
                  <div>
                    <label htmlFor="olva-custom-l" className="block text-[10px] font-bold uppercase text-[#00D4AA] mb-1">
                      Largo (cm)
                    </label>
                    <input
                      id="olva-custom-l"
                      type="number"
                      min={10}
                      max={110}
                      value={olvaCustomDims.lengthCm}
                      onChange={(e) => setOlvaCustomDims((d) => ({ ...d, lengthCm: Number(e.target.value) }))}
                      className="h-9 w-full rounded-md border border-white/20 bg-white px-2.5 text-[12px] font-bold text-op-text"
                    />
                  </div>
                  <div>
                    <label htmlFor="olva-custom-w" className="block text-[10px] font-bold uppercase text-[#00D4AA] mb-1">
                      Ancho (cm)
                    </label>
                    <input
                      id="olva-custom-w"
                      type="number"
                      min={10}
                      max={110}
                      value={olvaCustomDims.widthCm}
                      onChange={(e) => setOlvaCustomDims((d) => ({ ...d, widthCm: Number(e.target.value) }))}
                      className="h-9 w-full rounded-md border border-white/20 bg-white px-2.5 text-[12px] font-bold text-op-text"
                    />
                  </div>
                  <div>
                    <label htmlFor="olva-custom-h" className="block text-[10px] font-bold uppercase text-[#00D4AA] mb-1">
                      Alto (cm)
                    </label>
                    <input
                      id="olva-custom-h"
                      type="number"
                      min={2}
                      max={110}
                      value={olvaCustomDims.heightCm}
                      onChange={(e) => setOlvaCustomDims((d) => ({ ...d, heightCm: Number(e.target.value) }))}
                      className="h-9 w-full rounded-md border border-white/20 bg-white px-2.5 text-[12px] font-bold text-op-text"
                    />
                  </div>
                  <div>
                    <label htmlFor="olva-custom-kg" className="block text-[10px] font-bold uppercase text-[#00D4AA] mb-1">
                      Peso (kg)
                    </label>
                    <input
                      id="olva-custom-kg"
                      type="number"
                      min={0.1}
                      step={0.1}
                      value={olvaCustomDims.weightKg}
                      onChange={(e) => setOlvaCustomDims((d) => ({ ...d, weightKg: Number(e.target.value) }))}
                      className="h-9 w-full rounded-md border border-white/20 bg-white px-2.5 text-[12px] font-bold text-op-text"
                    />
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </section>

        {/* (4) Franja horizontal de fases */}
        {isBsaleOnlyNoFlow || isDirectStore ? (
          <section
            aria-label="Sin flujo FUSE"
            className="bg-white border border-op-border rounded-xl p-5"
          >
            <h2 className={cardH2}>{isDirectStore ? 'Venta en Tienda' : 'Sin flujo FUSE'}</h2>
            <p className="text-[11px] text-op-muted mt-1">
              {isDirectStore
                ? 'Esta venta se entregó directamente en mostrador: no tiene fases de envío ni de recojo.'
                : 'Esta venta se emitió directamente en BSale. FUSE solo refleja el comprobante: no gestiona alistado, cotización, guía ni despacho.'}
            </p>
          </section>
        ) : (
        <section
          aria-label="Fases del flujo"
          className="bg-white border border-op-border rounded-xl p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className={cardH2}>
                {isRecojo ? 'Flujo de Recojo en Tienda' : 'Flujo de Envío'}
              </h2>
              {isSwitchedToPickup ? (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                  Cambiado desde Envío · BSale sin cambios
                </span>
              ) : null}
              {isSwitchedToShipping ? (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-sky-50 text-sky-800 border border-sky-200">
                  Cambiado desde Recojo · BSale sin cambios
                </span>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {showSwitchToShippingButton ? (
                <button
                  type="button"
                  data-testid="btn-switch-to-shipping-pre-dispatch"
                  disabled={actionBusy}
                  onClick={() => {
                    setActionError(null);
                    setFlowReasonInput('');
                    setSwitchShipAddress(
                      displayAddress.toLowerCase().includes('tienda fuse') ? '' : displayAddress,
                    );
                    setSwitchShipDistrict(displayDistrict);
                    setSwitchShipProvince(displayProvince);
                    setFlowDialog('switch-to-shipping');
                  }}
                  className={`h-7 px-2.5 rounded-lg border border-op-border bg-white hover:bg-op-bg text-[11px] font-semibold text-op-text inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${focusCls}`}
                >
                  <ArrowLeftRight size={12} aria-hidden="true" />
                  Cambiar a Envío (Shalom / Olva)
                </button>
              ) : null}
              {showSwitchToPickupButton ? (
                <button
                  type="button"
                  data-testid="btn-switch-to-pickup-pre-dispatch"
                  disabled={actionBusy}
                  onClick={() => {
                    setActionError(null);
                    setFlowReasonInput('');
                    setFlowDialog('switch-to-pickup');
                  }}
                  className={`h-7 px-2.5 rounded-lg border border-op-border bg-white hover:bg-op-bg text-[11px] font-semibold text-op-text inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${focusCls}`}
                >
                  <ArrowLeftRight size={12} aria-hidden="true" />
                  Cambiar a Recojo en tienda
                </button>
              ) : null}
              {showRevertFlowButton ? (
                <button
                  type="button"
                  data-testid="btn-revert-flow"
                  disabled={actionBusy}
                  onClick={() => {
                    setActionError(null);
                    setFlowReasonInput('');
                    setRevertRestoreShipping(isSwitchedToPickup && !order.shippingFlowState);
                    setRevertRestorePickup(isSwitchedToShipping && !order.shippingFlowState);
                    setFlowDialog('revert-flow');
                  }}
                  className={`h-7 px-2.5 rounded-lg border border-amber-300 bg-amber-50/70 hover:bg-amber-100 text-[11px] font-semibold text-amber-900 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${focusCls}`}
                >
                  <RefreshCw size={12} aria-hidden="true" />
                  {isSwitchedToPickup && !order.shippingFlowState
                    ? 'Volver a Envío'
                    : isSwitchedToShipping && !order.shippingFlowState
                      ? 'Volver a Recojo'
                      : isRecojo
                        ? 'Retroceder flujo'
                        : 'Retroceder a cotización'}
                </button>
              ) : null}
              {showVoidDispatchButton ? (
                <button
                  type="button"
                  data-testid="btn-void-dispatch-and-revert"
                  disabled={actionBusy}
                  onClick={() => {
                    setActionError(null);
                    setFlowReasonInput('');
                    setFlowDialog('void-dispatch-and-revert');
                  }}
                  className={`h-7 px-2.5 rounded-lg border border-red-300 bg-red-50/80 hover:bg-red-100 text-[11px] font-semibold text-red-900 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${focusCls}`}
                >
                  <RefreshCw size={12} aria-hidden="true" />
                  Anular DC01 y retroceder
                </button>
              ) : null}
              <p className="text-[11px] text-op-muted">
                {isRecojo ? 'Fases del flujo de recojo' : 'Fases del flujo de envío'} · Fase{' '}
                {phase.n} de {phase.total}
              </p>
            </div>
          </div>
          <p
            data-testid="flow-context-note"
            className="text-[11px] text-op-muted mb-4"
          >
            {isRecojo
              ? 'Contexto previo: pedido recibido desde Shopify (flete S/ 0.00) · revisa las observaciones antes de alistar. La entrega en mostrador refleja automáticamente el estado en BSale.'
              : `Preparación previa: courier preseleccionado desde Shopify (${carrierLabel(envioCarrier)}) y calculadora de cotización oficial.`}
          </p>
          <ol className="flex flex-wrap gap-x-2 gap-y-4">
            {flow.map((s) => {
              const st: 'done' | 'current' | 'pending' = phase.done
                ? 'done'
                : s.n < phase.n
                  ? 'done'
                  : s.n === phase.n
                    ? 'current'
                    : 'pending';
              const seg = st === 'done'
                ? 'bg-op-success'
                : st === 'current'
                  ? 'bg-gradient-to-r from-op-success to-op-border'
                  : 'bg-op-border';
              const dot =
                st === 'done'
                  ? 'bg-op-success text-white'
                  : st === 'current'
                    ? 'bg-op-warning text-white'
                    : 'bg-op-border text-op-muted';
              const titleCls =
                st === 'pending' ? 'text-neutral-400' : 'text-op-text';
              return (
                <li key={s.n} className="relative flex-1 min-w-[130px]">
                  <div className={`h-[3px] rounded-full ${seg}`} />
                  <div className="mt-2 flex items-start gap-2">
                    <span
                      className={`mt-px inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[9px] font-bold ${dot}`}
                    >
                      {st === 'done' ? '✓' : s.n}
                    </span>
                    <div className="min-w-0">
                      <p className={`text-[12px] font-semibold leading-tight ${titleCls}`}>
                        {s.title}
                      </p>
                      <p className="text-[10px] text-op-muted">
                        {st === 'current'
                          ? 'En curso'
                          : st === 'done'
                            ? 'Completado'
                            : '—'}
                      </p>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
        )}

        {/* (5) Zona inferior: mapa 8fr / columna derecha 4fr (alturas iguales) */}
        <div className="grid grid-cols-1 lg:grid-cols-[8fr_4fr] gap-4">
          <section
            aria-label="Ruta del envío"
            className="bg-white border border-op-border rounded-xl p-5 flex flex-col"
          >
            {/* El encabezado de dos líneas (encabezado + ruta + controles) vive en
                RealLeafletMap para que /shipping y la venta compartan el mismo patrón. */}
            {shipment ? (() => {
              const selectedShalomAgency =
                displayCarrier === 'shalom' && shalomSelectedAgencyId
                  ? SHALOM_DEST_AGENCIES.find((a) => String(a.id) === shalomSelectedAgencyId) || null
                  : null;
              const selectedOlvaUbigeo =
                displayCarrier === 'olva' && olvaSelectedUbigeoId
                  ? olvaUbigeos.find((u) => u.ubigeoId === olvaSelectedUbigeoId) || null
                  : null;
              const matchedOlvaPoint =
                selectedOlvaUbigeo
                  ? (olvaAgenciesRaw as any[]).find(
                      (a) =>
                        a &&
                        typeof a.lat === 'number' &&
                        typeof a.lng === 'number' &&
                        (String(a.ubigeo || '').trim() === String(selectedOlvaUbigeo.ubigeoCode || '').trim() ||
                          normSearchText(a.district) === normSearchText(selectedOlvaUbigeo.district)),
                    ) || null
                  : null;

              const liveDestName =
                displayCarrier === 'shalom' && selectedShalomAgency
                  ? `Shalom ${selectedShalomAgency.name} · ${selectedShalomAgency.district}`
                  : displayCarrier === 'olva' && (olvaDeliveryType === 'O' || isOlvaAgencyMode) && olvaAgencyName
                    ? `Olva ${olvaAgencyName}`
                    : displayCarrier === 'olva' && selectedOlvaUbigeo
                      ? selectedOlvaUbigeo.label
                      : displayCarrier === 'olva' &&
                          (shipment.destinationDistrict || shipment.destinationProvince)
                        ? [
                            shipment.destinationDistrict,
                            shipment.destinationProvince &&
                            shipment.destinationProvince !== shipment.destinationDistrict
                              ? shipment.destinationProvince
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')
                        : shipment.destination;

              const liveDestCoords: [number, number] =
                displayCarrier === 'shalom' &&
                selectedShalomAgency &&
                selectedShalomAgency.lat !== null &&
                selectedShalomAgency.lng !== null
                  ? [selectedShalomAgency.lat, selectedShalomAgency.lng]
                  : displayCarrier === 'olva' && matchedOlvaPoint
                    ? [matchedOlvaPoint.lat, matchedOlvaPoint.lng]
                    : shipment.destCoords;

              const selectedShalomOrigin =
                SHALOM_ORIGIN_OPTIONS.find((o) => o.id === shalomOriginAgencyId) ??
                SHALOM_ORIGIN_OPTIONS[0];
              const liveOriginName =
                displayCarrier === 'shalom'
                  ? `Shalom Origen · ${selectedShalomOrigin.label}`
                  : ORIGIN_NAME;
              const liveOriginCoords: [number, number] =
                displayCarrier === 'shalom' ? selectedShalomOrigin.coords : ORIGIN_COORDS;

              return (
                <div
                  id="salesViewMap"
                  className="rounded-lg overflow-hidden flex-1 min-h-[340px] flex flex-col isolate"
                >
                  <RealLeafletMap
                    originName={liveOriginName}
                    originCoords={liveOriginCoords}
                    destName={liveDestName}
                    destCoords={liveDestCoords}
                    isTransit={shipment.status === 'in_transit'}
                    /* Red bloqueada a la courier elegida (preselección real de Shopify +
                       selector editable); shipment.carrier es el mapeo simulado por índice
                       que la vista de venta ya no usa. Recojo → sin red de courier. */
                    lockedNetwork={
                      displayCarrier === 'shalom' || displayCarrier === 'olva'
                        ? displayCarrier
                        : null
                    }
                    /* Recojo: sin courier → sin chips ni texto de red de courier */
                    showNetworkControls={!isRecojo}
                  />
                </div>
              );
            })() : (
              <div className="flex-1 min-h-[340px] rounded-lg bg-[#F3F4F6] border border-dashed border-[#D1D5DB] flex items-center justify-center px-6 text-center text-[12px] text-op-muted">
                Sin ruta registrada: este pedido aún no tiene envío. El mapa se mostrará al
                registrarlo.
              </div>
            )}
          </section>

          <div className="flex flex-col gap-4">
            {/* Guía · PIN de recojo + documentos (o Documentos y recojo en tienda) */}
            <section
              aria-label={isRecojo ? 'Documentos y recojo' : 'Guía y PIN'}
              className="bg-white border border-op-border rounded-xl p-4 sm:p-5 space-y-3"
            >
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#F3F4F6]">
                <h2 className={cardH2}>
                  {isDirectStore
                    ? 'Documentos'
                    : isRecojo
                      ? 'Documentos y recojo'
                      : showPinSurface || isOlvaAgencyMode
                        ? 'Guía · PIN de recojo'
                        : 'Guía de la courier'}
                </h2>
                {!isDirectStore && !isRecojo ? (
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide whitespace-nowrap border ${
                      hasRealGuide
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        : 'bg-amber-50 text-amber-800 border-amber-200'
                    }`}
                  >
                    {hasRealGuide ? 'Emitida' : 'Sin guía'}
                  </span>
                ) : null}
              </div>
              {/* T15 (scope C) — barra de sesión Shalom SOLO cuando la courier es Shalom */}
              {displayCarrier === 'shalom' ? (
                <div className="pb-2.5 border-b border-[#F3F4F6] flex flex-wrap items-center justify-between gap-2">
                  <p
                    data-testid="shalom-session-state"
                    className={`text-[11px] font-semibold ${
                      shalomSession?.valid ? 'text-emerald-700' : 'text-op-muted'
                    }`}
                  >
                    {shalomSession?.valid ? `✓ ${shalomSessionLabel}` : shalomSessionLabel}
                  </p>
                  {!shalomSession?.valid ? (
                    <button
                      data-testid="btn-import-shalom-session"
                      onClick={() => {
                        setShalomAutoResult(null);
                        setSessionToast(null);
                        void startShalomImport({
                          fetchFn: (url, init) => fetch(url, init),
                          openGuide: () => setShalomImportOpen(true),
                        }).then((st) => {
                          if (st) setShalomSession(st as any);
                        });
                      }}
                      disabled={Boolean(shalomAutoRunning)}
                      aria-busy={Boolean(shalomAutoRunning)}
                      title="Guía para compartir tu sesión real de Shalom con FUSE"
                      className={`h-8 px-3 rounded-md border border-op-border bg-white hover:bg-op-bg text-[11px] font-bold text-op-text inline-flex items-center gap-1.5 disabled:opacity-60 disabled:cursor-not-allowed ${focusCls}`}
                    >
                      {shalomAutoRunning ? 'Abriendo navegador local…' : 'Importar sesión Shalom'}
                    </button>
                  ) : null}
                  {shalomImportOpen && !shalomSession?.valid ? (
                    <div
                      data-testid="shalom-import-guide"
                      className="basis-full mt-2 rounded-md border border-op-border bg-op-bg p-3 text-[11px] text-op-text"
                    >
                      <p className="font-bold mb-1">{SHALOM_IMPORT_GUIDANCE.title}</p>
                      <ol className="list-decimal pl-4 space-y-0.5">
                        {SHALOM_IMPORT_GUIDANCE.steps.map((step) => (
                          <li key={step}>{step}</li>
                        ))}
                      </ol>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button
                          data-testid="btn-shalom-refresh-session"
                          disabled={shalomStatusChecking}
                          onClick={async () => {
                            setShalomStatusChecking(true);
                            const st = await refreshShalomSessionStatus({
                              fetchFn: (url, init) => fetch(url, init),
                            });
                            if (st) setShalomSession(st as any);
                            setShalomStatusChecking(false);
                          }}
                          className={`h-8 px-3 rounded-md border border-op-border bg-white hover:bg-op-bg text-[11px] font-bold text-op-text disabled:opacity-60 ${focusCls}`}
                        >
                          {shalomStatusChecking ? 'Verificando…' : 'Verificar sesión'}
                        </button>
                        <button
                          data-testid="btn-shalom-local-fallback"
                          disabled={Boolean(shalomAutoRunning)}
                          onClick={() => void runShalomCapture(true)}
                          title={SHALOM_IMPORT_GUIDANCE.fallbackHint}
                          className={`h-8 px-3 rounded-md border border-op-border bg-white hover:bg-op-bg text-[11px] font-semibold text-op-muted disabled:opacity-60 ${focusCls}`}
                        >
                          {SHALOM_IMPORT_GUIDANCE.fallbackLabel}
                        </button>
                      </div>
                      <p className="mt-1 text-op-muted">{SHALOM_IMPORT_GUIDANCE.fallbackHint}</p>
                    </div>
                  ) : null}
                </div>
              ) : null}
              {/* T17 — la guía REAL persistida se MUESTRA (nunca se oculta un dato real) */}
              {hasRealGuide ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <p
                      data-testid="guide-real"
                      className="rounded-md bg-[#072C2C] text-white px-2.5 py-1.5 text-[14px] font-bold font-mono num-tabular break-all"
                    >
                      Guía: {formattedGuideNumber}
                    </p>
                    {showPinSurface ? (
                      <>
                        <p
                          data-testid={realPin ? 'pin-real' : 'pin-missing'}
                          className={`rounded-md px-2.5 py-1.5 text-[12px] font-bold font-mono num-tabular ${
                            realPin ? 'bg-emerald-100 text-emerald-800' : 'bg-neutral-100 text-neutral-600'
                          }`}
                        >
                          {realPin ? `Código: ${realPin}` : 'Código: pendiente de la courier'}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p
                            data-testid={realShalomClave ? 'shalom-clave-real' : 'shalom-clave-missing'}
                            className={`rounded-md px-2.5 py-1.5 text-[12px] font-bold font-mono num-tabular ${
                              realShalomClave
                                ? 'bg-amber-100 text-amber-900'
                                : 'bg-neutral-100 text-neutral-600'
                            }`}
                          >
                            {realShalomClave
                              ? `Clave Shalom: ${realShalomClave}`
                              : 'Clave Shalom: sin registrar (4 dígitos)'}
                          </p>
                          {displayCarrier === 'shalom' &&
                          (hasRealGuide || order.shippingCarrier === 'shalom') &&
                          !shalomClaveEditOpen ? (
                            <button
                              type="button"
                              data-testid="btn-edit-shalom-clave"
                              onClick={openShalomClaveEditor}
                              className={`h-8 px-2.5 rounded-md border border-op-border bg-white hover:bg-op-bg text-[11px] font-semibold text-op-text inline-flex items-center gap-1 cursor-pointer ${focusCls}`}
                            >
                              <Pencil className="w-3 h-3" aria-hidden="true" />
                              {realShalomClave ? 'Cambiar clave' : 'Registrar clave'}
                            </button>
                          ) : null}
                        </div>
                      </>
                    ) : isOlvaAgencyMode ? (
                      <p
                        data-testid={validOlvaPin ? 'olva-agency-pin-real' : 'olva-agency-pin-pending'}
                        className={`rounded-md px-2.5 py-1.5 text-[12px] font-bold font-mono num-tabular ${
                          validOlvaPin
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-neutral-100 text-neutral-600'
                        }`}
                      >
                        {validOlvaPin
                          ? `Clave Olva (recojo en agencia): ${validOlvaPin}`
                          : 'Clave Olva (recojo en agencia): pendiente'}
                      </p>
                    ) : null}
                    {order.shippingDispatchSerial ? (
                      <p
                        data-testid="dispatch-serial-real"
                        className="rounded-md bg-emerald-600 text-white px-2.5 py-1.5 text-[12px] font-bold font-mono num-tabular break-all"
                      >
                        Despacho BSale: {order.shippingDispatchSerial}
                      </p>
                    ) : null}
                  </div>
                  {showPinSurface && shalomClaveEditOpen ? (
                    <div
                      data-testid="shalom-clave-inline-editor"
                      className="rounded-lg border border-op-border bg-[#F8FAFC] p-3 space-y-2"
                    >
                      <label
                        htmlFor="shalom-clave-inline"
                        className="block text-[11px] uppercase tracking-wider font-semibold text-op-muted"
                      >
                        Clave Shalom (4 dígitos)
                      </label>
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          id="shalom-clave-inline"
                          data-testid="input-shalom-clave-inline"
                          type="text"
                          inputMode="numeric"
                          maxLength={4}
                          value={shalomClaveInput}
                          onChange={(e) => {
                            setShalomClaveInput(e.target.value.replace(/\D/g, '').slice(0, 4));
                            setShalomClaveFeedback(null);
                          }}
                          placeholder="Ej. 4827"
                          disabled={shalomClaveBusy}
                          className="w-28 h-9 rounded-md border border-op-border bg-white px-2.5 text-[13px] font-mono text-op-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#072C2C]"
                        />
                        <button
                          type="button"
                          data-testid="btn-save-shalom-clave"
                          disabled={shalomClaveBusy || !shalomInlineValidation.valid}
                          onClick={submitUpdateShalomClave}
                          className={`h-9 px-3 rounded-md bg-[#072C2C] hover:bg-[#0a3a3a] text-white text-[12px] font-semibold disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${focusCls}`}
                        >
                          {shalomClaveBusy ? 'Guardando…' : 'Guardar clave'}
                        </button>
                        <button
                          type="button"
                          data-testid="btn-cancel-shalom-clave"
                          disabled={shalomClaveBusy}
                          onClick={() => {
                            setShalomClaveEditOpen(false);
                            setShalomClaveFeedback(null);
                          }}
                          className={`h-9 px-3 rounded-md border border-op-border bg-white hover:bg-op-bg text-[12px] font-semibold text-op-text disabled:opacity-50 cursor-pointer ${focusCls}`}
                        >
                          Cancelar
                        </button>
                      </div>
                      {shalomClaveInput.length > 0 && !shalomInlineValidation.valid ? (
                        <p role="alert" className="text-[11px] font-semibold text-red-600">
                          {shalomInlineValidation.error}
                        </p>
                      ) : (
                        <p className="text-[10px] text-op-muted">
                          4 dígitos manuales para recojo en agencia (no repetidos, no consecutivos ni año 1900-2100).
                        </p>
                      )}
                    </div>
                  ) : null}
                  {showPinSurface && shalomClaveFeedback ? (
                    <p
                      role={shalomClaveFeedback.ok ? 'status' : 'alert'}
                      data-testid="shalom-clave-feedback"
                      className={`rounded-md border px-2.5 py-1.5 text-[11px] font-semibold ${
                        shalomClaveFeedback.ok
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                          : 'border-red-200 bg-red-50 text-red-700'
                      }`}
                    >
                      {shalomClaveFeedback.message}
                    </p>
                  ) : null}
                  <p
                    data-testid="eta-no-real"
                    className="text-[12px] font-medium text-op-muted"
                  >
                    Entrega estimada: pendiente de la courier
                  </p>
                  {expiredGuideNotice && !guideRegenerationBlocked ? (
                    <div
                      role="alert"
                      data-testid="expired-guide-notice"
                      className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-[12px] text-amber-950 space-y-2"
                    >
                      <div className="flex items-start gap-2">
                        <AlertTriangle
                          size={16}
                          aria-hidden="true"
                          className="text-amber-700 shrink-0 mt-0.5"
                        />
                        <div className="min-w-0">
                          <p className="font-bold">
                            Guía {displayCarrier === 'olva' ? formatOlvaGuideNumber(expiredGuideNotice.guideNumber || order.shippingGuideNumber) : (expiredGuideNotice.guideNumber || order.shippingGuideNumber)}:{' '}
                            {expiredGuideNotice.reason === 'documento_expirado'
                              ? 'documento expirado'
                              : 'documento no disponible'}
                          </p>
                          <p className="text-[11px] text-amber-900 mt-0.5">
                            {expiredGuideNotice.message}
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          data-testid="btn-regenerate-guide"
                          disabled={!canEmitWithSelectedCarrier || actionBusy}
                          onClick={() => {
                            if (!canEmitWithSelectedCarrier || actionBusy) return;
                            setActionError(null);
                            setCourierDocError(null);
                            setShalomEmitClave(realShalomClave);
                            setFlowDialog('emit-guide');
                          }}
                          title={
                            canEmitWithSelectedCarrier
                              ? 'Abre el diálogo de emisión para generar una nueva guía con la courier'
                              : 'Shalom necesita la sesión de pro.shalom.pe importada antes de volver a generar la guía'
                          }
                          className={`h-8 px-3 rounded-md bg-[#072C2C] hover:bg-[#0a3a3a] text-white text-[11px] font-bold inline-flex items-center gap-1.5 disabled:opacity-60 disabled:cursor-not-allowed ${focusCls}`}
                        >
                          <RefreshCw size={13} aria-hidden="true" />
                          {expiredGuideNotice.ctaLabel}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : isDirectStore ? (
                <p className="rounded-md bg-[#F7F8F8] border border-op-border px-2.5 py-2 text-[12px] font-semibold text-op-text">
                  Entrega directa en mostrador (sin guía de courier)
                </p>
              ) : !isRecojo ? (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <p
                      data-testid="guide-pending"
                      className="rounded-md bg-amber-100 text-amber-900 px-2.5 py-1.5 text-[14px] font-bold font-mono num-tabular"
                    >
                      Guía: pendiente de emisión
                    </p>
                    {showPinSurface ? (
                      <p
                        data-testid="pin-pending"
                        className="rounded-md bg-neutral-100 text-neutral-700 px-2.5 py-1.5 text-[12px] font-bold"
                      >
                        Código: se genera con la guía · Clave Shalom: se ingresa al emitir
                      </p>
                    ) : isOlvaAgencyMode ? (
                      <p
                        data-testid="olva-agency-pin-pending"
                        className="rounded-md bg-neutral-100 text-neutral-700 px-2.5 py-1.5 text-[12px] font-bold"
                      >
                        Clave Olva (recojo en agencia): pendiente
                      </p>
                    ) : null}
                  </div>
                  <p
                    data-testid="eta-pending"
                    className="text-[12px] font-medium text-op-muted"
                  >
                    Entrega estimada: se calcula con la guía
                  </p>
                </div>
              ) : (
                <p className="rounded-md bg-[#F7F8F8] border border-op-border px-2.5 py-2 text-[12px] font-semibold text-op-text">
                  Recojo presencial en Tienda FUSE · Los Olivos (sin guía de courier)
                </p>
              )}

              {/* T19 — resultado visible SOLO si aún no se refleja la guía persistida (evita duplicado) */}
              {emitResult && !hasRealGuide ? (
                <p
                  data-testid="emit-guide-result"
                  className="inline-block rounded-md bg-emerald-100 text-emerald-800 px-2.5 py-1.5 text-[13px] font-bold font-mono"
                >
                  {emitResult}
                </p>
              ) : null}

              {regResult ? (
                <p
                  data-testid="register-guide-result"
                  className="text-[11px] font-semibold text-emerald-700"
                >
                  {regResult}
                </p>
              ) : null}

              {/* Acciones y documentos — rejilla limpia sin muros de texto ni motivos verbosos (S31) */}
              <div className="pt-2 border-t border-[#F3F4F6] grid grid-cols-1 sm:grid-cols-2 gap-2">
                {!hasRealGuide && !isRecojo && !isDirectStore ? (
                  <button
                    type="button"
                    data-testid="btn-register-guide"
                    onClick={openRegisterGuide}
                    disabled={!canRegisterGuide}
                    title={
                      canRegisterGuide
                        ? 'Registrar guía emitida fuera de FUSE'
                        : registerReason
                    }
                    className={`h-9 px-3 rounded-lg border text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 transition ${
                      canRegisterGuide
                        ? 'border-op-border bg-white hover:bg-op-bg text-op-text cursor-pointer'
                        : 'border-dashed border-[#D1D5DB] bg-[#F3F4F6] text-neutral-400 cursor-not-allowed'
                    } ${focusCls}`}
                  >
                    <Pencil size={13} aria-hidden="true" />
                    <span>Registrar guía manual</span>
                  </button>
                ) : null}

                {/* F1 — Comprobante BSale: consulta real del PDF en BSale */}
                {order.bsaleDocumentId ? (
                  <button
                    type="button"
                    data-testid="btn-bsale-document"
                    onClick={openBsale}
                    disabled={bsaleLoading}
                    title="Abrir comprobante BSale (PDF)"
                    className={`h-9 px-3 rounded-lg border border-op-border bg-white hover:bg-op-bg text-[12px] font-semibold text-op-text inline-flex items-center justify-center gap-1.5 disabled:opacity-60 cursor-pointer ${focusCls}`}
                  >
                    <FileText size={14} aria-hidden="true" className="shrink-0" />
                    <span className="truncate">
                      {bsaleLoading ? 'Abriendo…' : 'Comprobante BSale'}
                    </span>
                    {bsaleCorrelative ? (
                      <span data-testid="bsale-correlative" className="font-mono font-bold text-[#072C2C] shrink-0">
                        · {bsaleCorrelative}
                      </span>
                    ) : bsaleCorrelativeLoaded ? (
                      <span data-testid="bsale-correlative" className="font-normal text-op-muted shrink-0">
                        · Sin correlativo
                      </span>
                    ) : null}
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="btn-bsale-document"
                    disabled
                    title="Sin comprobante BSale emitido todavía"
                    className={`h-9 px-3 rounded-lg border border-dashed border-[#D1D5DB] bg-[#F3F4F6] text-[12px] font-semibold text-neutral-400 cursor-not-allowed inline-flex items-center justify-center gap-1.5 ${focusCls}`}
                  >
                    <FileText size={14} aria-hidden="true" />
                    <span>Comprobante BSale</span>
                  </button>
                )}

                {order.shippingDispatchSerial ? (
                  <button
                    type="button"
                    data-testid="btn-dispatch-document"
                    onClick={() => void openDispatchDocument()}
                    disabled={dispatchDocumentLoading}
                    title={`Abrir despacho BSale ${order.shippingDispatchSerial}`}
                    className={`h-9 px-3 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-[12px] font-semibold text-emerald-900 inline-flex items-center justify-center gap-1.5 disabled:opacity-60 cursor-pointer ${focusCls}`}
                  >
                    <FileText size={14} aria-hidden="true" className="shrink-0" />
                    <span className="truncate">
                      {dispatchDocumentLoading ? 'Abriendo…' : 'Ver despacho BSale'}
                    </span>
                    <span className="font-mono font-bold shrink-0">· {order.shippingDispatchSerial}</span>
                  </button>
                ) : null}

                {/* F2 — Rótulo FUSE 4×6 y F4 — Documento real de la courier: SOLO para envíos por courier */}
                {!isRecojo ? (
                  <>
                    <button
                      type="button"
                      ref={shipment ? rotuloTriggerRef : undefined}
                      data-testid="btn-rotulo"
                      onClick={shipment ? openRotulo : undefined}
                      disabled={!shipment}
                      title={
                        shipment
                          ? 'Previsualizar e imprimir rótulo 4×6'
                          : 'Sin envío registrado todavía'
                      }
                      className={`h-9 px-3 rounded-lg border text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 transition ${
                        shipment
                          ? 'border-op-border bg-white hover:bg-op-bg text-op-text cursor-pointer'
                          : 'border-dashed border-[#D1D5DB] bg-[#F3F4F6] text-neutral-400 cursor-not-allowed'
                      } ${focusCls}`}
                    >
                      <Tag size={14} aria-hidden="true" />
                      <span>Ver rótulo 4×6</span>
                    </button>

                    <button
                      type="button"
                      data-testid="btn-courier-document"
                      onClick={hasRealGuide ? openCourierDocument : undefined}
                      disabled={!hasRealGuide}
                      title={
                        hasRealGuide
                          ? 'Descargar PDF real de la courier'
                          : 'Disponible cuando se emita la guía'
                      }
                      className={`h-9 px-3 rounded-lg border text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 transition ${
                        hasRealGuide
                          ? 'border-op-border bg-white hover:bg-op-bg text-op-text cursor-pointer'
                          : 'border-dashed border-[#D1D5DB] bg-[#F3F4F6] text-neutral-400 cursor-not-allowed'
                      } ${focusCls}`}
                    >
                      <Download size={14} aria-hidden="true" />
                      <span>Documento courier (PDF)</span>
                    </button>
                  </>
                ) : null}

                {/* F3 — Mensaje honesto al cliente con los datos reales del pedido */}
                <button
                  type="button"
                  ref={shipment ? msgTriggerRef : undefined}
                  data-testid="btn-client-message"
                  onClick={shipment ? () => setMsgOpen(true) : undefined}
                  disabled={!shipment}
                  title={
                    shipment
                      ? 'Copiar o enviar mensaje por WhatsApp al cliente'
                      : 'Sin envío registrado todavía'
                  }
                  className={`h-9 px-3 rounded-lg border text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 transition ${
                    shipment
                      ? 'border-op-border bg-white hover:bg-op-bg text-op-text cursor-pointer'
                      : 'border-dashed border-[#D1D5DB] bg-[#F3F4F6] text-neutral-400 cursor-not-allowed'
                  } ${focusCls}`}
                >
                  <MessageSquare size={14} aria-hidden="true" />
                  <span>Mensaje para el cliente</span>
                </button>

                {canSwapOrReissue ? (
                  <button
                    type="button"
                    data-testid="btn-swap-or-reissue"
                    onClick={() => void openSwapModal()}
                    className={`sm:col-span-2 h-9 px-3 rounded-lg border border-amber-300 bg-amber-50/70 hover:bg-amber-100 text-[12px] font-bold text-amber-900 inline-flex items-center justify-center gap-2 cursor-pointer ${focusCls}`}
                  >
                    <RefreshCw size={14} aria-hidden="true" />
                    {order.bsaleDocumentId
                      ? 'Modificar pedido y emitir nuevo comprobante'
                      : 'Modificar productos del pedido'}
                  </button>
                ) : null}

                {!isBsaleVoided && isRecojo && order.documentTypeId === 49 && canSwapOrReissue ? (
                  <button
                    type="button"
                    data-testid="btn-convert-rt-to-shipping"
                    onClick={openConvertRtModal}
                    className={`sm:col-span-2 h-9 px-3 rounded-lg border border-op-border bg-white hover:bg-op-bg text-[12px] font-semibold text-op-text inline-flex items-center justify-center gap-2 cursor-pointer ${focusCls}`}
                  >
                    <ArrowLeftRight size={14} aria-hidden="true" />
                    {order.bsaleDocumentId
                      ? 'Anulada en BSale · Pasar de RT a Envío'
                      : 'Cambiar de RT a Envío (Shalom / Olva)'}
                  </button>
                ) : null}

                {!isBsaleVoided && !isRecojo && order.documentTypeId === 50 && canSwapOrReissue ? (
                  <button
                    type="button"
                    data-testid="btn-convert-shipping-to-rt"
                    onClick={openConvertPickupModal}
                    className={`sm:col-span-2 h-9 px-3 rounded-lg border border-op-border bg-white hover:bg-op-bg text-[12px] font-semibold text-op-text inline-flex items-center justify-center gap-2 cursor-pointer ${focusCls}`}
                  >
                    <ArrowLeftRight size={14} aria-hidden="true" />
                    {order.bsaleDocumentId
                      ? 'Anulada en BSale · Pasar de Envío a Recojo'
                      : 'Cambiar de Envío a Recojo en Tienda'}
                  </button>
                ) : null}
              </div>

              {bsaleError ? (
                <div className="space-y-1">
                  <p role="alert" data-testid="bsale-error" className="text-[11px] font-semibold text-[#DC2626]">
                    {bsaleError}
                  </p>
                  {bsalePdfUrl ? (
                    <a
                      href={bsalePdfUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] font-bold text-[#072C2C] underline"
                    >
                      Abrir comprobante PDF en pestaña nueva ↗
                    </a>
                  ) : null}
                </div>
              ) : null}

              {dispatchDocumentError ? (
                <div className="space-y-1">
                  <p role="alert" data-testid="dispatch-document-error" className="text-[11px] font-semibold text-[#DC2626]">
                    {dispatchDocumentError}
                  </p>
                  {dispatchDocumentUrl ? (
                    <a
                      href={dispatchDocumentUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] font-bold text-[#072C2C] underline"
                    >
                      Abrir despacho PDF en pestaña nueva ↗
                    </a>
                  ) : null}
                </div>
              ) : null}

              {courierDocError ? (
                <p role="alert" data-testid="courier-doc-error" className="text-[11px] font-semibold text-[#DC2626]">
                  {courierDocError}
                </p>
              ) : null}

              {swapNotice ? (
                <p
                  role="status"
                  className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5"
                >
                  {swapNotice}
                </p>
              ) : null}

              {convertRtNotice ? (
                <p
                  role="status"
                  data-testid="convert-rt-notice"
                  className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] font-semibold text-emerald-800"
                >
                  {convertRtNotice}
                </p>
              ) : null}
            </section>

            {(isRecojo || evidenceUploaded.length > 0) ? (
              <section
                aria-label="Evidencias de entrega"
                data-testid="delivery-evidence-card"
                className="bg-white border border-op-border rounded-xl p-5"
              >
                <div className="flex items-center justify-between gap-2 mb-2">
                  <h2 className={cardH2}>Evidencias de entrega</h2>
                  <span className="text-[11px] font-mono font-semibold text-op-muted">
                    {evidenceUploaded.length}/{EVIDENCE_MAX_FILES}
                  </span>
                </div>
                {evidenceUploaded.length === 0 ? (
                  <p className="text-[12px] text-op-muted">
                    Aún sin fotos cargadas. Se solicitan al confirmar «Entregar en mostrador».
                  </p>
                ) : (
                  <div className="grid grid-cols-3 gap-2">
                    {evidenceUploaded.map((ev) => {
                      const url = evidenceDownloadUrl(order.orderNumber, ev.fileId);
                      return (
                        <a
                          key={ev.fileId}
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                          title={`Abrir ${ev.fileName} (${formatEvidenceSize(ev.size)})`}
                          className="group block rounded-lg border border-op-border bg-op-bg p-1 hover:border-[#072C2C] transition"
                        >
                          <img
                            src={url}
                            alt={ev.fileName}
                            className="w-full h-20 object-cover rounded bg-white"
                          />
                          <span className="mt-1 block text-[10px] font-semibold text-op-text truncate group-hover:underline">
                            {ev.fileName}
                          </span>
                          <span className="block text-[9px] text-op-muted">
                            {formatEvidenceSize(ev.size)}
                          </span>
                        </a>
                      );
                    })}
                  </div>
                )}
              </section>
            ) : null}

            {/* Ficha del envío (courier) o Ficha de recojo en tienda */}
            <section
              aria-label={isRecojo ? 'Ficha de recojo en tienda' : 'Ficha del envío'}
              className="bg-white border border-op-border rounded-xl p-4 sm:p-5 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#F3F4F6]">
                <h2 className={`${cardH2} inline-flex items-center gap-1.5`}>
                  {isRecojo ? (
                    <Store className="w-3.5 h-3.5 text-[#072C2C]" aria-hidden="true" />
                  ) : (
                    <Package className="w-3.5 h-3.5 text-[#072C2C]" aria-hidden="true" />
                  )}
                  <span>{isRecojo ? 'Ficha de recojo en tienda' : 'Ficha del envío'}</span>
                </h2>
                {!isRecojo && shipment ? (
                  <span className="text-[11px] font-semibold text-[#072C2C]">
                    {carrierLabel(displayCarrier)}
                  </span>
                ) : null}
              </div>
              {isRecojo ? (
                <div className="text-[12px] divide-y divide-[#F3F4F6]">
                  <div className="flex justify-between gap-3 py-1.5">
                    <span className="text-op-muted">Modalidad</span>
                    <span className="font-semibold text-op-text text-right">
                      Recojo presencial en tienda
                    </span>
                  </div>
                  <div className="flex justify-between gap-3 py-1.5">
                    <span className="text-op-muted">Sede de recojo</span>
                    <span className="font-semibold text-op-text text-right">
                      {shipment?.destination || 'Tienda FUSE · Los Olivos (Oficina 3)'}
                    </span>
                  </div>
                  <div className="flex justify-between items-center gap-3 pt-2">
                    <span className="text-op-muted">Costo de envío</span>
                    <span className="rounded-md bg-[#EDEADE] px-2.5 py-1 font-mono num-tabular font-bold text-[13px] text-[#072C2C]">
                      S/ 0.00 (sin flete)
                    </span>
                  </div>
                </div>
              ) : shipment ? (
                <div className="text-[12px] divide-y divide-[#F3F4F6]">
                  <div className="flex justify-between gap-3 py-1.5">
                    <span className="text-op-muted">Courier</span>
                    <span className="font-semibold text-op-text text-right">
                      {carrierLabel(displayCarrier)}
                    </span>
                  </div>
                  {isOlvaAgencyMode ? (
                    <>
                      <div className="flex justify-between gap-3 py-1.5">
                        <span className="text-op-muted">Modalidad</span>
                        <span className="font-semibold text-[#072C2C] text-right">
                          Olva Tienda / Agente
                        </span>
                      </div>
                      <div className="flex justify-between gap-3 py-1.5">
                        <span className="text-op-muted">Agencia Olva</span>
                        <span
                          data-testid="ficha-olva-agency"
                          className="font-semibold text-op-text text-right line-clamp-2 max-w-[65%]"
                          title={olvaAgencyAddress ? `${olvaAgencyName} — ${olvaAgencyAddress}` : olvaAgencyName}
                        >
                          {olvaAgencyName || 'Por confirmar'}
                        </span>
                      </div>
                    </>
                  ) : null}
                  <div className="flex justify-between gap-3 py-1.5">
                    <span className="text-op-muted">Bulto</span>
                    <span className="font-semibold text-op-text text-right">{fichaBulto}</span>
                  </div>
                  <div className="flex justify-between gap-3 py-1.5">
                    <span className="text-op-muted">Origen</span>
                    <span className="font-semibold text-op-text text-right truncate max-w-[65%]" title={shipment.origin}>
                      {shipment.origin}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3 py-1.5">
                    <span className="text-op-muted">Destino</span>
                    <span className="font-semibold text-op-text text-right line-clamp-2 max-w-[65%]" title={shipment.destination}>
                      {shipment.destination}
                    </span>
                  </div>
                  <div className="flex justify-between items-center gap-3 pt-2">
                    <span className="text-op-muted">Flete courier</span>
                    <span className="rounded-md bg-[#EDEADE] px-2.5 py-1 font-mono num-tabular font-bold text-[14px] text-[#072C2C]">
                      {fichaFlete}
                    </span>
                  </div>
                </div>
              ) : (
                <p className="text-[12px] text-op-muted">
                  Sin envío registrado.
                </p>
              )}
            </section>

            {/* T22 — «Seguimiento del envío» (el timeline del envío): SOLO para envíos por courier */}
            {!isRecojo ? (
              <section
                aria-label="Seguimiento del envío"
                data-testid="tracking-card"
                className="bg-white border border-op-border rounded-xl p-4 sm:p-5 flex-1 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#F3F4F6]">
                  <h2 className={`${cardH2} inline-flex items-center gap-1.5`}>
                    <Truck className="w-3.5 h-3.5 text-[#072C2C]" aria-hidden="true" />
                    <span>Seguimiento del envío</span>
                  </h2>
                  <p className="text-[11px] text-op-muted">
                    {carrierLabel(tracking?.carrier || displayCarrier)}
                    {tracking?.guideNumber || order.shippingGuideNumber ? (
                      <>
                        {' · Guía '}
                        <span className="font-mono font-semibold text-op-text">
                          {(tracking?.carrier || displayCarrier) === 'olva'
                            ? formatOlvaGuideNumber(tracking?.guideNumber || order.shippingGuideNumber)
                            : tracking?.guideNumber || order.shippingGuideNumber}
                        </span>
                      </>
                    ) : null}
                  </p>
                </div>
                {shipment && (shipment.boxFit || shipment.carrier === 'shalom') ? (
                  <BoxFitNotice
                    boxFit={shipment.boxFit}
                    packageTier={shipment.packageTier}
                    onManualRegister={() => setRegModalOpen(true)}
                  />
                ) : null}
                {(() => {
                  const guideForOlva = formattedGuideNumber || (tracking?.guideNumber ? formatOlvaGuideNumber(tracking.guideNumber) : '');
                  const olvaExternalUrl =
                    displayCarrier === 'olva' && guideForOlva
                      ? trackingMeta?.trackingUrl || buildOlvaTrackingUrl(guideForOlva, order.orderNumber)
                      : null;
                  return olvaExternalUrl ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={olvaExternalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid="olva-tracking-external-link"
                        className={`h-8 px-3 rounded-lg border border-op-border bg-white hover:bg-op-bg text-[11px] font-bold text-[#072C2C] inline-flex items-center gap-1.5 transition ${focusCls}`}
                      >
                        <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>Ver seguimiento en Olva ({guideForOlva})</span>
                      </a>
                    </div>
                  ) : null;
                })()}
                <div className="flex flex-wrap items-center gap-2">
                  {tracking?.statusLabel ? (
                    <p
                      data-testid="tracking-status"
                      className="inline-flex items-center rounded-full bg-emerald-100 text-emerald-800 px-2.5 py-0.5 text-[11px] font-bold"
                    >
                      {tracking.statusLabel}
                    </p>
                  ) : null}
                  {tracking?.source === 'fuse_x_olva_extension' ? (
                    <span
                      data-testid="olva-extension-synced-badge"
                      className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 text-[11px] font-semibold text-sky-800"
                    >
                      <span>Sincronizado vía FUSE × Olva</span>
                      {tracking.syncedAt ? (
                        <span className="text-sky-700 font-mono text-[10px]">
                          · {fmtMoment(tracking.syncedAt)}
                        </span>
                      ) : null}
                    </span>
                  ) : null}
                </div>
                {tracking?.estimatedDelivery ? (
                  <p className="text-[12px] text-op-muted">
                    Entrega estimada: {fmtMoment(tracking.estimatedDelivery)}
                  </p>
                ) : null}
                {(tracking?.events || []).length > 0 ? (
                  <ol className="relative space-y-2.5 pl-3 border-l border-emerald-200">
                    {(tracking!.events || []).map((ev, i) => (
                      <li
                        key={`tr-${i}`}
                        data-testid="tracking-event"
                        className="relative flex gap-3 text-[12px]"
                      >
                        <span
                          aria-hidden="true"
                          className={`absolute -left-[17px] top-1.5 h-2 w-2 rounded-full ${
                            i === 0 ? 'bg-emerald-600' : 'bg-neutral-300'
                          }`}
                        />
                        <span className="w-[96px] shrink-0 font-mono num-tabular text-[11px] text-op-muted">
                          {fmtMoment(ev.at)}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="font-semibold text-op-text leading-snug">{ev.description}</p>
                          {ev.location ? (
                            <p className="text-[11px] text-op-muted">{ev.location}</p>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ol>
                ) : !tracking && trackingMeta?.reason === 'bloqueado_por_waf' ? (
                  <p
                    data-testid="tracking-waf-blocked"
                    className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-[12px] text-amber-900 leading-relaxed"
                  >
                    Olva bloquea la consulta automática desde el servidor. Abre el seguimiento oficial en tu navegador; con la extensión FUSE × Olva instalada se sincronizará automáticamente aquí.
                  </p>
                ) : (
                  <p
                    data-testid="tracking-empty"
                    className="rounded-lg border border-dashed border-[#E5E7EB] bg-[#F9FAFB] px-3 py-2.5 text-[12px] text-op-muted text-center"
                  >
                    Aún sin eventos del courier
                  </p>
                )}
              </section>
            ) : null}
          </div>
        </div>

        {/* Diálogo de historial — sobre el Modal base (z-[1000], sin desbordes) */}
        {histOpen ? (
          <Modal
            title={
              <>
                Historial de la venta ·{' '}
                <span className="font-mono text-[#00D4AA]">{order.orderNumber}</span>
              </>
            }
            size="lg"
            onClose={closeHist}
            data-testid="hist-dialog"
            footer={
              <p className="text-[10px] text-op-muted text-left">
                Eventos reales: creación del pedido, observaciones del equipo, seguimiento
                del courier y auditoría del sistema.
              </p>
            }
          >
            <ul>
              {histItems.length === 0 ? (
                <li className="px-5 py-4 text-[12px] text-op-muted">
                  Aún sin eventos registrados para este pedido.
                </li>
              ) : (
                histItems.map((it, i) => (
                  <li
                    key={`h-${i}`}
                    data-testid="hist-event"
                    className="flex gap-3 items-center px-5 py-3 border-b border-[#F3F4F6] text-[12px] last:border-b-0"
                  >
                    <span className="w-[128px] shrink-0 text-op-muted font-mono num-tabular">
                      {fmtFechaHora(it.when)}
                    </span>
                    <div className="flex-1 min-w-0">
                      <strong className="block text-op-text">{historyText(it.what)}</strong>
                      <span className="text-op-muted text-[11px]">{historyActor(it.who)}</span>
                    </div>
                    <span
                      className={`seed-tag shrink-0 ${
                        it.source === 'Usuario'
                          ? 'bg-[#EDEADE] text-[#072C2C]'
                          : 'bg-[#E5E7EB] text-neutral-700'
                      }`}
                    >
                      {it.source}
                    </span>
                  </li>
                ))
              )}
            </ul>
          </Modal>
        ) : null}

        {/* Diálogo de mensaje al cliente — datos reales del envío (F3), Modal base */}
        {msgOpen ? (
          <Modal
            title={
              <>
                Mensaje para el cliente ·{' '}
                <span className="font-mono text-[#00D4AA]">{order.orderNumber}</span>
              </>
            }
            size="md"
            onClose={closeMsg}
            data-testid="client-message-dialog"
          >
            <p className="text-[11px] uppercase tracking-wider text-op-muted font-semibold mb-2">
              Mensaje listo para enviar con los datos del pedido
            </p>
            <p
              data-testid="client-message-text"
              className="text-[13px] leading-relaxed text-op-text bg-op-bg border border-op-border rounded-lg p-3 whitespace-pre-wrap"
            >
              {clientMessage}
            </p>
            <div className="flex flex-wrap items-center gap-2 mt-4">
              <button
                data-testid="copy-message"
                onClick={copyMessage}
                className={`h-9 px-3.5 rounded-md bg-op-success hover:bg-emerald-700 text-white text-[12px] font-bold inline-flex items-center gap-2 ${focusCls}`}
              >
                {msgCopied ? (
                  <>
                    <Check size={14} aria-hidden="true" />
                    Mensaje copiado
                  </>
                ) : (
                  <>
                    <Copy size={14} aria-hidden="true" />
                    Copiar mensaje
                  </>
                )}
              </button>
              {hasWhatsApp ? (
                <a
                  data-testid="whatsapp-message"
                  href={waHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`h-9 px-3.5 rounded-md border border-op-border bg-white hover:bg-op-bg text-[12px] font-bold text-op-text inline-flex items-center gap-2 ${focusCls}`}
                >
                  <MessageSquare size={14} aria-hidden="true" />
                  Enviar por WhatsApp
                </a>
              ) : (
                /* T28 — sin teléfono REAL no hay enlace: estado honesto en
                   lugar de un wa.me armado con un número inventado. */
                <span
                  data-testid="whatsapp-message-missing"
                  className="h-9 px-3.5 rounded-md border border-dashed border-[#D1D5DB] bg-[#F3F4F6] text-[12px] font-bold text-neutral-400 inline-flex items-center gap-2 cursor-not-allowed"
                >
                  <MessageSquare size={14} aria-hidden="true" />
                  Sin teléfono — WhatsApp no disponible
                </span>
              )}
            </div>
            <p className="text-[11px] text-op-muted mt-3">
              {hasWhatsApp
                ? `WhatsApp al ${displayPhone}`
                : 'Sin teléfono registrado: copia el mensaje manualmente.'}
            </p>
          </Modal>
        ) : null}
        {/* Diálogo de rótulo 4×6 — Modal base; imprime SOLO la etiqueta */}
        {rotuloOpen ? (
          <>
            <style>{`
@media print {
  @page { size: 4in 6in; margin: 0; }
  html, body {
    width: 4in !important;
    height: 6in !important;
    max-height: 6in !important;
    overflow: hidden !important;
    margin: 0 !important;
    padding: 0 !important;
    background: #ffffff !important;
  }
  body * { visibility: hidden !important; }
  #rotulo-print, #rotulo-print * { visibility: visible !important; }
  #rotulo-print {
    position: fixed !important;
    top: 0 !important;
    left: 0 !important;
    width: 4in !important;
    height: 6in !important;
    max-height: 6in !important;
    margin: 0 !important;
    box-sizing: border-box !important;
    overflow: hidden !important;
    page-break-before: avoid !important;
    page-break-after: avoid !important;
    break-after: avoid !important;
  }
}
`}</style>
            <Modal
              title={
                <>
                  Rótulo de envío 4×6 ·{' '}
                  <span className="font-mono text-[#00D4AA]">{order.orderNumber}</span>
                </>
              }
              size="md"
              onClose={closeRotulo}
              data-testid="rotulo-dialog"
              footer={
                <>
                  <p className="mr-auto text-[10px] text-op-muted text-left">
                    Imprime solo la etiqueta 4×6 in (el resto de la página no se imprime).
                  </p>
                  <button
                    data-testid="print-rotulo"
                    onClick={() => window.print()}
                    className={`h-9 px-4 rounded-md bg-op-success hover:bg-emerald-700 text-white text-[12px] font-bold inline-flex items-center gap-2 ${focusCls}`}
                  >
                    <Printer size={14} aria-hidden="true" />
                    Imprimir rótulo
                  </button>
                </>
              }
            >
              {/* Etiqueta 4×6 in (384×576 px @96dpi) con datos reales del pedido */}
              <div
                id="rotulo-print"
                data-testid="rotulo-print"
                className="mx-auto bg-white text-black border border-black flex flex-col gap-1.5 p-2.5"
                style={{
                  width: '384px',
                  height: '576px',
                  overflow: 'hidden',
                  fontFamily: 'Arial, Helvetica, sans-serif',
                }}
              >
                <div className="border-2 border-black px-2 py-1.5 flex items-center justify-between gap-2">
                  <b className="text-[15px] tracking-wide">{carrierLabel(displayCarrier)}</b>
                  <span className="text-[10px] font-bold text-right leading-tight">
                    RÓTULO DE ENVÍO 4×6
                    <br />
                    PEDIDO {order.orderNumber}
                  </span>
                </div>
                <div className="border-2 border-black px-2 py-1.5">
                  <div className="text-[9px] uppercase tracking-wider text-neutral-500">
                    Destino
                  </div>
                  <div className="text-[14px] font-bold leading-tight">
                    {shipment?.destination || '—'}
                  </div>
                </div>
                <div className="flex justify-between gap-2 text-[11px] leading-tight">
                  <div className="min-w-0">
                    <div className="text-[9px] uppercase tracking-wider text-neutral-500">
                      Destinatario
                    </div>
                    <div className="truncate">{order.customerName}</div>
                  </div>
                  <div className="text-right">
                    <div className="text-[9px] uppercase tracking-wider text-neutral-500">
                      Teléfono
                    </div>
                    <div className="font-mono">
                      {shipment?.customerPhone || 'Sin teléfono'}
                    </div>
                  </div>
                </div>
                <div className="flex justify-between gap-2 text-[11px] leading-tight">
                  <div>
                    <div className="text-[9px] uppercase tracking-wider text-neutral-500">
                      Documento
                    </div>
                    <div className="font-mono">{order.customerDniRuc || '—'}</div>
                  </div>
                  <div className="text-right">
                    <div className="text-[9px] uppercase tracking-wider text-neutral-500">
                      Fecha
                    </div>
                    <div className="font-mono">
                      {fmtFechaHora(order.shopifyCreatedAt || order.paidAt)}
                    </div>
                  </div>
                </div>
                <div className="flex justify-between gap-2 text-[11px] leading-tight">
                  <div className="min-w-0">
                    <div className="text-[9px] uppercase tracking-wider text-neutral-500">
                      Origen
                    </div>
                    <div className="truncate">{shipment?.origin || ORIGIN_NAME}</div>
                  </div>
                  <div className="text-right">
                    <div className="text-[9px] uppercase tracking-wider text-neutral-500">
                      Courier
                    </div>
                    <div>{carrierLabel(displayCarrier)}</div>
                  </div>
                </div>
                <div className="border-2 border-dashed border-black px-2 py-1 text-center">
                  <div className="text-[9px] uppercase tracking-wider text-neutral-500">
                    Guía
                  </div>
                  <div className="text-[15px] font-bold leading-tight">
                    {hasRealGuide ? `Guía: ${formattedGuideNumber}` : 'Guía: pendiente'}
                  </div>
                </div>
                <div className="text-center mt-auto">
                  <div
                    className="flex justify-center"
                    dangerouslySetInnerHTML={{ __html: code39Svg(rotuloBarcodeValue) }}
                  />
                  <div className="text-[13px] font-bold font-mono tracking-wide">
                    {rotuloBarcodeValue}
                  </div>
                  <div className="text-[9px] uppercase tracking-wider text-neutral-500">
                    {hasRealGuide
                      ? `Código de guía · Pedido ${order.orderNumber}`
                      : 'Código de pedido · Guía: pendiente'}
                  </div>
                </div>
                <div className="border-t border-black pt-[3px] flex justify-between text-[9px] text-neutral-600">
                  <span>FUSE Apparel</span>
                  <span className="font-mono">
                    {order.orderNumber} · {fmtFechaHora(order.shopifyCreatedAt || order.paidAt)}
                  </span>
                </div>
              </div>
            </Modal>
          </>
        ) : null}

        {/* T17 — Modal unificado: registrar guía emitida fuera de FUSE */}
        {regModalOpen && order ? (
          <Modal
            title="Registrar guía manual"
            subtitle={`Pedido ${order.orderNumber} · respaldo de la fase de la courier`}
            size="md"
            onClose={closeRegisterGuide}
            data-testid="register-guide-dialog"
            footer={
              <>
                <button
                  onClick={closeRegisterGuide}
                  disabled={regBusy}
                  className={`h-9 px-4 rounded-md border border-op-border bg-white hover:bg-op-bg text-[12px] font-bold text-op-text disabled:opacity-50 ${focusCls}`}
                >
                  Cancelar
                </button>
                <button
                  data-testid="register-guide-next"
                  onClick={() => {
                    setRegError(null);
                    setRegConfirmOpen(true);
                  }}
                  disabled={!regCanContinue}
                  className={`h-9 px-4 rounded-md bg-[#16A34A] hover:bg-[#15803D] text-white text-[12px] font-bold disabled:opacity-50 disabled:cursor-not-allowed ${focusCls}`}
                >
                  Continuar
                </button>
              </>
            }
          >
            <p className="text-[13px] leading-relaxed text-op-text">
              <strong>Si la courier te dio la guía por fuera</strong> (en su portal, por WhatsApp
              o en el local), anótala aquí para continuar con el pedido.
            </p>
            <p className="text-[12px] text-op-muted mt-2">
              {regNeedsPin
                ? 'Al guardar, el pedido queda con su guía y PIN reales, se registra quién la anotó y cuándo, y podrás avanzar al alistado y al despacho.'
                : 'Al guardar, el pedido queda con su guía real, se registra quién la anotó y cuándo, y podrás avanzar al alistado y al despacho.'}
            </p>
            <label
              htmlFor="register-guide-number"
              className={`block ${labelCls} mt-4 mb-1.5`}
            >
              Número de guía
            </label>
            <input
              id="register-guide-number"
              data-testid="register-guide-number"
              value={regGuide}
              onChange={(e) => setRegGuide(e.target.value)}
              placeholder="p. ej. 46003610-26"
              autoComplete="off"
              className="w-full h-9 border border-op-border rounded-lg px-3 text-[13px] font-mono text-op-text bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
            />
            {regNeedsPin ? (
              <>
                <label
                  htmlFor="register-guide-pin"
                  className={`block ${labelCls} mt-3 mb-1.5`}
                >
                  Código Shalom (4 caracteres)
                </label>
                <input
                  id="register-guide-pin"
                  data-testid="register-guide-pin"
                  value={regPin}
                  onChange={(e) =>
                    setRegPin(e.target.value.replace(/[^A-Za-z0-9]/g, '').slice(0, 4))
                  }
                  maxLength={4}
                  placeholder="4 caracteres, p. ej. P7H7"
                  autoComplete="off"
                  className="w-full h-9 border border-op-border rounded-lg px-3 text-[13px] font-mono text-op-text bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
                />
                {regPinValid ? (
                  <p className="text-[10px] text-op-muted mt-1.5">
                    El Código son los 4 caracteres alfanuméricos que devolvió el portal de Shalom (p. ej. P7H7).
                  </p>
                ) : (
                  <p
                    role="alert"
                    data-testid="register-guide-pin-error"
                    className="text-[10px] font-semibold text-[#DC2626] mt-1.5"
                  >
                    El Código debe tener 4 caracteres (letras y números), p. ej. P7H7.
                  </p>
                )}

                <label
                  htmlFor="register-guide-shalom-clave"
                  className={`block ${labelCls} mt-3 mb-1.5`}
                >
                  Clave Shalom (4 dígitos)
                </label>
                <input
                  id="register-guide-shalom-clave"
                  data-testid="register-guide-shalom-clave"
                  inputMode="numeric"
                  value={regShalomClave}
                  onChange={(e) =>
                    setRegShalomClave(e.target.value.replace(/\D/g, '').slice(0, 4))
                  }
                  maxLength={4}
                  placeholder="4 dígitos, p. ej. 4827"
                  autoComplete="off"
                  className="w-full h-9 border border-op-border rounded-lg px-3 text-[13px] font-mono text-op-text bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
                />
                {regShalomClaveValid ? (
                  <p className="text-[10px] text-op-muted mt-1.5">
                    Clave manual de 4 dígitos registrada en Shalom (distinta del código; no repetidos, consecutivos ni año 1900-2100).
                  </p>
                ) : (
                  <p
                    role="alert"
                    data-testid="register-guide-shalom-clave-error"
                    className="text-[10px] font-semibold text-[#DC2626] mt-1.5"
                  >
                    {regShalomClaveValidation.error}
                  </p>
                )}
              </>
            ) : null}
            {regError ? (
              <p
                role="alert"
                data-testid="register-guide-error"
                className="text-[11px] font-semibold text-[#DC2626] mt-3"
              >
                {regError}
              </p>
            ) : null}
          </Modal>
        ) : null}

        {/* Confirmación SUCCESS antes de registrar la guía manual */}
        {regConfirmOpen && order ? (
          <ConfirmationDialog
            isOpen
            onClose={() => setRegConfirmOpen(false)}
            onConfirm={submitRegisterGuide}
            title="Confirmar registro manual de guía"
            message={
              <>
                Se guardará la guía <strong>{regGuide.trim()}</strong>
                {regNeedsPin && regPin ? (
                  <>
                    {' '}
                    con código <strong>{regPin}</strong>
                  </>
                ) : null}
                {regNeedsPin && regShalomClave ? (
                  <>
                    {' '}
                    y clave Shalom <strong>{regShalomClave}</strong>
                  </>
                ) : null}{' '}
                para el pedido <strong>{order.orderNumber}</strong>. Quedará registrada con tu
                nombre y hora, la tarjeta {regNeedsPin ? 'Guía · PIN' : 'Guía'} mostrará esta guía
                real y el pedido podrá seguir al alistado y al despacho. ¿Confirmar?
              </>
            }
            confirmText="Registrar guía"
            cancelText="Cancelar"
            variant="success"
            isLoading={regBusy}
          />
        ) : null}

        {/* Confirmación reutilizable — Eliminar comentario (botón danger, artboard) */}
        {obsToDelete ? (
          <ConfirmationDialog
            isOpen
            onClose={() => setObsToDelete(null)}
            onConfirm={() => {
              const target = obsToDelete;
              setObsToDelete(null);
              if (target) void deleteObservation(target.id);
            }}
            title="Eliminar comentario"
            message={`¿Eliminar la observación de ${obsToDelete.authorName}? Esta acción queda registrada en el historial.`}
            confirmText="Eliminar"
            cancelText="Cancelar"
            variant="danger"
          />
        ) : null}

        {/* T15 — Confirmación SUCCESS de la cotización (consecuencia visible) */}
        {flowDialog === 'confirm-quote' && heroConfirmCopy ? (
          <ConfirmationDialog
            isOpen
            onClose={() => setFlowDialog(null)}
            onConfirm={confirmQuoteAction}
            title={heroConfirmTitle}
            message={heroConfirmCopy}
            confirmText={heroConfirmOkLabel}
            cancelText="Cancelar"
            variant="success"
            isLoading={actionBusy}
            confirmDisabled={olvaOfficeMissing}
          />
        ) : null}

        {/* T19 / S11 — Confirmación SUCCESS de la emisión o regeneración de guía */}
        {flowDialog === 'emit-guide' ? (
          <ConfirmationDialog
            isOpen
            onClose={() => setFlowDialog(null)}
            onConfirm={confirmEmitGuide}
            title={emitGuideConfirmTitle}
            message={emitGuideConfirmCopy}
            confirmText={emitGuideConfirmOkLabel}
            cancelText="Cancelar"
            variant="success"
            isLoading={actionBusy}
            confirmDisabled={
              (envioCarrier === 'olva' &&
                scopedOlvaUbigeos.length > 0 &&
                !effectiveOlvaUbigeoId) ||
              (envioCarrier === 'shalom' &&
                (!shalomSelectedAgencyId || !shalomEmitClaveValidation.valid))
            }
          >
            {envioCarrier === 'shalom' && shipment ? (
              <div className="space-y-2.5 text-left text-[12px] bg-[#F8FAFC] border border-op-border rounded-lg p-3">
                <div>
                  <p className="text-[10px] uppercase tracking-wider font-bold text-op-muted">
                    Referencia del cliente
                  </p>
                  <p className="text-[12px] font-semibold text-op-text mt-0.5 leading-snug">
                    {shipment.destinationAddress || shipment.destination}
                  </p>
                </div>
                <div>
                  <label
                    htmlFor="shalom-emit-origin-agency"
                    className="block text-[10px] uppercase tracking-wider font-bold text-op-muted mb-1"
                  >
                    Origen Shalom (confirmar o cambiar)
                  </label>
                  <select
                    id="shalom-emit-origin-agency"
                    data-testid="select-shalom-origin-agency"
                    value={shalomOriginAgencyId}
                    onChange={(e) => setShalomOriginAgencyId(e.target.value)}
                    className="h-9 w-full rounded-md border border-op-border bg-white px-2.5 text-[12px] font-semibold text-op-text focus:outline-none focus:ring-2 focus:ring-[#072C2C]"
                  >
                    {SHALOM_ORIGIN_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="shalom-emit-payment-mode"
                    className="block text-[10px] uppercase tracking-wider font-bold text-op-muted mb-1"
                  >
                    Pago del flete Shalom
                  </label>
                  {isShippingAlreadyPaid ? (
                    <div
                      data-testid="select-shalom-payment-mode"
                      className="h-9 w-full rounded-md border border-emerald-200 bg-emerald-50 px-2.5 text-[12px] font-semibold text-emerald-800 flex items-center justify-between"
                    >
                      <span>✓ Flete pagado (cubre FUSE · REMITENTE)</span>
                      <span className="font-mono">S/ {effectivePaidShippingAmountPen.toFixed(2)}</span>
                    </div>
                  ) : (
                    <select
                      id="shalom-emit-payment-mode"
                      data-testid="select-shalom-payment-mode"
                      value={effectiveShippingPaymentMode}
                      onChange={(e) => {
                        shippingPaymentModeManualRef.current = order?.id ?? null;
                        setShippingPaymentMode(e.target.value as 'PREPAID' | 'DESTINATION');
                      }}
                      className="h-9 w-full rounded-md border border-op-border bg-white px-2.5 text-[12px] font-semibold text-op-text focus:outline-none focus:ring-2 focus:ring-[#072C2C]"
                    >
                      <option value="DESTINATION">Pago en destino (paga el cliente · DESTINO)</option>
                      <option value="PREPAID">Flete pagado (cubre FUSE · REMITENTE)</option>
                    </select>
                  )}
                </div>
                <div>
                  <label
                    htmlFor="shalom-agency-search"
                    className="block text-[10px] uppercase tracking-wider font-bold text-op-muted mb-1"
                  >
                    Sucursal Shalom destino (confirmar o cambiar)
                  </label>
                  {shalomSuggestedAgencyLabel ? (
                    <p className="text-[11px] font-semibold text-emerald-700 mb-1.5">
                      ✓ Sugerida: {shalomSuggestedAgencyLabel}
                    </p>
                  ) : (
                    <p className="text-[11px] font-semibold text-amber-700 mb-1.5">
                      Selecciona la sucursal Shalom donde recogerá el cliente:
                    </p>
                  )}
                  <SearchableCombobox
                    id="shalom-agency-search"
                    testId="select-shalom-agency"
                    value={shalomSelectedAgencyId}
                    onChange={setShalomSelectedAgencyId}
                    placeholder="Seleccionar sucursal Shalom…"
                    searchPlaceholder="Buscar sucursal (ej. Santa Clara, Ate, Arequipa, Trujillo…)"
                    emptyText="No se encontraron sucursales Shalom"
                    options={SHALOM_DEST_AGENCIES.map((a) => ({
                      value: String(a.id),
                      label: a.label,
                      searchKey: a.searchKey,
                    }))}
                  />
                  {shalomAddressHint ? (
                    <div
                      data-testid="shalom-emit-hint-chip"
                      className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px]"
                    >
                      <span className="text-op-muted font-semibold">
                        Sugerido desde dirección: {shalomAddressHint}
                      </span>
                      {shalomHintMatches.map((m) => {
                        const selected = shalomSelectedAgencyId === String(m.id);
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => setShalomSelectedAgencyId(String(m.id))}
                            className={`rounded-full px-2 py-0.5 font-semibold border transition cursor-pointer ${
                              selected
                                ? 'bg-emerald-600 text-white border-emerald-600'
                                : 'bg-white hover:bg-emerald-50 text-[#072C2C] border-op-border'
                            }`}
                          >
                            {selected ? `✓ ${m.name}` : `Usar ${m.name} · ${m.district}`}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
                <div>
                  <label
                    htmlFor="shalom-emit-clave"
                    className="block text-[10px] uppercase tracking-wider font-bold text-op-muted mb-1"
                  >
                    Clave Shalom (4 dígitos) <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="shalom-emit-clave"
                    data-testid="input-shalom-emit-clave"
                    type="text"
                    inputMode="numeric"
                    maxLength={4}
                    value={shalomEmitClave}
                    onChange={(e) =>
                      setShalomEmitClave(e.target.value.replace(/\D/g, '').slice(0, 4))
                    }
                    placeholder="Ej. 4827"
                    autoComplete="off"
                    className="h-9 w-full rounded-md border border-op-border bg-white px-2.5 text-[13px] font-mono text-op-text focus:outline-none focus:ring-2 focus:ring-[#072C2C]"
                  />
                  {shalomEmitClave.length > 0 && !shalomEmitClaveValidation.valid ? (
                    <p role="alert" className="text-[11px] font-semibold text-red-600 mt-1">
                      {shalomEmitClaveValidation.error}
                    </p>
                  ) : (
                    <p className="text-[10px] text-op-muted mt-1">
                      Obligatoria para Shalom: 4 dígitos manuales de recojo en agencia (distinta del código Shalom; no repetidos, consecutivos ni año 1900-2100).
                    </p>
                  )}
                </div>
              </div>
            ) : null}
            {envioCarrier === 'olva' && shipment ? (
              <div className="space-y-2.5 text-left text-[12px] bg-[#F8FAFC] border border-op-border rounded-lg p-3">
                <div>
                  <p className="text-[10px] uppercase tracking-wider font-bold text-op-muted">
                    Dirección de entrega (domicilio)
                  </p>
                  <p className="text-[12px] font-semibold text-op-text mt-0.5 leading-snug">
                    {quoteDeliveryAddress || shipment.destinationAddress || shipment.destination}
                  </p>
                  {Array.isArray(shipment.destCoords) &&
                  (shipment.destCoords[0] !== ORIGIN_COORDS[0] ||
                    shipment.destCoords[1] !== ORIGIN_COORDS[1]) ? (
                    <span className="inline-flex items-center mt-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                      ✓ Geolocalización verificada ({shipment.destCoords[0].toFixed(4)},{' '}
                      {shipment.destCoords[1].toFixed(4)})
                    </span>
                  ) : null}
                </div>

                <div>
                  <label
                    htmlFor="olva-ubigeo-search"
                    className="block text-[10px] uppercase tracking-wider font-bold text-op-muted mb-1"
                  >
                    Distrito / Ubigeo Olva (confirmar o corregir)
                  </label>
                  {olvaUbigeoLoading ? (
                    <p className="text-[11px] text-op-muted">Cargando catálogo oficial de Olva…</p>
                  ) : effectiveOlvaUbigeoId ? (
                    <p
                      data-testid="olva-confirmed-ubigeo"
                      className="text-[12px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-2.5 py-1.5"
                    >
                      ✓ Distrito confirmado:{' '}
                      {olvaUbigeos.find((u) => u.ubigeoId === effectiveOlvaUbigeoId)?.label ||
                        olvaSuggestedLabel ||
                        effectiveOlvaUbigeoId}
                    </p>
                  ) : (
                    <>
                      {scopedOlvaUbigeos.length > 0 ? (
                        <p className="text-[11px] font-semibold text-amber-700 mb-1.5">
                          {olvaLimaCallaoOnly
                            ? 'No se detectó distrito único de Lima/Callao automáticamente. Selecciónalo aquí:'
                            : 'No se detectó distrito único automáticamente. Selecciónalo aquí:'}
                        </p>
                      ) : null}
                      {scopedOlvaUbigeos.length > 0 ? (
                        <div className="space-y-1.5">
                          {olvaLimaCallaoOnly ? (
                            <p
                              data-testid="olva-lima-callao-hint"
                              className="text-[10px] font-semibold text-[#072C2C] bg-[#EDEADE]/70 border border-op-border rounded px-2 py-1"
                            >
                              Filtro activo: solo distritos de Lima y Callao (cotización Lima/Callao)
                            </p>
                          ) : null}
                          <input
                            id="olva-ubigeo-search"
                            type="text"
                            value={olvaUbigeoQuery}
                            onChange={(e) => setOlvaUbigeoQuery(e.target.value)}
                            placeholder={
                              olvaLimaCallaoOnly
                                ? 'Buscar distrito de Lima o Callao (ej. Ate, Surco, Callao…)'
                                : 'Buscar distrito (ej. Ate, Surco, Los Olivos…)'
                            }
                            className="w-full h-8 rounded-md border border-op-border bg-white px-2.5 text-[12px] text-op-text focus:outline-none focus:ring-2 focus:ring-[#072C2C]"
                          />
                          <select
                            data-testid="select-olva-ubigeo"
                            value={effectiveOlvaUbigeoId}
                            onChange={(e) => {
                              olvaManualUbigeoRef.current = true;
                              setOlvaSelectedUbigeoId(e.target.value);
                            }}
                            className="w-full h-9 rounded-md border border-op-border bg-white px-2 text-[12px] text-op-text font-medium focus:outline-none focus:ring-2 focus:ring-[#072C2C]"
                          >
                            <option value="">— Selecciona un distrito Olva —</option>
                            {filterOlvaUbigeoOptions({
                              items: olvaUbigeos,
                              query: olvaUbigeoQuery,
                              selectedUbigeoId: effectiveOlvaUbigeoId,
                              limaCallaoOnly: olvaLimaCallaoOnly,
                            }).map((u) => (
                              <option key={u.ubigeoId} value={u.ubigeoId}>
                                {u.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : null}
                    </>
                  )}
                </div>
              </div>
            ) : null}
          </ConfirmationDialog>
        ) : null}

        {/* Alistado: campo de NOMBRE con sugerencias reales */}
        {flowDialog === 'prepare' ? (
          <ConfirmationDialog
            isOpen
            onClose={() => setFlowDialog(null)}
            onConfirm={confirmPrepareAction}
            title="Alistar pedido"
            message={`Registra el nombre del responsable del alistado de ${order.orderNumber}. El sistema guarda nombre, fecha y hora: sin responsable no avanza.`}
            confirmText="Alistar pedido"
            cancelText="Cancelar"
            variant="success"
            isLoading={actionBusy}
            confirmDisabled={preparedByName.trim().length === 0}
          >
            <label
              htmlFor="prepare-name"
              className="block text-[11px] uppercase tracking-wider text-op-muted font-semibold mb-1.5"
            >
              Nombre del responsable
            </label>
            <input
              id="prepare-name"
              data-testid="prepare-name-input"
              list="preparadores-sugeridos"
              value={preparedByName}
              onChange={(e) => setPreparedByName(e.target.value)}
              placeholder="Selecciona o escribe tu nombre"
              autoComplete="off"
              className="w-full h-9 border border-op-border rounded-lg px-3 text-[13px] text-op-text bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
            />
            {preparerSuggestions.length > 0 ? (
              <datalist id="preparadores-sugeridos">
                {preparerSuggestions.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
            ) : null}
            <p className="text-[10px] text-op-muted mt-1.5">
              {preparerSuggestions.length > 0
                ? 'Sugerencias: nombres reales de alistados anteriores.'
                : 'Aún no hay alistados previos en la tienda: escribe tu nombre.'}
            </p>
          </ConfirmationDialog>
        ) : null}

        {/* Entrega en mostrador: evidencia fotográfica obligatoria + checkbox de DNI físico */}
        {flowDialog === 'deliver-store' ? (
          <ConfirmationDialog
            isOpen
            onClose={() => setFlowDialog(null)}
            onConfirm={confirmDeliverAction}
            title="Entregar en mostrador"
            message={`Confirma la entrega del pedido ${order.orderNumber} en tienda. Queda registrado con tu nombre y hora, y se refleja en BSale como ENTREGADO.`}
            confirmText="Entregar en mostrador"
            cancelText="Cancelar"
            variant="success"
            isLoading={actionBusy}
            confirmDisabled={
              !canConfirmStoreDelivery({
                dniChecked,
                uploadedCount: evidenceUploaded.length,
                busy: actionBusy || evidenceUploading,
              })
            }
          >
            <div className="space-y-3">
              <div className="rounded-lg border border-op-border bg-white p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-[12px] font-bold text-op-text">
                      Evidencia de entrega (obligatoria)
                    </p>
                    <p className="text-[11px] text-op-muted">
                      Foto del acta, DNI o firma · máx {EVIDENCE_MAX_FILES} imágenes de 5 MB c/u.
                    </p>
                  </div>
                  <span className="text-[11px] font-semibold text-op-muted tabular-nums">
                    {evidenceUploaded.length}/{EVIDENCE_MAX_FILES}
                  </span>
                </div>

                <input
                  ref={evidenceInputRef}
                  data-testid="delivery-evidence-input"
                  type="file"
                  accept="image/*"
                  multiple
                  disabled={
                    evidenceUploading ||
                    actionBusy ||
                    evidenceUploaded.length + evidencePendingFiles.length >= EVIDENCE_MAX_FILES
                  }
                  onChange={handleEvidenceFileSelect}
                  className="block w-full text-[12px] text-op-text file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border file:border-op-border file:text-[12px] file:font-semibold file:bg-op-bg file:text-op-text hover:file:bg-neutral-100 disabled:opacity-50"
                />

                {evidencePreviews.length > 0 ? (
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-semibold text-op-muted">
                      Por subir ({evidencePreviews.length}):
                    </p>
                    <div className="grid grid-cols-3 gap-2">
                      {evidencePreviews.map((item, idx) => (
                        <div
                          key={`${item.name}-${idx}`}
                          className="relative rounded border border-op-border bg-op-bg p-1"
                        >
                          <img
                            src={item.url}
                            alt={item.name}
                            className="w-full h-16 object-cover rounded"
                          />
                          <div className="mt-1 flex items-center justify-between gap-1">
                            <span className="text-[10px] text-op-text truncate" title={item.name}>
                              {item.name}
                            </span>
                            <button
                              type="button"
                              onClick={() => removePendingEvidence(idx)}
                              disabled={evidenceUploading}
                              className="text-[10px] font-bold text-red-600 hover:underline shrink-0"
                            >
                              Quitar
                            </button>
                          </div>
                          <span className="block text-[9px] text-op-muted">
                            {formatEvidenceSize(item.size)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    data-testid="upload-evidence-button"
                    disabled={
                      evidenceUploading ||
                      actionBusy ||
                      evidencePendingFiles.length === 0
                    }
                    onClick={() => void handleUploadEvidence()}
                    className="h-8 px-3 rounded-md bg-[#072C2C] hover:bg-[#0A3A3A] text-white text-[12px] font-bold disabled:opacity-50"
                  >
                    {evidenceUploading ? 'Subiendo...' : 'Subir evidencia'}
                  </button>
                  {evidenceUploaded.length === 0 ? (
                    <span className="text-[11px] text-amber-700 font-medium">
                      Sube al menos 1 imagen antes de confirmar.
                    </span>
                  ) : null}
                </div>

                {evidenceUploaded.length > 0 ? (
                  <ul className="space-y-1 pt-1 border-t border-op-border">
                    {evidenceUploaded.map((ev) => (
                      <li
                        key={ev.fileId}
                        className="flex items-center justify-between gap-2 text-[11px] text-emerald-800"
                      >
                        <a
                          href={evidenceDownloadUrl(order.orderNumber, ev.fileId)}
                          target="_blank"
                          rel="noreferrer"
                          className="truncate font-semibold underline hover:text-emerald-950"
                        >
                          {ev.fileName}
                        </a>
                        <span className="text-[10px] text-op-muted shrink-0">
                          {formatEvidenceSize(ev.size)} · Subido
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}

                {evidenceError ? (
                  <p className="text-[11px] text-red-700 font-semibold" role="alert">
                    {evidenceError}
                  </p>
                ) : null}
              </div>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={dniChecked}
                  onChange={(e) => setDniChecked(e.target.checked)}
                  className="w-4 h-4 rounded border-neutral-300 text-[#072C2C] focus:ring-2 focus:ring-[#072C2C] focus:ring-offset-2"
                />
                <span className="text-sm text-neutral-700">
                  Confirmo que el cliente presentó su DNI físico
                </span>
              </label>
            </div>
          </ConfirmationDialog>
        ) : null}

        {/* Despacho: guía real persistida + confirmación física + reflejo en BSale */}
        {flowDialog === 'dispatch' ? (
          <ConfirmationDialog
            isOpen
            onClose={() => setFlowDialog(null)}
            onConfirm={confirmDispatchAction}
            title="Despachar envío"
            message={
              <>
                Se registrará el despacho de <strong>{order.orderNumber}</strong> con la guía{' '}
                <strong>{order.shippingGuideNumber || 'pendiente'}</strong> a nombre de{' '}
                <strong>{order.responsibleName || '—'}</strong>, y se generará el despacho{' '}
                <strong>DC01</strong> en BSale (descuenta stock y bloquea retrocesos operativos).
              </>
            }
            confirmText="Despachar"
            cancelText="Cancelar"
            variant="success"
            isLoading={actionBusy}
            confirmDisabled={!dispatchPhysicalConfirmed}
          >
            <label className="flex items-start gap-2.5 text-[12px] text-op-text cursor-pointer select-none rounded-lg border border-op-border bg-op-bg/50 p-3">
              <input
                type="checkbox"
                data-testid="dispatch-physical-confirm-checkbox"
                checked={dispatchPhysicalConfirmed}
                onChange={(e) => setDispatchPhysicalConfirmed(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-op-border shrink-0"
              />
              <span>
                Confirmo que el paquete <strong>ya fue entregado físicamente al courier</strong> (no
                sigue en tienda).
              </span>
            </label>
          </ConfirmationDialog>
        ) : null}

        {/* Retroceder flujo pre-despacho (sin cruce con BSale) */}
        {flowDialog === 'revert-flow' ? (
          <ConfirmationDialog
            isOpen
            onClose={() => setFlowDialog(null)}
            onConfirm={confirmRevertFlowAction}
            title={
              revertRestoreShipping
                ? 'Volver al flujo de Envío'
                : revertRestorePickup
                  ? 'Volver a Recojo en tienda'
                  : isRecojo
                    ? 'Retroceder flujo de recojo'
                    : 'Retroceder a cotización'
            }
            message={
              <>
                Se regresará <strong>{order.orderNumber}</strong> a la fase inicial sin tocar su
                comprobante en BSale (se guarda respaldo completo en auditoría y se conservan los
                datos del cliente).
                {order.shippingGuideNumber ? (
                  <>
                    {' '}
                    Recuerda anular o descartar la guía anterior{' '}
                    <strong>{formattedGuideNumber}</strong> en{' '}
                    <strong>{carrierLabel(envioCarrier)}</strong>.
                  </>
                ) : null}
              </>
            }
            confirmText={
              revertRestoreShipping
                ? 'Volver a Envío'
                : revertRestorePickup
                  ? 'Volver a Recojo'
                  : 'Confirmar retroceso'
            }
            cancelText="Cancelar"
            variant="warning"
            isLoading={actionBusy}
            confirmDisabled={flowReasonInput.trim().length < 5}
          >
            <label
              htmlFor="revert-flow-reason"
              className="block text-[11px] uppercase tracking-wider text-op-muted font-semibold mb-1.5"
            >
              Motivo del retroceso *
            </label>
            <input
              id="revert-flow-reason"
              data-testid="revert-flow-reason-input"
              value={flowReasonInput}
              onChange={(e) => setFlowReasonInput(e.target.value)}
              placeholder="Ej. Rótulo vencido, cambio de dirección o agencia"
              autoComplete="off"
              className="w-full h-9 border border-op-border rounded-lg px-3 text-[13px] text-op-text bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
            />
            {isSwitchedToPickup && order.shippingFlowState ? (
              <label className="mt-3 flex items-center gap-2 text-[12px] text-op-text cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={revertRestoreShipping}
                  onChange={(e) => setRevertRestoreShipping(e.target.checked)}
                  className="h-4 w-4 rounded border-op-border"
                />
                <span>También volver este pedido a modalidad Envío (Shalom / Olva)</span>
              </label>
            ) : null}
            {isSwitchedToShipping && order.shippingFlowState ? (
              <label className="mt-3 flex items-center gap-2 text-[12px] text-op-text cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={revertRestorePickup}
                  onChange={(e) => setRevertRestorePickup(e.target.checked)}
                  className="h-4 w-4 rounded border-op-border"
                />
                <span>También volver este pedido a Recojo en tienda</span>
              </label>
            ) : null}
            <p className="text-[10px] text-op-muted mt-1.5">
              Mínimo 5 caracteres. Se guarda el respaldo completo en auditoría con tu nombre y hora.
            </p>
          </ConfirmationDialog>
        ) : null}

        {/* Cambiar operativamente cualquier Recojo (49/51) pre-entrega a Envío */}
        {flowDialog === 'switch-to-shipping' ? (
          <ConfirmationDialog
            isOpen
            onClose={() => setFlowDialog(null)}
            onConfirm={confirmSwitchToShippingAction}
            title="Cambiar a Envío (Shalom / Olva)"
            message={
              <>
                <strong>{order.orderNumber}</strong> pasará al flujo de{' '}
                <strong>Envío con courier</strong> (cotizar → emitir guía → alistar → despachar) sin
                anular el comprobante en BSale. Si corresponde cobrar flete, coordínalo aparte con
                el cliente o selecciona pago en destino en la cotización.
              </>
            }
            confirmText="Cambiar a Envío"
            cancelText="Cancelar"
            variant="warning"
            isLoading={actionBusy}
            confirmDisabled={
              flowReasonInput.trim().length < 5 || switchShipAddress.trim().length < 3
            }
          >
            <div className="space-y-3">
              <div>
                <label
                  htmlFor="switch-ship-address"
                  className="block text-[11px] uppercase tracking-wider text-op-muted font-semibold mb-1"
                >
                  Dirección / agencia de destino *
                </label>
                <input
                  id="switch-ship-address"
                  data-testid="switch-ship-address-input"
                  value={switchShipAddress}
                  onChange={(e) => setSwitchShipAddress(e.target.value)}
                  placeholder="Ej. Calle José María Arguedas Mz F Lt 10"
                  autoComplete="off"
                  className="w-full h-9 border border-op-border rounded-lg px-3 text-[13px] text-op-text bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="switch-ship-district"
                    className="block text-[11px] uppercase tracking-wider text-op-muted font-semibold mb-1"
                  >
                    Distrito / ciudad
                  </label>
                  <input
                    id="switch-ship-district"
                    value={switchShipDistrict}
                    onChange={(e) => setSwitchShipDistrict(e.target.value)}
                    placeholder="Ej. San Juan de Miraflores"
                    autoComplete="off"
                    className="w-full h-9 border border-op-border rounded-lg px-3 text-[13px] text-op-text bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
                  />
                </div>
                <div>
                  <label
                    htmlFor="switch-ship-province"
                    className="block text-[11px] uppercase tracking-wider text-op-muted font-semibold mb-1"
                  >
                    Provincia / departamento
                  </label>
                  <input
                    id="switch-ship-province"
                    value={switchShipProvince}
                    onChange={(e) => setSwitchShipProvince(e.target.value)}
                    placeholder="Ej. Lima"
                    autoComplete="off"
                    className="w-full h-9 border border-op-border rounded-lg px-3 text-[13px] text-op-text bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
                  />
                </div>
              </div>
              <div>
                <label
                  htmlFor="switch-ship-reason"
                  className="block text-[11px] uppercase tracking-wider text-op-muted font-semibold mb-1"
                >
                  Motivo del cambio *
                </label>
                <input
                  id="switch-ship-reason"
                  data-testid="switch-ship-reason-input"
                  value={flowReasonInput}
                  onChange={(e) => setFlowReasonInput(e.target.value)}
                  placeholder="Ej. Cliente solicitó envío por Olva/Shalom en lugar de recojo"
                  autoComplete="off"
                  className="w-full h-9 border border-op-border rounded-lg px-3 text-[13px] text-op-text bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
                />
              </div>
            </div>
            <p className="text-[10px] text-op-muted mt-1.5">
              Mínimo 5 caracteres en el motivo. Quedará registrado en auditoría con tu nombre y hora.
            </p>
          </ConfirmationDialog>
        ) : null}

        {/* Solo Dirección/Soporte TI: anular despacho DC01 en BSale y retroceder */}
        {flowDialog === 'void-dispatch-and-revert' ? (
          <ConfirmationDialog
            isOpen
            onClose={() => setFlowDialog(null)}
            onConfirm={confirmVoidDispatchAndRevertAction}
            title="Anular despacho DC01 en BSale y retroceder"
            message={
              <>
                Se anulará <strong>únicamente el despacho BSale</strong>{' '}
                <strong>{order.shippingDispatchSerial || '(activo)'}</strong> vía{' '}
                <code>DELETE /v1/shippings</code> (devuelve el stock a la oficina{' '}
                <strong>sin anular ni tocar la boleta {bsaleDocRef(order)}</strong>) y se regresará{' '}
                <strong>{order.orderNumber}</strong> a la fase inicial con respaldo completo en
                auditoría.
              </>
            }
            confirmText="Anular DC01 y retroceder"
            cancelText="Cancelar"
            variant="danger"
            isLoading={actionBusy}
            confirmDisabled={flowReasonInput.trim().length < 5}
          >
            <label
              htmlFor="void-dispatch-reason"
              className="block text-[11px] uppercase tracking-wider text-op-muted font-semibold mb-1.5"
            >
              Motivo de anulación del despacho DC01 *
            </label>
            <input
              id="void-dispatch-reason"
              data-testid="void-dispatch-reason-input"
              value={flowReasonInput}
              onChange={(e) => setFlowReasonInput(e.target.value)}
              placeholder="Ej. Marcado como despachado por error; el paquete sigue en tienda"
              autoComplete="off"
              className="w-full h-9 border border-op-border rounded-lg px-3 text-[13px] text-op-text bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
            />
            <p className="text-[10px] text-op-muted mt-1.5">
              Acción exclusiva de Dirección / Soporte TI. Mínimo 5 caracteres.
            </p>
          </ConfirmationDialog>
        ) : null}

        {/* Cambiar operativamente un envío pre-despacho a Recojo en tienda */}
        {flowDialog === 'switch-to-pickup' ? (
          <ConfirmationDialog
            isOpen
            onClose={() => setFlowDialog(null)}
            onConfirm={confirmSwitchToPickupAction}
            title="Cambiar a Recojo en tienda"
            message={
              <>
                <strong>{order.orderNumber}</strong> pasará al flujo de{' '}
                <strong>Recojo en tienda</strong> (alistado + entrega en mostrador con DNI físico y
                evidencia) sin anular el comprobante en BSale.
                {order.shippingGuideNumber ? (
                  <>
                    {' '}
                    La guía actual <strong>{formattedGuideNumber}</strong> se descartará en FUSE
                    (recuerda anularla o descartarla en {carrierLabel(envioCarrier)}).
                  </>
                ) : null}
                {' '}Si el cliente pagó envío, gestiona la devolución o saldo del flete aparte en
                tienda.
              </>
            }
            confirmText="Cambiar a Recojo en tienda"
            cancelText="Cancelar"
            variant="warning"
            isLoading={actionBusy}
            confirmDisabled={flowReasonInput.trim().length < 5}
          >
            <label
              htmlFor="switch-pickup-reason"
              className="block text-[11px] uppercase tracking-wider text-op-muted font-semibold mb-1.5"
            >
              Motivo del cambio *
            </label>
            <input
              id="switch-pickup-reason"
              data-testid="switch-pickup-reason-input"
              value={flowReasonInput}
              onChange={(e) => setFlowReasonInput(e.target.value)}
              placeholder="Ej. Cliente solicitó recoger en tienda en lugar de envío"
              autoComplete="off"
              className="w-full h-9 border border-op-border rounded-lg px-3 text-[13px] text-op-text bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
            />
            <p className="text-[10px] text-op-muted mt-1.5">
              Mínimo 5 caracteres. Quedará registrado en el historial con tu nombre y hora.
            </p>
          </ConfirmationDialog>
        ) : null}

        {swapModalOpen && order ? (
          <Modal
            title={
              order.bsaleDocumentId
                ? `Modificar ${order.orderNumber} y emitir un comprobante nuevo`
                : `Modificar productos de ${order.orderNumber}`
            }
            subtitle={
              order.bsaleDocumentId
                ? `Reemplaza el comprobante BSale ${bsaleDocRef(order)} · el motivo viajará al comentario del nuevo comprobante`
                : 'Actualiza el producto antes de emitir en BSale y guarda el motivo en observaciones'
            }
            size="lg"
            onClose={() => {
              if (!swapBusy) setSwapModalOpen(false);
            }}
            footer={
              <>
                <button
                  type="button"
                  disabled={swapBusy}
                  onClick={() => void submitVariantSwap()}
                  className="h-9 px-4 rounded-md bg-[#072C2C] hover:bg-[#0a3a3a] text-white text-[12px] font-bold disabled:opacity-50 cursor-pointer"
                >
                  {swapBusy
                    ? 'Guardando…'
                    : order.bsaleDocumentId
                      ? 'Guardar cambios y emitir nuevo comprobante'
                      : 'Guardar cambios'}
                </button>
                <button
                  type="button"
                  disabled={swapBusy}
                  onClick={() => setSwapModalOpen(false)}
                  className="h-9 px-3 rounded-md border border-op-border bg-white hover:bg-op-bg text-[12px] font-bold text-op-text"
                >
                  Cancelar
                </button>
              </>
            }
          >
            <div className="space-y-4 text-xs">
              <div className="space-y-2">
                <p className="font-bold text-neutral-800">Prendas actuales del pedido</p>
                {products.map((line, i) => {
                  const lid = line.id || String(i);
                  const currentMap = swapCatalog.find(
                    (v) =>
                      (line.shopifyVariantId && v.shopifyVariantId === line.shopifyVariantId) ||
                      (Number((line as any).bsaleVariantId) > 0 &&
                        Number(v.bsaleVariantId) === Number((line as any).bsaleVariantId)),
                  );
                  const isRemoved = Boolean(!order.bsaleDocumentId && line.id && swapRemovedLines[line.id]);
                  const chosenId = !isRemoved && line.id ? swapSelections[line.id] || '' : '';
                  const chosenVariant = chosenId
                    ? swapCatalog.find((v) => v.shopifyVariantId === chosenId)
                    : null;
                  const isActiveLine = Boolean(!isRemoved && line.id && swapActiveLineId === line.id);

                  return (
                    <div
                      key={lid}
                      className={`p-3 rounded-lg border space-y-2 transition ${
                        isRemoved
                          ? 'border-red-200 bg-red-50/40 opacity-75'
                          : isActiveLine
                            ? 'border-[#072C2C] bg-neutral-50'
                            : 'border-neutral-200 bg-neutral-50'
                      }`}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          {line.imageUrl || currentMap?.imageUrl ? (
                            <img
                              src={line.imageUrl || currentMap?.imageUrl || ''}
                              alt={currentMap?.productName || line.productName || 'Producto'}
                              className="w-9 h-9 rounded-md object-cover border border-neutral-200 bg-white shrink-0"
                            />
                          ) : (
                            <div className="w-9 h-9 rounded-md bg-white border border-neutral-200 flex items-center justify-center text-[10px] font-bold text-neutral-600 shrink-0">
                              {swapProductInitials(currentMap?.productName || line.productName)}
                            </div>
                          )}
                          <div className="min-w-0">
                            <span
                              className={`font-semibold text-neutral-900 block truncate ${
                                isRemoved ? 'line-through' : ''
                              }`}
                            >
                              {currentMap
                                ? `${currentMap.productName} · Talla ${currentMap.size}`
                                : line.productName
                                  ? `${line.productName}${line.size ? ` · Talla ${line.size}` : ''}`
                                  : line.shopifyVariantId
                                    ? `Variante ${line.shopifyVariantId}`
                                    : `Variante BSale #${(line as any).bsaleVariantId ?? '—'}`}
                            </span>
                            <span className="font-mono text-[11px] text-neutral-600">
                              Cant: {line.quantity}
                              {currentMap ? ` · BSale Of.3: ${currentMap.bsaleOfficeAvailable}` : ''}
                              {Number(line.unitPricePen ?? line.shopifyUnitPricePen ?? 0) > 0
                                ? ` · S/ ${(Number(line.unitPricePen ?? line.shopifyUnitPricePen ?? 0) * line.quantity).toFixed(2)}`
                                : ''}
                            </span>
                            {isRemoved ? (
                              <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-red-100 text-red-800 text-[10px] font-bold">
                                Eliminado por falta de stock
                              </span>
                            ) : null}
                          </div>
                        </div>

                        {line.id ? (
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {chosenVariant ? (
                              <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-emerald-50 border border-emerald-200 text-emerald-900 text-[11px] font-semibold">
                                <span>
                                  → {chosenVariant.productName} · {chosenVariant.size}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSwapSelections((prev) => {
                                      const next = { ...prev };
                                      delete next[line.id as string];
                                      return next;
                                    })
                                  }
                                  className="text-neutral-500 hover:text-red-700 font-bold ml-0.5 cursor-pointer"
                                  aria-label="Quitar reemplazo"
                                >
                                  ×
                                </button>
                              </span>
                            ) : null}
                            {!isRemoved ? (
                              <button
                                type="button"
                                onClick={() => setSwapActiveLineId(line.id as string)}
                                className={`h-7 px-2.5 rounded border text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer transition ${
                                  isActiveLine
                                    ? 'bg-[#072C2C] text-white border-[#072C2C]'
                                    : 'bg-white text-neutral-800 border-neutral-300 hover:border-black'
                                }`}
                              >
                                <ArrowLeftRight className="w-3 h-3" />
                                <span>{isActiveLine ? 'Seleccionando' : 'Elegir reemplazo'}</span>
                              </button>
                            ) : null}
                            {!order.bsaleDocumentId ? (
                              isRemoved ? (
                                <button
                                  type="button"
                                  data-testid={`restore-swap-line-${line.id}`}
                                  onClick={() =>
                                    setSwapRemovedLines((prev) => {
                                      const next = { ...prev };
                                      delete next[line.id as string];
                                      return next;
                                    })
                                  }
                                  className="h-7 px-2.5 rounded border border-neutral-300 bg-white hover:border-black text-neutral-800 text-[11px] font-bold cursor-pointer"
                                >
                                  Restaurar
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  data-testid={`remove-swap-line-${line.id}`}
                                  onClick={() => setConfirmSwapRemoveLine(line)}
                                  className="h-7 px-2.5 rounded border border-red-200 bg-white hover:bg-red-50 hover:border-red-400 text-red-700 text-[11px] font-bold cursor-pointer"
                                >
                                  Eliminar
                                </button>
                              )
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
                {!order.bsaleDocumentId &&
                products.some((l) => l.id && swapRemovedLines[l.id]) ? (() => {
                  const removedSum = products
                    .filter((l) => l.id && swapRemovedLines[l.id])
                    .reduce((acc, l) => {
                      const unit = Number(l.unitPricePen ?? l.shopifyUnitPricePen ?? 0);
                      return acc + (Number.isFinite(unit) ? unit * l.quantity : 0);
                    }, 0);
                  const newTotal = Math.max(
                    0,
                    Number(((Number(order.grossTotalPen) || 0) - removedSum).toFixed(2)),
                  );
                  return (
                    <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-emerald-900">
                        Total recalculado para emitir en BSale (con comentario automático)
                      </span>
                      <span className="font-mono font-bold text-emerald-800">
                        <span className="line-through text-neutral-400 mr-2 font-normal">
                          S/ {Number(order.grossTotalPen).toFixed(2)}
                        </span>
                        S/ {newTotal.toFixed(2)}
                      </span>
                    </div>
                  );
                })() : null}
              </div>

              {(() => {
                const activeLine = products.find((l) => l.id && l.id === swapActiveLineId);
                if (!activeLine || !activeLine.id) return null;
                return (
                  <SwapCatalogPicker
                    catalog={swapCatalog}
                    line={activeLine}
                    selectedVariantId={swapSelections[activeLine.id] || ''}
                    onSelect={(newVariantId) =>
                      setSwapSelections((prev) => ({
                        ...prev,
                        [activeLine.id as string]: newVariantId,
                      }))
                    }
                  />
                );
              })()}

              <div>
                <label className="block text-[11px] font-bold text-neutral-700 mb-1">
                  Motivo / comentario para BSale {order.bsaleDocumentId ? '(obligatorio)' : '(recomendado)'}
                </label>
                <textarea
                  rows={2}
                  value={swapReason}
                  onChange={(e) => setSwapReason(e.target.value)}
                  placeholder={`Ej: Falta de stock físico (robo/pérdida). Cliente de ${order.orderNumber} aceptó cambio de talla/modelo.`}
                  className="w-full bg-white border border-neutral-300 rounded px-2.5 py-1.5 text-xs outline-none focus:border-black"
                />
              </div>

              {swapError ? (
                <p role="alert" className="text-[11px] font-semibold text-[#DC2626]">
                  {swapError}
                </p>
              ) : null}
            </div>
          </Modal>
        ) : null}

        {confirmSwapRemoveLine && order ? (
          <ConfirmationDialog
            isOpen
            onClose={() => setConfirmSwapRemoveLine(null)}
            onConfirm={() => {
              const targetId = confirmSwapRemoveLine.id;
              if (targetId) {
                setSwapRemovedLines((prev) => ({
                  ...prev,
                  [targetId]: true,
                }));
                setSwapSelections((prev) => {
                  if (!prev[targetId]) return prev;
                  const next = { ...prev };
                  delete next[targetId];
                  return next;
                });
                if (swapActiveLineId === targetId) {
                  setSwapActiveLineId(null);
                }
              }
              setConfirmSwapRemoveLine(null);
            }}
            title="Eliminar producto del pedido"
            message={
              <>
                ¿Confirmas eliminar{' '}
                <strong>
                  {confirmSwapRemoveLine.productName ||
                    (confirmSwapRemoveLine.shopifyVariantId
                      ? `Variante ${confirmSwapRemoveLine.shopifyVariantId}`
                      : `Variante BSale #${(confirmSwapRemoveLine as any).bsaleVariantId ?? '—'}`)}
                  {confirmSwapRemoveLine.size ? ` · Talla ${confirmSwapRemoveLine.size}` : ''}
                </strong>{' '}
                del pedido <strong>{order.orderNumber}</strong>? Se recalculará el total y se
                enviará el comentario automático a BSale al emitir.
              </>
            }
            confirmText="Sí, eliminar"
            cancelText="Cancelar"
            variant="danger"
          />
        ) : null}

        {convertRtModalOpen && order ? (
          <Modal
            title="Cambiar pedido de Recojo en Tienda a Envío"
            subtitle={`Pedido ${order.orderNumber} · pasará a modalidad Envío (doc 50) para cotizar y emitir guía`}
            size="md"
            onClose={() => {
              if (!convertRtBusy) setConvertRtModalOpen(false);
            }}
            footer={
              <>
                <button
                  type="button"
                  data-testid="btn-submit-convert-rt"
                  disabled={convertRtBusy}
                  onClick={() => void submitConvertRtToShipping()}
                  className="h-9 px-4 rounded-md bg-[#072C2C] hover:bg-[#0a3a3a] text-white text-[12px] font-bold disabled:opacity-50 cursor-pointer"
                >
                  {convertRtBusy ? 'Cambiando a Envío…' : 'Confirmar cambio a Envío'}
                </button>
                <button
                  type="button"
                  disabled={convertRtBusy}
                  onClick={() => setConvertRtModalOpen(false)}
                  className="h-9 px-3 rounded-md border border-op-border bg-white hover:bg-op-bg text-[12px] font-bold text-op-text cursor-pointer"
                >
                  Cancelar
                </button>
              </>
            }
          >
            <div className="space-y-3.5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="convert-rt-carrier"
                    className="block text-[11px] font-bold text-neutral-700 mb-1"
                  >
                    Courier
                  </label>
                  <select
                    id="convert-rt-carrier"
                    data-testid="convert-rt-carrier"
                    value={convertRtCarrier}
                    onChange={(e) => setConvertRtCarrier(e.target.value as CarrierChoice)}
                    className="h-9 w-full rounded-md border border-neutral-300 bg-white px-2.5 text-xs font-semibold text-op-text outline-none focus:border-black"
                  >
                    <option value="olva">Olva Courier</option>
                    <option value="shalom">Shalom Pro</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="convert-rt-zone"
                    className="block text-[11px] font-bold text-neutral-700 mb-1"
                  >
                    Zona
                  </label>
                  <select
                    id="convert-rt-zone"
                    data-testid="convert-rt-zone"
                    value={convertRtZona}
                    onChange={(e) => setConvertRtZona(e.target.value as ZonaId)}
                    className="h-9 w-full rounded-md border border-neutral-300 bg-white px-2.5 text-xs font-semibold text-op-text outline-none focus:border-black"
                  >
                    <option value="lima">Lima / Callao</option>
                    <option value="provincia">Provincia</option>
                  </select>
                </div>
              </div>

              <div>
                <label
                  htmlFor="convert-rt-address"
                  className="block text-[11px] font-bold text-neutral-700 mb-1"
                >
                  Dirección de entrega
                </label>
                <input
                  id="convert-rt-address"
                  data-testid="convert-rt-address"
                  type="text"
                  value={convertRtAddress}
                  onChange={(e) => setConvertRtAddress(e.target.value)}
                  placeholder="Ej. Av. Universitaria 1234, Dpto. 302"
                  className="h-9 w-full rounded-md border border-neutral-300 bg-white px-2.5 text-xs text-op-text outline-none focus:border-black"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="convert-rt-district"
                    className="block text-[11px] font-bold text-neutral-700 mb-1"
                  >
                    Distrito
                  </label>
                  <input
                    id="convert-rt-district"
                    data-testid="convert-rt-district"
                    type="text"
                    value={convertRtDistrict}
                    onChange={(e) => setConvertRtDistrict(e.target.value)}
                    placeholder="Ej. Los Olivos, Surco, Arequipa…"
                    className="h-9 w-full rounded-md border border-neutral-300 bg-white px-2.5 text-xs text-op-text outline-none focus:border-black"
                  />
                </div>

                <div>
                  <label
                    htmlFor="convert-rt-cost"
                    className="block text-[11px] font-bold text-neutral-700 mb-1"
                  >
                    Costo de envío S/ — opcional
                  </label>
                  <input
                    id="convert-rt-cost"
                    data-testid="convert-rt-cost"
                    type="number"
                    min={0}
                    step="0.01"
                    value={convertRtShippingCost}
                    onChange={(e) => setConvertRtShippingCost(e.target.value)}
                    placeholder="Ej. 12.00"
                    className="h-9 w-full rounded-md border border-neutral-300 bg-white px-2.5 text-xs text-op-text outline-none focus:border-black"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="convert-rt-reason"
                  className="block text-[11px] font-bold text-neutral-700 mb-1"
                >
                  Motivo / observación para BSale y seguimiento (obligatorio)
                </label>
                <textarea
                  id="convert-rt-reason"
                  data-testid="convert-rt-reason"
                  rows={2}
                  value={convertRtReason}
                  onChange={(e) => setConvertRtReason(e.target.value)}
                  placeholder={`Ej. Cliente de ${order.orderNumber} solicitó despacho por courier en lugar de recojo en tienda.`}
                  className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-op-text outline-none focus:border-black"
                />
              </div>

              {convertRtError ? (
                <p role="alert" data-testid="convert-rt-error" className="text-[11px] font-semibold text-[#DC2626]">
                  {convertRtError}
                </p>
              ) : null}
            </div>
          </Modal>
        ) : null}
      </div>

      {/* T22 — TOAST de la sesión Shalom: el ÉXITO se ve unos instantes
          (~4 s) y desaparece solo; el FALLO vive ~15 s en chrome ROJO con el
          motivo real como alerta y su acción de respaldo («Abrir navegador»
          → captura con navegador headed). Jamás queda apilado dentro de la
          tarjeta «Guía · PIN» y jamás abre un modal. */}
      {convertPickupModalOpen ? (
        <Modal
          title="Cambiar pedido de Envío a Recojo en Tienda"
          onClose={() => {
            if (!convertPickupBusy) setConvertPickupModalOpen(false);
          }}
          footer={
            <>
              <button
                type="button"
                disabled={convertPickupBusy}
                onClick={() => setConvertPickupModalOpen(false)}
                className={`h-9 px-3 rounded-md border border-op-border bg-white hover:bg-op-bg text-[12px] font-bold text-op-text disabled:opacity-60 ${focusCls}`}
              >
                Cancelar
              </button>
              <button
                type="button"
                data-testid="btn-confirm-convert-shipping-to-rt"
                disabled={convertPickupBusy}
                onClick={() => void submitConvertShippingToPickup()}
                className={`h-9 px-4 rounded-md bg-[#072C2C] hover:bg-[#0a3a3a] text-white text-[12px] font-bold disabled:opacity-60 ${focusCls}`}
              >
                {convertPickupBusy ? 'Convirtiendo…' : 'Confirmar cambio a Recojo en Tienda'}
              </button>
            </>
          }
        >
          <div className="space-y-3 text-left">
            <p className="text-xs text-neutral-600">
              El pedido <strong>{order.orderNumber}</strong> pasará de{' '}
              <strong>Envío (doc. 50)</strong> a <strong>Recojo en Tienda FUSE (doc. 49)</strong>.
              {paidShippingLinesAmountPen > 0 ? (
                <>
                  {' '}
                  Se eliminará la línea de envío y se descontará{' '}
                  <strong className="text-emerald-800">
                    S/ {paidShippingLinesAmountPen.toFixed(2)}
                  </strong>{' '}
                  del total del comprobante.
                </>
              ) : (
                ' Este pedido no tiene flete pagado que descontar.'
              )}
            </p>

            <div>
              <label
                htmlFor="convert-pickup-reason"
                className="block text-[11px] font-bold text-neutral-700 mb-1"
              >
                Motivo / observación (obligatorio)
              </label>
              <textarea
                id="convert-pickup-reason"
                data-testid="convert-pickup-reason"
                rows={3}
                value={convertPickupReason}
                onChange={(e) => setConvertPickupReason(e.target.value)}
                placeholder="Ej. Cliente avisó por WhatsApp que recogerá en Tienda Los Olivos; flete a reembolsar o descontar."
                className="w-full rounded-md border border-neutral-300 bg-white p-2.5 text-xs text-op-text outline-none focus:border-black"
              />
            </div>

            {convertPickupError ? (
              <p
                role="alert"
                data-testid="convert-pickup-error"
                className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700"
              >
                {convertPickupError}
              </p>
            ) : null}
          </div>
        </Modal>
      ) : null}

      {/* T22 — toast discreto de captura de sesión Shalom */}
      {sessionToast ? (
        <div
          data-testid="shalom-session-toast"
          className={`fixed bottom-4 right-4 z-[1200] max-w-sm rounded-lg border px-3 py-2 shadow-lg ${
            sessionToast.ok ? 'border-[#BBF7D0] bg-[#F0FDF4]' : 'border-[#FECACA] bg-[#FEE2E2]'
          }`}
        >
          <p
            role={sessionToast.ok ? 'status' : 'alert'}
            data-testid="shalom-auto-result"
            className={`text-[12px] font-semibold ${
              sessionToast.ok ? 'bg-emerald-100 text-emerald-700' : 'text-[#DC2626]'
            }`}
          >
            {sessionToast.message}
          </p>
          {!sessionToast.ok && sessionToast.suggestion ? (
            <p
              data-testid="shalom-auto-suggestion"
              className="text-[11px] font-semibold text-[#991B1B] mt-1"
            >
              {sessionToast.suggestion}
            </p>
          ) : null}
          {!sessionToast.ok ? (
            <button
              data-testid="shalom-toast-open-browser"
              onClick={() => {
                // Respaldo honesto del fallo (antes era el modal manual):
                // relanza la captura con el navegador ABIERTO para que una
                // persona complete el login en pro.shalom.pe.
                setSessionToast(null);
                void runShalomCapture(true);
              }}
              className={`mt-2 h-8 px-3 rounded-md border border-[#FECACA] bg-white hover:bg-[#FEF2F2] text-[11px] font-bold text-[#B91C1C] inline-flex items-center gap-1.5 ${focusCls}`}
            >
              Abrir navegador local (respaldo manual)
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
