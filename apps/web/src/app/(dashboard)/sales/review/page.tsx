'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Topbar } from '@/components/layout/topbar';
import { Button } from '@/components/ui/button';
import { ConfirmationDialog } from '@/components/ui/ConfirmationDialog';
import { Modal } from '@/components/ui/Modal';
import Link from 'next/link';
import {
  AlertTriangle,
  CheckCircle2,
  ArrowLeft,
  ShieldCheck,
  UserCheck,
  PackageX,
  RefreshCw,
  XCircle,
  Search,
  ArrowLeftRight,
  Trash2,
  RotateCcw,
} from 'lucide-react';

export interface ReviewOrderLine {
  id: string;
  shopifyVariantId: string;
  bsaleVariantId: number;
  mappedBsaleVariantId?: number | null;
  quantity: number;
  isShippingService: boolean;
  imageUrl?: string | null;
  productName?: string | null;
  size?: string | null;
  bsaleSku?: string | null;
  bsaleStock?: number | null;
  shopifyStock?: number | null;
  shopifyUnitPricePen?: string | number | null;
  allocatedDiscountPen?: string | number | null;
}

export interface ReviewOrder {
  id: string;
  shopifyOrderId: string;
  orderNumber: string;
  salesId: string;
  state: string;
  documentTypeId: number;
  customerDniRuc: string;
  customerName: string;
  grossTotalPen: string;
  errorCode: string | null;
  reviewContext: any;
  createdAt: string;
  lines?: ReviewOrderLine[];
}

export interface CatalogVariantOption {
  shopifyVariantId: string;
  bsaleVariantId: number;
  productName: string;
  size: string;
  bsaleSku: string;
  bsaleOfficeAvailable: number;
  imageUrl?: string | null;
}

const normalizeSearchToken = (value: unknown): string =>
  String(value ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

function getProductInitials(productName: string | null | undefined): string {
  const words = String(productName || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return 'PR';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] || ''}${words[1][0] || ''}`.toUpperCase();
}

// F5 hallazgo #1: estas funciones SOLO previsualizan en pantalla (cabecera,
// botón, comentario de BSale y bruto por línea). El request jamás envía el
// total: el servidor lo recalcula, persiste y devuelve; el monto que se
// muestra al emitir es el que responde la API.
function computeLineGrossPen(line: ReviewOrderLine): number {
  const unitPrice = Number(line.shopifyUnitPricePen ?? 0);
  const qty = Number(line.quantity ?? 0);
  const discount = Number(line.allocatedDiscountPen ?? 0);
  if (!Number.isFinite(unitPrice) || !Number.isFinite(qty)) return 0;
  return Math.max(0, unitPrice * qty - (Number.isFinite(discount) ? discount : 0));
}

function computeRecalculatedOrderTotalPen(
  order: Pick<ReviewOrder, 'grossTotalPen' | 'lines'>,
  removedMap: Record<string, boolean>,
): number {
  const baseTotal = Number(order.grossTotalPen || 0);
  const removedSum = (order.lines || [])
    .filter((l) => !l.isShippingService && Boolean(removedMap[l.id]))
    .reduce((sum, l) => sum + computeLineGrossPen(l), 0);
  return Math.max(0, Number((baseTotal - removedSum).toFixed(2)));
}

function buildStockRemovalBsaleComment(
  order: Pick<ReviewOrder, 'orderNumber' | 'grossTotalPen' | 'lines'>,
  removedLines: ReviewOrderLine[],
  customNote?: string,
): string {
  const removedMap: Record<string, boolean> = {};
  for (const l of removedLines) removedMap[l.id] = true;
  const newTotal = computeRecalculatedOrderTotalPen(order, removedMap);
  const itemsText = removedLines
    .map((l) => {
      const name = l.productName || `Variante ${l.shopifyVariantId}`;
      const sizePart = l.size ? ` (${l.size})` : '';
      return `${l.quantity}x ${name}${sizePart}`;
    })
    .join(', ');
  const noteTrimmed = String(customNote || '').trim();
  return `Viene de Shopify ${order.orderNumber} — producto(s) eliminado(s) por falta de stock: ${itemsText}. Nuevo total: S/ ${newTotal.toFixed(2)}${noteTrimmed ? ` — ${noteTrimmed}` : ''}`;
}

function filterReplacementCatalog(
  catalogVariants: CatalogVariantOption[],
  line: Pick<ReviewOrderLine, 'shopifyVariantId' | 'productName' | 'quantity'>,
  query: string,
): CatalogVariantOption[] {
  const tokens = normalizeSearchToken(query).split(/\s+/).filter(Boolean);
  const filtered = catalogVariants.filter((v) => {
    if (v.shopifyVariantId === line.shopifyVariantId) return false;
    if (tokens.length === 0) return true;
    const haystack = normalizeSearchToken(`${v.productName} ${v.size} ${v.bsaleSku}`);
    return tokens.every((t) => haystack.includes(t));
  });

  return filtered.sort((a, b) => {
    const aSame = line.productName && a.productName === line.productName ? 0 : 1;
    const bSame = line.productName && b.productName === line.productName ? 0 : 1;
    if (aSame !== bSame) return aSame - bSame;
    const aStockOk = a.bsaleOfficeAvailable >= line.quantity ? 0 : 1;
    const bStockOk = b.bsaleOfficeAvailable >= line.quantity ? 0 : 1;
    if (aStockOk !== bStockOk) return aStockOk - bStockOk;
    const byName = String(a.productName || '').localeCompare(String(b.productName || ''), 'es');
    if (byName !== 0) return byName;
    return String(a.size || '').localeCompare(String(b.size || ''), 'es');
  });
}

export interface ProductReplacementModalProps {
  isOpen: boolean;
  line: ReviewOrderLine | null;
  orderNumber?: string;
  catalogVariants: CatalogVariantOption[];
  initialSelectedVariantId?: string;
  onClose: () => void;
  onConfirm: (newShopifyVariantId: string) => void;
}

function ProductReplacementModal({
  isOpen,
  line,
  orderNumber,
  catalogVariants,
  initialSelectedVariantId = '',
  onClose,
  onConfirm,
}: ProductReplacementModalProps) {
  const [query, setQuery] = useState('');
  const [selectedVariantId, setSelectedVariantId] = useState(initialSelectedVariantId);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setSelectedVariantId(initialSelectedVariantId || '');
    }
  }, [isOpen, line?.id, initialSelectedVariantId]);

  const filteredVariants = useMemo(() => {
    if (!line) return [];
    return filterReplacementCatalog(catalogVariants, line, query);
  }, [catalogVariants, line, query]);

  if (!isOpen || !line) return null;

  const lineDisplayName = line.productName || `Variante ${line.shopifyVariantId}`;

  return (
    <Modal
      title="Elegir talla / prenda de reemplazo"
      subtitle={`${orderNumber ? `${orderNumber} · ` : ''}Reemplaza: ${lineDisplayName}${line.size ? ` · Talla ${line.size}` : ''} · Cant. ${line.quantity}`}
      size="xl"
      data-testid="product-replacement-modal"
      onClose={onClose}
      footer={
        <>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={!selectedVariantId}
            data-testid="confirm-replacement-btn"
            onClick={() => {
              if (selectedVariantId) onConfirm(selectedVariantId);
            }}
            className="bg-black hover:bg-neutral-800"
          >
            Confirmar reemplazo
          </Button>
          <Button type="button" variant="secondary" size="sm" onClick={onClose}>
            Cancelar
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
          <div className="relative flex-1">
            <Search
              className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar por nombre, talla, SKU..."
              data-testid="replacement-search-input"
              className="w-full h-9 pl-9 pr-8 rounded-lg border border-neutral-300 bg-white text-xs text-neutral-900 outline-none focus:border-black"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Limpiar búsqueda"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700 font-bold text-sm cursor-pointer"
              >
                ×
              </button>
            )}
          </div>
          <span className="text-[11px] font-medium text-neutral-500 whitespace-nowrap">
            {filteredVariants.length} {filteredVariants.length === 1 ? 'opción' : 'opciones'}
          </span>
        </div>

        {filteredVariants.length === 0 ? (
          <div className="py-10 px-4 text-center rounded-lg border border-dashed border-neutral-300 bg-neutral-50 space-y-2">
            <p className="text-xs font-medium text-neutral-700">
              No se encontraron prendas o tallas para «{query}».
            </p>
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="text-xs font-semibold text-neutral-900 underline cursor-pointer"
              >
                Ver todas las variantes
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {filteredVariants.map((variant) => {
              const isSelected = selectedVariantId === variant.shopifyVariantId;
              const hasEnoughStock = variant.bsaleOfficeAvailable >= line.quantity;

              return (
                <button
                  key={variant.shopifyVariantId}
                  type="button"
                  aria-pressed={isSelected}
                  data-testid={`replacement-card-${variant.shopifyVariantId}`}
                  onClick={() => setSelectedVariantId(variant.shopifyVariantId)}
                  className={`text-left rounded-xl p-3 transition flex items-start gap-3 cursor-pointer relative ${
                    isSelected
                      ? 'border-2 border-[#072C2C] bg-emerald-50/50 ring-2 ring-[#072C2C]/20 shadow-sm'
                      : 'border border-neutral-200 bg-white hover:border-neutral-400 hover:bg-neutral-50/70'
                  }`}
                >
                  {variant.imageUrl ? (
                    <img
                      src={variant.imageUrl}
                      alt={variant.productName}
                      className="w-14 h-14 rounded-lg object-cover border border-neutral-200 bg-neutral-100 shrink-0"
                    />
                  ) : (
                    <div
                      aria-hidden="true"
                      className="w-14 h-14 rounded-lg bg-neutral-100 border border-neutral-200 flex items-center justify-center text-xs font-bold text-neutral-600 shrink-0"
                    >
                      {getProductInitials(variant.productName)}
                    </div>
                  )}

                  <div className="min-w-0 flex-1 space-y-1.5 pr-5">
                    <div className="font-semibold text-xs text-neutral-900 leading-snug line-clamp-2">
                      {variant.productName}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-neutral-100 border border-neutral-300 text-[10px] font-bold text-neutral-800">
                        {variant.size || 'Única'}
                      </span>
                      <span
                        className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-bold ${
                          hasEnoughStock
                            ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                            : 'bg-red-100 text-red-800 border-red-200'
                        }`}
                      >
                        {hasEnoughStock
                          ? `Stock BSale: ${variant.bsaleOfficeAvailable}`
                          : `Sin stock (${variant.bsaleOfficeAvailable})`}
                      </span>
                    </div>
                    <div className="font-mono text-[10px] text-neutral-500 truncate">
                      SKU {variant.bsaleSku || '—'}
                    </div>
                  </div>

                  <span
                    aria-hidden="true"
                    className={`absolute top-2.5 right-2.5 w-4 h-4 rounded-full flex items-center justify-center border ${
                      isSelected
                        ? 'bg-[#072C2C] border-[#072C2C] text-white'
                        : 'border-neutral-300 bg-white'
                    }`}
                  >
                    {isSelected && <CheckCircle2 className="w-3 h-3" />}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}

export default function SalesReviewPage() {
  const [orders, setOrders] = useState<ReviewOrder[]>([]);
  const [catalogVariants, setCatalogVariants] = useState<CatalogVariantOption[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [editForms, setEditForms] = useState<Record<string, { dni: string; name: string }>>({});
  const [stockNotes, setStockNotes] = useState<Record<string, string>>({});
  const [lineReplacements, setLineReplacements] = useState<Record<string, string>>({});
  const [removedLinesByOrder, setRemovedLinesByOrder] = useState<
    Record<string, Record<string, boolean>>
  >({});
  const [replacementModalTarget, setReplacementModalTarget] = useState<{
    orderNumber: string;
    line: ReviewOrderLine;
  } | null>(null);
  const [confirmRemoveTarget, setConfirmRemoveTarget] = useState<{
    shopifyOrderId: string;
    orderNumber: string;
    line: ReviewOrderLine;
  } | null>(null);
  const [notification, setNotification] = useState<string | null>(null);

  const fetchQueue = async () => {
    setIsLoading(true);
    try {
      const [queueRes, snapRes] = await Promise.all([
        fetch('/api/sales/review-queue', { credentials: 'include' }),
        fetch('/api/inventory/snapshots', { credentials: 'include' }),
      ]);
      if (queueRes.ok) {
        const data: ReviewOrder[] = (await queueRes.json()) || [];
        setOrders(data);
        const forms: Record<string, { dni: string; name: string }> = {};
        for (const o of data) {
          forms[o.shopifyOrderId] = {
            dni: o.customerDniRuc || '',
            name: o.reviewContext?.officialName || o.customerName || '',
          };
        }
        setEditForms(forms);
      }
      if (snapRes.ok) {
        const snapData = await snapRes.json();
        const items: CatalogVariantOption[] = (snapData?.items || []).filter(
          (i: CatalogVariantOption) => Number(i.bsaleVariantId) > 0,
        );
        setCatalogVariants(items);
      }
    } catch {
      // Fallback
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchQueue();
  }, []);

  const handleResolveIdentity = async (shopifyOrderId: string) => {
    setResolvingId(shopifyOrderId);
    setNotification(null);
    const form = editForms[shopifyOrderId];

    try {
      const res = await fetch(`/api/sales/orders/${shopifyOrderId}/resolve-review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          resolution: 'identity',
          confirmedDniRuc: form?.dni,
          confirmedName: form?.name,
        }),
      });

      if (res.ok) {
        setNotification(
          `Orden #${shopifyOrderId} resuelta correctamente. Quedó validada y lista para emitirse en BSale.`,
        );
        await fetchQueue();
      } else {
        const err = await res.json().catch(() => ({}));
        setNotification(`Error al resolver: ${err?.message || res.statusText}`);
      }
    } catch (err: any) {
      setNotification(`Error al resolver: ${err.message}`);
    } finally {
      setResolvingId(null);
    }
  };

  const handleStockResolution = async (
    order: ReviewOrder,
    resolution:
      | 'approve_physical_stock'
      | 'replace_variant'
      | 'remove_lines_and_emit'
      | 'cancel_without_emission',
  ) => {
    if (
      resolution === 'cancel_without_emission' &&
      !window.confirm(
        `¿Cerrar ${order.orderNumber} sin emitir comprobante en BSale (devolución / sin stock)?`,
      )
    ) {
      return;
    }

    const productLines = (order.lines || []).filter((l) => !l.isShippingService);
    const removedMap = removedLinesByOrder[order.shopifyOrderId] || {};
    const removedLines = productLines.filter((l) => Boolean(removedMap[l.id]));
    const remainingProductLines = productLines.filter((l) => !removedMap[l.id]);

    const replacements =
      resolution === 'replace_variant'
        ? productLines
            .filter((l) => Boolean(lineReplacements[l.id]))
            .map((l) => ({
              lineId: l.id,
              newShopifyVariantId: lineReplacements[l.id],
            }))
        : undefined;

    if (resolution === 'replace_variant' && (!replacements || replacements.length === 0)) {
      setNotification('Selecciona al menos una variante de reemplazo antes de guardar el cambio.');
      return;
    }

    if (resolution === 'remove_lines_and_emit') {
      if (removedLines.length === 0) {
        setNotification('Marca al menos un producto para eliminar antes de emitir a BSale.');
        return;
      }
      if (remainingProductLines.length === 0) {
        setNotification(
          'No puedes eliminar todos los productos del pedido. Usa "Cerrar sin boleta" en su lugar.',
        );
        return;
      }
    }

    const bsaleComment =
      resolution === 'remove_lines_and_emit'
        ? buildStockRemovalBsaleComment(order, removedLines, stockNotes[order.shopifyOrderId])
        : undefined;

    setResolvingId(order.shopifyOrderId);
    setNotification(null);
    try {
      const res = await fetch(`/api/sales/orders/${order.shopifyOrderId}/resolve-review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          resolution,
          note: stockNotes[order.shopifyOrderId] || undefined,
          ...(replacements ? { replacements } : {}),
          ...(resolution === 'remove_lines_and_emit'
            ? {
                removedLineIds: removedLines.map((l) => l.id),
                bsaleComment,
              }
            : {}),
        }),
      });
      if (res.ok) {
        // F5 hallazgo #1: el total mostrado es el que calculó y devolvió el
        // servidor (el navegador no envía ni decide el monto persistido).
        const updatedOrder = await res.json().catch(() => null);
        const serverTotalPen = Number(updatedOrder?.grossTotalPen);
        const serverTotalText = Number.isFinite(serverTotalPen)
          ? serverTotalPen.toFixed(2)
          : null;
        const msgByRes = {
          approve_physical_stock: `${order.orderNumber} aprobada con stock físico confirmado (quedó lista para emitirse en BSale).`,
          replace_variant: `${order.orderNumber} actualizada con el cambio de talla o prenda (quedó lista para emitirse en BSale).`,
          remove_lines_and_emit: serverTotalText
            ? `${order.orderNumber} actualizada: total recalculado a S/ ${serverTotalText} y lista para emitir a BSale con comentario.`
            : `${order.orderNumber} actualizada y lista para emitir a BSale con comentario.`,
          cancel_without_emission: `${order.orderNumber} cerrada sin emitir comprobante en BSale.`,
        };
        setNotification(msgByRes[resolution]);
        await fetchQueue();
      } else {
        const err = await res.json().catch(() => ({}));
        setNotification(`Error al resolver ${order.orderNumber}: ${err?.message || res.statusText}`);
      }
    } catch (err: any) {
      setNotification(`Error al resolver ${order.orderNumber}: ${err.message}`);
    } finally {
      setResolvingId(null);
    }
  };

  const handleInputChange = (shopifyOrderId: string, field: 'dni' | 'name', value: string) => {
    setEditForms((prev) => ({
      ...prev,
      [shopifyOrderId]: {
        ...prev[shopifyOrderId],
        [field]: value,
      },
    }));
  };

  return (
    <>
      <Topbar
        title="Bandeja de Validación"
        subtitle="Confirmación de Identidad y Quiebres de Stock en BSale"
      >
        <Link href="/sales">
          <Button variant="secondary" size="sm">
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Volver a Ventas</span>
          </Button>
        </Link>
      </Topbar>

      <div className="flex-1 overflow-y-auto p-6 space-y-6">
        {notification && (
          <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-lg p-3 text-xs flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0" />
              <span className="font-medium">{notification}</span>
            </div>
            <button
              onClick={() => setNotification(null)}
              className="text-emerald-700 font-bold hover:text-emerald-900"
            >
              ×
            </button>
          </div>
        )}

        <div className="bg-white border-2 border-amber-300 rounded-xl p-5 shadow-sm space-y-3">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-600" />
            <div>
              <h1 className="text-sm font-bold text-neutral-900 uppercase">
                Pedidos Pendientes de Confirmación ({orders.length} en espera)
              </h1>
              <p className="text-xs text-neutral-500">
                Aquí se detienen pedidos con quiebre de stock en BSale o datos de identidad por
                verificar antes de generar el comprobante. Ninguno se emite hasta que decidas cómo
                resolverlo.
              </p>
            </div>
          </div>
        </div>

        {isLoading ? (
          <div className="p-8 text-center text-xs text-neutral-500 bg-white rounded-lg border border-neutral-200">
            Cargando cola de revisión...
          </div>
        ) : orders.length === 0 ? (
          <div className="p-12 text-center bg-white rounded-xl border border-neutral-200 shadow-2xs space-y-3">
            <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <h2 className="text-sm font-bold text-neutral-900">
              ¡Bandeja al día! Cero órdenes retenidas
            </h2>
            <p className="text-xs text-neutral-500 max-w-sm mx-auto">
              Todas las ventas entrantes han sido validadas sin quiebres de stock ni discrepancias
              de identidad.
            </p>
            <Link href="/sales">
              <Button variant="secondary" size="sm">
                Ir al Monitor de Ventas
              </Button>
            </Link>
          </div>
        ) : (
          <div className="space-y-4">
            {orders.map((order) => {
              const form = editForms[order.shopifyOrderId] || { dni: '', name: '' };
              const isStockShortage = order.errorCode === 'INSUFFICIENT_BSALE_STOCK';
              const productLines = (order.lines || []).filter((l) => !l.isShippingService);
              const shortageLineIds = new Set<string>(
                (order.reviewContext?.shortages || []).map((s: any) => String(s.lineId)),
              );
              const hasAnyReplacement = productLines.some((l) => Boolean(lineReplacements[l.id]));
              const removedMap = removedLinesByOrder[order.shopifyOrderId] || {};
              const removedLines = productLines.filter((l) => Boolean(removedMap[l.id]));
              const remainingProductLines = productLines.filter((l) => !removedMap[l.id]);
              const hasRemovedLines = removedLines.length > 0;
              const recalculatedTotalPen = computeRecalculatedOrderTotalPen(order, removedMap);
              const bsaleRemovalComment = hasRemovedLines
                ? buildStockRemovalBsaleComment(order, removedLines, stockNotes[order.shopifyOrderId])
                : '';

              return (
                <div
                  key={order.id}
                  className="bg-white border border-neutral-300 rounded-xl p-5 shadow-2xs space-y-4 hover:border-black transition"
                >
                  <div className="flex items-center justify-between pb-3 border-b border-neutral-100">
                    <div className="flex items-center gap-3 flex-wrap">
                      <span className="font-mono font-bold text-sm text-neutral-900">
                        {order.orderNumber}
                      </span>
                      <span className="text-xs font-mono text-neutral-500">{order.salesId}</span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                          isStockShortage
                            ? 'bg-red-100 text-red-800'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {isStockShortage
                          ? 'Quiebre de stock en BSale'
                          : order.errorCode === 'IDENTITY_MISMATCH'
                            ? 'Nombre por verificar'
                            : order.errorCode === 'DNI_RUC_REQUIRED'
                              ? 'DNI incompleto'
                              : order.errorCode || 'Validación pendiente'}
                      </span>
                    </div>
                    <div className="text-xs font-mono font-bold text-neutral-900 flex items-center gap-2">
                      {hasRemovedLines ? (
                        <>
                          <span className="line-through text-neutral-400 font-normal">
                            S/ {Number(order.grossTotalPen).toFixed(2)}
                          </span>
                          <span
                            data-testid={`recalculated-total-${order.shopifyOrderId}`}
                            className="text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded"
                          >
                            Nuevo total: S/ {recalculatedTotalPen.toFixed(2)}
                          </span>
                        </>
                      ) : (
                        <span>Total: S/ {Number(order.grossTotalPen).toFixed(2)}</span>
                      )}
                    </div>
                  </div>

                  {isStockShortage ? (
                    <div className="space-y-4 text-xs">
                      <div className="p-3 bg-red-50/70 border border-red-200 rounded-lg space-y-2">
                        <div className="flex items-center gap-1.5 text-red-900 font-semibold">
                          <PackageX className="w-4 h-4 text-red-600" />
                          <span>
                            Prendas del pedido ({order.customerName} · DNI {order.customerDniRuc})
                          </span>
                        </div>
                        <div className="divide-y divide-red-100">
                          {productLines.map((line) => {
                            const bsaleAvail = line.bsaleStock ?? 0;
                            const isMissing =
                              shortageLineIds.has(line.id) || bsaleAvail < line.quantity;
                            const selectedReplacementId = lineReplacements[line.id] || '';
                            const selectedReplacement = selectedReplacementId
                              ? catalogVariants.find(
                                  (v) => v.shopifyVariantId === selectedReplacementId,
                                )
                              : null;
                            const isRemoved = Boolean(removedMap[line.id]);
                            const lineGrossPen = computeLineGrossPen(line);

                            return (
                              <div
                                key={line.id}
                                data-testid={`review-line-${line.id}`}
                                className={`py-2.5 flex flex-col md:flex-row md:items-center md:justify-between gap-3 ${
                                  isRemoved ? 'opacity-65' : ''
                                }`}
                              >
                                <div className="flex items-center gap-3 min-w-0">
                                  {line.imageUrl ? (
                                    <img
                                      src={line.imageUrl}
                                      alt={line.productName || 'Producto'}
                                      className="w-10 h-10 rounded-lg object-cover border border-red-200 bg-white shrink-0"
                                    />
                                  ) : (
                                    <div
                                      aria-hidden="true"
                                      className="w-10 h-10 rounded-lg bg-white border border-red-200 flex items-center justify-center text-[10px] font-bold text-neutral-600 shrink-0"
                                    >
                                      {getProductInitials(line.productName)}
                                    </div>
                                  )}
                                  <div className="min-w-0">
                                    <div
                                      className={`font-semibold text-neutral-900 ${
                                        isRemoved ? 'line-through' : ''
                                      }`}
                                    >
                                      {line.productName || `Variante ${line.shopifyVariantId}`}{' '}
                                      {line.size ? `· Talla ${line.size}` : ''}
                                    </div>
                                    <div className="text-[11px] text-neutral-600">
                                      Pedido: <strong>{line.quantity}</strong> · Stock BSale Of. 3:{' '}
                                      <strong className={isMissing ? 'text-red-700' : 'text-emerald-700'}>
                                        {bsaleAvail}
                                      </strong>
                                      {line.bsaleSku ? ` · SKU ${line.bsaleSku}` : ''}
                                      {lineGrossPen > 0 ? ` · S/ ${lineGrossPen.toFixed(2)}` : ''}
                                    </div>
                                    {isRemoved && (
                                      <span className="inline-block mt-1 px-1.5 py-0.5 rounded bg-red-100 text-red-800 text-[10px] font-bold">
                                        Eliminado por falta de stock
                                      </span>
                                    )}
                                  </div>
                                </div>

                                  <div className="flex flex-col sm:flex-row sm:items-center gap-2 shrink-0">
                                    {!isRemoved && selectedReplacement && (
                                      <div
                                        data-testid={`selected-replacement-${line.id}`}
                                        className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-950"
                                      >
                                        {selectedReplacement.imageUrl ? (
                                          <img
                                            src={selectedReplacement.imageUrl}
                                            alt={selectedReplacement.productName}
                                            className="w-7 h-7 rounded object-cover border border-emerald-200 shrink-0"
                                          />
                                        ) : (
                                          <div className="w-7 h-7 rounded bg-emerald-100 border border-emerald-200 flex items-center justify-center text-[9px] font-bold text-emerald-800 shrink-0">
                                            {getProductInitials(selectedReplacement.productName)}
                                          </div>
                                        )}
                                        <div className="text-[11px] leading-tight">
                                          <div className="font-semibold">
                                            {selectedReplacement.productName} ·{' '}
                                            {selectedReplacement.size}
                                          </div>
                                          <div className="text-[10px] text-emerald-800">
                                            Stock BSale: {selectedReplacement.bsaleOfficeAvailable}
                                          </div>
                                        </div>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setLineReplacements((prev) => {
                                              const next = { ...prev };
                                              delete next[line.id];
                                              return next;
                                            })
                                          }
                                          className="ml-1 text-[10px] font-bold text-neutral-600 hover:text-red-700 underline cursor-pointer"
                                        >
                                          Quitar
                                        </button>
                                      </div>
                                    )}
                                    {!isRemoved && (
                                      <Button
                                        type="button"
                                        variant="secondary"
                                        size="sm"
                                        data-testid={`open-replacement-modal-${line.id}`}
                                        onClick={() =>
                                          setReplacementModalTarget({
                                            orderNumber: order.orderNumber,
                                            line,
                                          })
                                        }
                                        className="bg-white border-neutral-300 hover:border-black text-neutral-900"
                                      >
                                        <ArrowLeftRight className="w-3.5 h-3.5" />
                                        <span>
                                          {selectedReplacement
                                            ? 'Elegir otro reemplazo'
                                            : 'Cambiar talla/prenda'}
                                        </span>
                                      </Button>
                                    )}
                                    {isRemoved ? (
                                      <Button
                                        type="button"
                                        variant="secondary"
                                        size="sm"
                                        data-testid={`restore-line-btn-${line.id}`}
                                        onClick={() =>
                                          setRemovedLinesByOrder((prev) => {
                                            const orderMap = { ...(prev[order.shopifyOrderId] || {}) };
                                            delete orderMap[line.id];
                                            return { ...prev, [order.shopifyOrderId]: orderMap };
                                          })
                                        }
                                        className="bg-white border-neutral-300 hover:border-black text-neutral-900"
                                      >
                                        <RotateCcw className="w-3.5 h-3.5" />
                                        <span>Restaurar</span>
                                      </Button>
                                    ) : (
                                        <Button
                                          type="button"
                                          variant="secondary"
                                          size="sm"
                                          data-testid={`remove-line-btn-${line.id}`}
                                          onClick={() =>
                                            setConfirmRemoveTarget({
                                              shopifyOrderId: order.shopifyOrderId,
                                              orderNumber: order.orderNumber,
                                              line,
                                            })
                                          }
                                          className="bg-white border-red-300 text-red-700 hover:bg-red-50"
                                        >
                                          <Trash2 className="w-3.5 h-3.5" />
                                          <span>Eliminar producto</span>
                                        </Button>
                                    )}
                                  </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold text-neutral-600 mb-1">
                          Nota de resolución (queda en auditoría):
                        </label>
                        <input
                          type="text"
                          placeholder="Ej: Confirmado en almacén / Cliente aceptó cambio a talla M / Reembolso coordinado"
                          value={stockNotes[order.shopifyOrderId] || ''}
                          onChange={(e) =>
                            setStockNotes((prev) => ({
                              ...prev,
                              [order.shopifyOrderId]: e.target.value,
                            }))
                          }
                          className="w-full bg-white border border-neutral-300 rounded px-2.5 py-1.5 text-xs outline-none focus:border-black"
                        />
                      </div>

                      {hasRemovedLines && (
                        <div
                          data-testid={`bsale-removal-comment-${order.shopifyOrderId}`}
                          className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-950 space-y-1"
                        >
                          <div className="font-bold">Comentario exacto que se enviará a BSale:</div>
                          <div className="font-mono break-words">{bsaleRemovalComment}</div>
                        </div>
                      )}

                      <div className="pt-1 flex flex-wrap justify-end gap-2">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => handleStockResolution(order, 'cancel_without_emission')}
                          isLoading={resolvingId === order.shopifyOrderId}
                          className="border-red-300 text-red-700 hover:bg-red-50"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>Cerrar sin boleta (Devolución)</span>
                        </Button>
                        {hasRemovedLines && (
                          <Button
                            variant="primary"
                            size="sm"
                            data-testid={`emit-with-removals-${order.shopifyOrderId}`}
                            disabled={remainingProductLines.length === 0}
                            onClick={() => handleStockResolution(order, 'remove_lines_and_emit')}
                            isLoading={resolvingId === order.shopifyOrderId}
                            className="bg-amber-600 hover:bg-amber-700 text-white"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>
                              Eliminar y emitir (S/ {recalculatedTotalPen.toFixed(2)})
                            </span>
                          </Button>
                        )}
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={!hasAnyReplacement}
                          onClick={() => handleStockResolution(order, 'replace_variant')}
                          isLoading={resolvingId === order.shopifyOrderId}
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>Guardar cambio de talla y emitir</span>
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => handleStockResolution(order, 'approve_physical_stock')}
                          isLoading={resolvingId === order.shopifyOrderId}
                          className="bg-black hover:bg-neutral-800"
                        >
                          <ShieldCheck className="w-3.5 h-3.5 text-[#00D4AA]" />
                          <span>Sí hay físico · Liberar para emitir</span>
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                        <div className="p-3 bg-neutral-50 rounded-lg border border-neutral-200 space-y-1.5">
                          <span className="text-[10px] font-bold text-neutral-400 uppercase">
                            Dato Ingresado en Checkout Web:
                          </span>
                          <div>
                            Nombre: <strong className="text-neutral-900">{order.customerName}</strong>
                          </div>
                          <div>
                            DNI en orden:{' '}
                            <code className="font-bold text-neutral-800">
                              {order.customerDniRuc || 'Incompleto / Vacío'}
                            </code>
                          </div>
                          <div>
                            Tipo Doc BSale:{' '}
                            <strong>
                              {order.documentTypeId === 49
                                ? '49 (Recojo Web LN)'
                                : order.documentTypeId === 51
                                  ? '51 (Recojo Redes LN)'
                                  : order.documentTypeId === 45
                                    ? '45 (Envío Redes)'
                                    : `${order.documentTypeId} (Envío Web)`}
                            </strong>
                          </div>
                        </div>

                        <div className="p-3 bg-emerald-50/50 rounded-lg border border-emerald-200 space-y-2">
                          <div className="flex items-center gap-1.5 text-emerald-900 font-semibold text-[11px]">
                            <UserCheck className="w-4 h-4 text-emerald-600" />
                            <span>Resolución Asistida (Padrón Oficial RENIEC):</span>
                          </div>

                          <div className="space-y-2">
                            <div>
                              <label className="block text-[10px] font-bold text-neutral-600 mb-0.5">
                                DNI Confirmado (8 dígitos):
                              </label>
                              <input
                                type="text"
                                value={form.dni}
                                onChange={(e) =>
                                  handleInputChange(order.shopifyOrderId, 'dni', e.target.value)
                                }
                                className="w-full bg-white border border-neutral-300 rounded px-2.5 py-1 text-xs font-mono outline-none focus:border-black"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-neutral-600 mb-0.5">
                                Nombre Oficial a Registrar en BSale:
                              </label>
                              <input
                                type="text"
                                value={form.name}
                                onChange={(e) =>
                                  handleInputChange(order.shopifyOrderId, 'name', e.target.value)
                                }
                                className="w-full bg-white border border-neutral-300 rounded px-2.5 py-1 text-xs outline-none focus:border-black font-medium"
                              />
                            </div>
                          </div>
                        </div>
                      </div>

                      <div className="pt-2 flex justify-end gap-2">
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => handleResolveIdentity(order.shopifyOrderId)}
                          isLoading={resolvingId === order.shopifyOrderId}
                          className="bg-black hover:bg-neutral-800"
                        >
                          <ShieldCheck className="w-3.5 h-3.5 text-[#00D4AA]" />
                          <span>Confirmar Identidad y Reanudar Emisión</span>
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ProductReplacementModal
        isOpen={Boolean(replacementModalTarget)}
        line={replacementModalTarget?.line || null}
        orderNumber={replacementModalTarget?.orderNumber}
        catalogVariants={catalogVariants}
        initialSelectedVariantId={
          replacementModalTarget ? lineReplacements[replacementModalTarget.line.id] || '' : ''
        }
        onClose={() => setReplacementModalTarget(null)}
        onConfirm={(newShopifyVariantId) => {
          if (!replacementModalTarget) return;
          const targetLineId = replacementModalTarget.line.id;
          setLineReplacements((prev) => ({
            ...prev,
            [targetLineId]: newShopifyVariantId,
          }));
          setReplacementModalTarget(null);
        }}
      />

      {confirmRemoveTarget ? (
        <ConfirmationDialog
          isOpen
          onClose={() => setConfirmRemoveTarget(null)}
          onConfirm={() => {
            const { shopifyOrderId, line } = confirmRemoveTarget;
            setRemovedLinesByOrder((prev) => ({
              ...prev,
              [shopifyOrderId]: {
                ...(prev[shopifyOrderId] || {}),
                [line.id]: true,
              },
            }));
            setLineReplacements((prev) => {
              if (!prev[line.id]) return prev;
              const next = { ...prev };
              delete next[line.id];
              return next;
            });
            setConfirmRemoveTarget(null);
          }}
          title="Eliminar producto del pedido"
          message={
            <>
              ¿Confirmas eliminar{' '}
              <strong>
                {confirmRemoveTarget.line.productName ||
                  `Variante ${confirmRemoveTarget.line.shopifyVariantId}`}
                {confirmRemoveTarget.line.size ? ` · Talla ${confirmRemoveTarget.line.size}` : ''}
              </strong>{' '}
              del pedido <strong>{confirmRemoveTarget.orderNumber}</strong>? Se recalculará el total y
              se enviará el comentario automático a BSale al emitir.
            </>
          }
          confirmText="Sí, eliminar"
          cancelText="Cancelar"
          variant="danger"
        />
      ) : null}
    </>
  );
}
