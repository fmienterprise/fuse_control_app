'use client';

import React, { useEffect, useState } from 'react';
import { ConfirmationDialog } from '@/components/ui/ConfirmationDialog';
import {
  GroupedInventoryProduct,
  SizeGroup,
  formatPhysical,
  formatRetentionCount,
  listingSummary,
} from './inventory-utils';

interface ManagePanelProps {
  product: GroupedInventoryProduct;
  selectedSize: string | null;
  onSelectSize: (size: string) => void;
  onActionComplete?: () => Promise<void> | void;
}

type PendingActionKind = 'adjust' | 'publish' | 'unpublish';

interface ActionFeedback {
  ok: boolean;
  appliedToShop: boolean;
  message: string;
}

export interface PanelVariantPriceItem {
  sku: string;
  variantId: string;
  shopifyVariantId: string;
  shopifyProductId?: string | null;
  bsaleVariantId: number;
  productName: string;
  sizeLabel: string;
  bsale: {
    price: number | null;
    netPrice: number | null;
    ok: boolean;
    available: boolean;
    reason?: string;
  };
  shopify: {
    price: number | null;
    compareAtPrice: number | null;
    ok: boolean;
    available: boolean;
    reason?: string;
  };
  parity: {
    aligned: boolean;
    difference: number | null;
  } | null;
}

interface PricesApiPayload {
  ok: boolean;
  available: boolean;
  reason?: string;
  sources?: {
    bsale?: { ok: boolean; available: boolean; reason?: string };
    shopify?: { ok: boolean; available: boolean; reason?: string };
  };
  total?: number;
  items?: PanelVariantPriceItem[];
}

interface StockHistoryMovementItem {
  date: string;
  type: 'ingreso' | 'salida' | 'ajuste';
  quantityDelta: number;
  balance: number | null;
  source: 'BSale';
  detail: string | null;
}

interface HistoryApiPayload {
  ok: boolean;
  available: boolean;
  reason?: string;
  sku?: string | null;
  variantId?: string | null;
  bsaleVariantId?: number | null;
  total?: number;
  items?: StockHistoryMovementItem[];
}

const REASON_TEXT: Record<string, string> = {
  BSALE_PRICE_MISSING: 'Sin precio en BSale',
  BSALE_SIN_MOVIMIENTOS: 'BSale no registra movimientos de stock para esta variante',
  PRICES_FETCH_FAILED: 'No se pudieron consultar los precios',
  HISTORY_FETCH_FAILED: 'No se pudo consultar el historial de BSale',
  MISSING_IDENTIFIER: 'La variante no tiene SKU ni identificador homologado',
  BSALE_READ_FAILED: 'No se pudo leer BSale',
};

/** Cero jerga en pantalla: los códigos del API se muestran como texto de negocio. */
function humanReason(raw?: string | null): string {
  if (!raw) return '';
  if (/^HTTP \d+$/.test(raw)) return `No se pudo consultar la información (${raw})`;
  const withCode = raw.match(/^([A-Z0-9_]+):\s*(.*)$/);
  if (withCode) return withCode[2] || REASON_TEXT[withCode[1]] || raw;
  const codeOnly = raw.match(/^([A-Z0-9_]+)$/);
  if (codeOnly) return REASON_TEXT[codeOnly[1]] || raw;
  return raw;
}

function formatPen(value: number | null | undefined): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return `S/ ${value.toFixed(2)}`;
}

function formatHistoryDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const min = String(d.getUTCMinutes()).padStart(2, '0');
  if (hh === '00' && min === '00') {
    return `${dd}/${mm}/${d.getUTCFullYear()}`;
  }
  return `${dd}/${mm} · ${hh}:${min}`;
}

function movementTypeLabel(type: StockHistoryMovementItem['type']): string {
  if (type === 'ingreso') return 'Ingreso';
  if (type === 'salida') return 'Salida';
  return 'Ajuste físico';
}

/**
 * Side management panel — approved artboard order (03-panel-lateral):
 * (a) identity + SKU, (b) size selector chips, (c) management first
 * (problem notice + new physical qty + reason + confirmation),
 * (d) support data (estado por talla, precios), (e) stock history last.
 */
export function ManagePanel({
  product,
  selectedSize,
  onSelectSize,
  onActionComplete,
}: ManagePanelProps) {
  const activeSize = selectedSize ?? product.sizeGroups[0]?.size ?? null;
  const activeGroup: SizeGroup | undefined = product.sizeGroups.find(
    (sg) => sg.size === activeSize,
  );
  const identityVariant =
    activeGroup?.variants.find((v) => v.listingType !== 'CREA_TU_PACK') ??
    activeGroup?.variants[0] ??
    product.variants[0];

  const [newQty, setNewQty] = useState<string>(() =>
    String(Math.max(0, activeGroup?.physical ?? 0)),
  );
  const [reason, setReason] = useState(
    'Conteo físico de almacén — diferencia detectada',
  );
  const [confirmAction, setConfirmAction] = useState<PendingActionKind | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [actionStatus, setActionStatus] = useState<ActionFeedback | null>(null);
  const [actionToast, setActionToast] = useState<ActionFeedback | null>(null);

  // Real prices state (GET /api/inventory/prices)
  const [pricesLoading, setPricesLoading] = useState(true);
  const [pricesPayload, setPricesPayload] = useState<PricesApiPayload | null>(null);

  // Real stock history state (GET /api/inventory/history)
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyPayload, setHistoryPayload] = useState<HistoryApiPayload | null>(null);

  const hasShortage = !!activeGroup && activeGroup.physical < 0;

  useEffect(() => {
    let cancelled = false;
    const loadPrices = async () => {
      setPricesLoading(true);
      try {
        const res = await fetch(
          `/api/inventory/prices?search=${encodeURIComponent(product.productName)}`,
          { credentials: 'include' },
        );
        const data: PricesApiPayload = await res.json().catch(() => ({
          ok: false,
          available: false,
          reason: `HTTP ${res.status}`,
          items: [],
        }));
        if (!cancelled) {
          setPricesPayload(data);
        }
      } catch (err: any) {
        if (!cancelled) {
          setPricesPayload({
            ok: false,
            available: false,
            reason: err?.message || 'PRICES_FETCH_FAILED: no se pudo consultar precios',
            items: [],
          });
        }
      } finally {
        if (!cancelled) {
          setPricesLoading(false);
        }
      }
    };
    void loadPrices();
    return () => {
      cancelled = true;
    };
  }, [product.productName]);

  useEffect(() => {
    let cancelled = false;
    const sku = identityVariant?.bsaleSku || identityVariant?.shopifySku || '';
    const variantId = identityVariant?.shopifyVariantId || '';
    const loadHistory = async () => {
      if (!sku && !variantId) {
        setHistoryPayload({
          ok: false,
          available: false,
          reason: 'MISSING_IDENTIFIER: la variante no tiene SKU ni variantId homologado',
          items: [],
        });
        setHistoryLoading(false);
        return;
      }
      setHistoryLoading(true);
      try {
        const params = new URLSearchParams();
        if (sku) params.set('sku', sku);
        if (variantId) params.set('variantId', variantId);
        const res = await fetch(`/api/inventory/history?${params.toString()}`, {
          credentials: 'include',
        });
        const data: HistoryApiPayload = await res.json().catch(() => ({
          ok: false,
          available: false,
          reason: `HTTP ${res.status}`,
          items: [],
        }));
        if (!cancelled) {
          setHistoryPayload(data);
        }
      } catch (err: any) {
        if (!cancelled) {
          setHistoryPayload({
            ok: false,
            available: false,
            reason: err?.message || 'HISTORY_FETCH_FAILED: no se pudo consultar el historial de BSale',
            items: [],
          });
        }
      } finally {
        if (!cancelled) {
          setHistoryLoading(false);
        }
      }
    };
    void loadHistory();
    return () => {
      cancelled = true;
    };
  }, [identityVariant?.bsaleSku, identityVariant?.shopifySku, identityVariant?.shopifyVariantId]);

  const priceRowsForProduct: PanelVariantPriceItem[] = React.useMemo(() => {
    const rawItems = Array.isArray(pricesPayload?.items) ? pricesPayload!.items! : [];
    if (rawItems.length === 0) return [];
    const targetNameNorm = (product.productName || '').trim().toLowerCase();
    const matched = rawItems.filter(
      (it) =>
        (it.productName || '').trim().toLowerCase() === targetNameNorm ||
        product.variants.some(
          (v) =>
            v.shopifyVariantId === it.shopifyVariantId ||
            v.shopifyVariantId === it.variantId ||
            (v.bsaleSku && v.bsaleSku === it.sku),
        ),
    );
    const source = matched.length > 0 ? matched : rawItems;
    const bySize = new Map<string, PanelVariantPriceItem>();
    for (const item of source) {
      const key = item.sizeLabel || 'Única';
      if (!bySize.has(key)) {
        bySize.set(key, item);
      }
    }
    return Array.from(bySize.values());
  }, [pricesPayload, product]);

  useEffect(() => {
    if (!actionToast) return;
    const timer = window.setTimeout(
      () => setActionToast(null),
      actionToast.ok ? 4500 : 8000,
    );
    return () => window.clearTimeout(timer);
  }, [actionToast]);

  const executeConfirmedAction = async () => {
    if (!confirmAction) return;
    const currentAction = confirmAction;
    setIsSubmitting(true);

    const sku = identityVariant?.bsaleSku || identityVariant?.shopifySku || '';
    const variantId = identityVariant?.shopifyVariantId || '';
    const sizeLabel = activeSize || '';

    try {
      let res: Response;
      if (currentAction === 'adjust') {
        const parsedQty = newQty.trim() === '' ? 0 : Number(newQty);
        res = await fetch('/api/inventory/adjustments', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sku,
            variantId,
            sizeLabel,
            newQuantity: parsedQty,
            reason: reason.trim(),
          }),
        });
      } else {
        res = await fetch('/api/inventory/publish', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sku,
            variantId,
            sizeLabel,
            action: currentAction,
          }),
        });
      }

      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        const errMsg =
          typeof data?.message === 'string'
            ? data.message
            : Array.isArray(data?.message)
              ? data.message.join('; ')
              : data?.reason || `Error HTTP ${res.status}`;
        const feedback: ActionFeedback = {
          ok: false,
          appliedToShop: false,
          message: errMsg,
        };
        setActionStatus(feedback);
        setActionToast(feedback);
        setConfirmAction(null);
        return;
      }

      const appliedToShop = data?.appliedToShop === true;
      const honestMessage =
        data?.message ||
        data?.reason ||
        (appliedToShop
          ? 'Ajuste registrado en FUSE y disponibilidad actualizada en la tienda.'
          : 'Ajuste registrado en FUSE; la escritura en la tienda está deshabilitada');

      const feedback: ActionFeedback = {
        ok: true,
        appliedToShop,
        message: honestMessage,
      };
      setActionStatus(feedback);
      setActionToast(feedback);
      setConfirmAction(null);
      await onActionComplete?.();
    } catch (err: any) {
      const feedback: ActionFeedback = {
        ok: false,
        appliedToShop: false,
        message: err?.message || 'No se pudo completar la acción de inventario.',
      };
      setActionStatus(feedback);
      setActionToast(feedback);
      setConfirmAction(null);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <aside
      className="lg:sticky lg:top-4"
      aria-label="Gestionar prenda"
      data-testid="inventory-manage-panel"
    >
      <div className="bg-white border border-neutral-200 rounded-xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3.5 border-b border-neutral-200">
          <h2 className="text-xs font-bold uppercase tracking-wider text-neutral-900">Gestionar</h2>
          <span className="text-[11px] text-neutral-500">Ajuste de existencias</span>
        </div>

        <div className="px-4 py-3.5">
          {/* (a) Identity + SKU */}
          <h3 className="text-sm font-semibold text-neutral-900 leading-tight">{product.productName}</h3>
          <p className="text-[11px] text-neutral-500 mt-0.5 mb-1.5">
            {product.sizeGroups.length} tallas · {listingSummary(product.variants)} · Almacén Lima Norte
          </p>
          <p className="text-[10px] text-neutral-500 font-mono num-tabular -mt-1 mb-3" data-testid="inventory-sku-line">
            SKU BSale: <strong className="text-neutral-700">{identityVariant?.bsaleSku || 'sin registrar'}</strong>
            {' · '}Código de barras: sin registrar{/* No barcode field in GET /api/inventory/snapshots yet: never fabricated. */}
            {' · '}Referencia en la tienda: {identityVariant?.shopifyVariantId || 'sin registrar'}
          </p>

          {/* (b) Size selector chips */}
          <div className="flex gap-2 mb-3.5 flex-wrap" role="group" aria-label="Elegir talla">
            {product.sizeGroups.map((sg) => {
              const isActive = sg.size === activeSize;
              return (
                <button
                  key={sg.size}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => onSelectSize(sg.size)}
                  data-testid="inventory-size-select"
                  className={`min-w-[44px] min-h-[44px] px-2 py-2 rounded-lg border text-xs font-bold text-center transition flex items-center justify-center cursor-pointer ${
                    isActive
                      ? 'bg-[#072C2C] text-white border-[#072C2C]'
                      : 'bg-white text-neutral-800 border-neutral-200 hover:border-neutral-400'
                  }`}
                >
                  {sg.size}
                </button>
              );
            })}
          </div>

          {/* (c) Management first: problem + new qty + reason + confirmation */}
          <section aria-label={`Gestionar existencias de la talla ${activeSize ?? ''}`}>
            {hasShortage && activeGroup && (
              <div
                className="bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] rounded-lg px-2.5 py-2 text-[11px] my-2.5"
                data-testid="inventory-shortage-note"
              >
                <strong>Faltante físico de {Math.abs(activeGroup.physical)} uds</strong> en la talla {activeGroup.size}:
                el conteo del almacén da menos unidades que el sistema. Corrígelo antes de publicar.
              </div>
            )}

            <div className="mb-3">
              <label
                htmlFor="inventory-new-qty"
                className="block text-[10.5px] font-bold uppercase tracking-wide text-neutral-500 mb-1.5"
              >
                Nueva cantidad física (talla {activeSize ?? '—'})
              </label>
              <div className="flex items-center gap-2 border border-neutral-200 rounded-lg px-3 py-2 min-h-[44px] text-base sm:text-xs bg-white">
                <input
                  id="inventory-new-qty"
                  type="number"
                  min={0}
                  step={1}
                  value={newQty}
                  onChange={(e) => setNewQty(e.target.value)}
                  placeholder="0"
                  className="w-full border-0 outline-none bg-transparent text-neutral-900 num-tabular text-base sm:text-xs"
                  data-testid="inventory-new-qty"
                />
                <span className="text-neutral-400 text-xs">uds</span>
              </div>
            </div>

            <div className="mb-3">
              <label
                htmlFor="inventory-adjust-reason"
                className="block text-[10.5px] font-bold uppercase tracking-wide text-neutral-500 mb-1.5"
              >
                Motivo del ajuste
              </label>
              <div className="flex items-center gap-2 border border-neutral-200 rounded-lg px-3 py-2 min-h-[44px] text-base sm:text-xs bg-white">
                <input
                  id="inventory-adjust-reason"
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Ej.: conteo físico de almacén — diferencia detectada"
                  className="w-full border-0 outline-none bg-transparent text-neutral-900 text-base sm:text-xs"
                  data-testid="inventory-adjust-reason"
                />
              </div>
            </div>

            <div className="border border-neutral-200 rounded-xl p-3">
              <p className="text-xs font-semibold text-neutral-900 mb-2">¿Guardar ajuste de existencias?</p>
              <div className="flex flex-col sm:flex-row flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmAction('adjust')}
                  data-testid="inventory-save-adjust"
                  className="bg-[#072C2C] text-white border border-[#072C2C] rounded-lg px-3.5 py-2.5 min-h-[44px] text-xs font-bold w-full sm:w-auto transition active:scale-[0.99] cursor-pointer"
                >
                  Guardar ajuste
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmAction('publish')}
                  data-testid="inventory-publish"
                  className="bg-white text-[#16A34A] border border-[#16A34A] rounded-lg px-3.5 py-2.5 min-h-[44px] text-xs font-bold w-full sm:w-auto transition active:scale-[0.99] cursor-pointer"
                >
                  Publicar en web
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmAction('unpublish')}
                  data-testid="inventory-unpublish"
                  className="bg-white text-[#DC2626] border border-[#DC2626] rounded-lg px-3.5 py-2.5 min-h-[44px] text-xs font-bold w-full sm:w-auto transition active:scale-[0.99] cursor-pointer"
                >
                  Despublicar
                </button>
              </div>
              <p
                className="mt-2 text-[10.5px] text-neutral-500"
                data-testid="inventory-bsale-copy"
              >
                El stock físico de BSale se corrige en su plataforma.
              </p>
              {actionStatus && (
                <p
                  className={`mt-2 text-[11px] rounded-lg px-2.5 py-1.5 border ${
                    !actionStatus.ok
                      ? 'text-[#DC2626] bg-[#FEE2E2] border-[#FECACA]'
                      : actionStatus.appliedToShop
                        ? 'text-[#166534] bg-[#F0FDF4] border-[#BBF7D0]'
                        : 'text-[#92400E] bg-[#FFFBEB] border-[#FDE68A]'
                  }`}
                  data-testid="inventory-action-status"
                >
                  {actionStatus.message}
                </p>
              )}
            </div>
          </section>

          {/* (d) Support data: estado por talla */}
          <h4 className="text-[11px] font-bold uppercase tracking-wide text-neutral-500 mt-4 mb-1.5">
            Estado por talla
          </h4>
          <div className="border border-neutral-200 rounded-lg overflow-hidden">
            <table className="w-full text-[11px]">
              <thead>
                <tr className="bg-neutral-100 text-neutral-500 text-[9px] uppercase tracking-wide">
                  <th className="px-2.5 py-1.5 text-left font-bold">Talla</th>
                  <th className="px-2.5 py-1.5 text-right font-bold">Físico</th>
                  <th className="px-2.5 py-1.5 text-right font-bold">Retenido</th>
                  <th className="px-2.5 py-1.5 text-right font-bold">Publicado</th>
                </tr>
              </thead>
              <tbody>
                {product.sizeGroups.map((sg) => (
                  <tr
                    key={sg.size}
                    className={`border-t border-neutral-200 ${sg.size === activeSize ? 'font-bold bg-neutral-50' : ''}`}
                  >
                    <td className="px-2.5 py-1.5">{sg.size}</td>
                    <td
                      className={`px-2.5 py-1.5 text-right num-tabular ${
                        sg.physical < 0 ? 'text-[#DC2626] font-bold' : ''
                      }`}
                    >
                      {formatPhysical(sg.physical)}
                    </td>
                    <td className="px-2.5 py-1.5 text-right num-tabular">{formatRetentionCount(sg.retained)}</td>
                    <td className="px-2.5 py-1.5 text-right num-tabular">{sg.published}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* (d) Support data: precios — GET /api/inventory/prices */}
          <section
            className="mt-4 border-t border-neutral-200 pt-3"
            aria-label="Precios BSale versus Shopify"
            data-testid="inventory-prices-section"
          >
            <h4 className="text-[11px] font-bold uppercase tracking-wide text-neutral-500 flex items-center gap-1.5">
              Precios
              <span className="bg-[#E0F2FE] text-[#075985] rounded-full px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide">
                BSale
              </span>
              <span className="bg-[#E0F2FE] text-[#075985] rounded-full px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide">
                Shopify
              </span>
            </h4>
            <p className="text-[10.5px] text-neutral-500 mt-1 mb-2">
              Para saber si la tienda vende al precio del catálogo. Se comparan al abrir la prenda.
            </p>

            {pricesLoading ? (
              <div
                className="border border-neutral-200 rounded-lg px-2.5 py-2.5 text-xs text-neutral-500"
                data-testid="inventory-prices-loading"
              >
                Consultando precios en BSale y Shopify…
              </div>
            ) : (
              <>
                {pricesPayload?.reason ? (
                  <div
                    className="mb-2 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-1.5 text-[11px] text-[#92400E]"
                    data-testid="inventory-prices-reason"
                  >
                    {humanReason(pricesPayload.reason)}
                  </div>
                ) : null}

                {priceRowsForProduct.length > 0 ? (
                  <div
                    className="border border-neutral-200 rounded-lg overflow-hidden"
                    data-testid="inventory-prices-table"
                  >
                    <table className="w-full text-[11px]">
                      <thead>
                        <tr className="bg-neutral-100 text-neutral-500 text-[9px] uppercase tracking-wide">
                          <th className="px-2.5 py-1.5 text-left font-bold">Talla</th>
                          <th className="px-2.5 py-1.5 text-right font-bold">Precio BSale</th>
                          <th className="px-2.5 py-1.5 text-right font-bold">Precio web</th>
                          <th className="px-2.5 py-1.5 text-left font-bold">Estado</th>
                        </tr>
                      </thead>
                      <tbody>
                        {priceRowsForProduct.map((row) => {
                          const bsalePriceText = row.bsale?.ok
                            ? formatPen(row.bsale.price ?? row.bsale.netPrice)
                            : null;
                          const shopifyPriceText = row.shopify?.ok
                            ? formatPen(row.shopify.price)
                            : null;
                          const fallbackReason =
                            humanReason(row.bsale?.reason) ||
                            humanReason(row.shopify?.reason) ||
                            humanReason(pricesPayload?.reason) ||
                            'Sin comparación';
                          return (
                            <tr
                              key={`${row.sizeLabel}-${row.variantId}`}
                              className="border-t border-neutral-200 num-tabular"
                              data-testid="inventory-price-row"
                            >
                              <td className="px-2.5 py-1.5 font-medium">{row.sizeLabel}</td>
                              <td
                                className="px-2.5 py-1.5 text-right font-semibold"
                                title={humanReason(row.bsale?.reason) || undefined}
                              >
                                {bsalePriceText ?? '—'}
                              </td>
                              <td
                                className="px-2.5 py-1.5 text-right font-semibold"
                                title={humanReason(row.shopify?.reason) || undefined}
                              >
                                {shopifyPriceText ?? '—'}
                              </td>
                              <td className="px-2.5 py-1.5">
                                {row.parity ? (
                                  row.parity.aligned ? (
                                    <span
                                      className="inline-flex items-center rounded-full px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide bg-[#DCFCE7] text-[#166534]"
                                      data-testid="inventory-price-parity"
                                    >
                                      Alineados
                                    </span>
                                  ) : (
                                    <span
                                      className="inline-flex items-center rounded-full px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide bg-[#FEE2E2] text-[#991B1B]"
                                      data-testid="inventory-price-parity"
                                    >
                                      Difiere S/ {Math.abs(row.parity.difference ?? 0).toFixed(2)}
                                    </span>
                                  )
                                ) : (
                                  <span
                                    className="text-[10px] text-[#92400E]"
                                    data-testid="inventory-price-parity"
                                  >
                                    {fallbackReason}
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : !pricesPayload?.reason ? (
                  <div
                    className="border border-dashed border-neutral-300 rounded-lg px-2.5 py-2.5 text-xs text-neutral-500"
                    data-testid="inventory-prices-empty"
                  >
                    Sin datos de precios para esta prenda.
                  </div>
                ) : null}
              </>
            )}

            <p className="text-[10px] text-neutral-400 mt-1.5">
              Si una talla difiere: corrígela en la tienda, o actualiza la lista de precios en BSale, antes de publicar.
            </p>
          </section>

          {/* (e) Stock history last — GET /api/inventory/history */}
          <section
            className="mt-4 border-t border-neutral-200 pt-3"
            aria-label="Historial de stock"
            data-testid="inventory-history-section"
          >
            <h4 className="text-[11px] font-bold uppercase tracking-wide text-neutral-500 flex items-center gap-1.5">
              Historial de stock
              <span className="bg-[#E0F2FE] text-[#075985] rounded-full px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide">
                Datos de BSale
              </span>
            </h4>
            <p className="text-[10.5px] text-neutral-500 mt-1 mb-2">
              Cómo van los cambios de esta prenda: ingresos, salidas y ajustes, con su saldo.
            </p>

            {historyLoading ? (
              <div
                className="border border-neutral-200 rounded-lg px-2.5 py-2.5 text-xs text-neutral-500"
                data-testid="inventory-history-loading"
              >
                Consultando historial de movimientos en BSale…
              </div>
            ) : historyPayload?.available &&
              Array.isArray(historyPayload.items) &&
              historyPayload.items.length > 0 ? (
              <div data-testid="inventory-history-list">
                {historyPayload.items.map((mv, idx) => {
                  const isUp = mv.quantityDelta > 0;
                  const deltaText = isUp
                    ? `+${mv.quantityDelta}`
                    : mv.quantityDelta < 0
                      ? `\u2212${Math.abs(mv.quantityDelta)}`
                      : '0';
                  return (
                    <div
                      key={`${mv.date}-${mv.type}-${idx}`}
                      className={`flex gap-2.5 items-baseline py-1.5 text-[11px] ${
                        idx > 0 ? 'border-t border-neutral-200' : ''
                      }`}
                      data-testid="inventory-history-item"
                    >
                      <span className="text-neutral-500 min-w-[82px] num-tabular">
                        {formatHistoryDate(mv.date)}
                      </span>
                      <span className="flex-1">
                        <strong className="font-semibold text-neutral-900">
                          {movementTypeLabel(mv.type)}
                        </strong>
                        {activeSize ? (
                          <span className="text-neutral-500"> · talla {activeSize}</span>
                        ) : null}
                        {typeof mv.balance === 'number' ? (
                          <>
                            {' '}
                            — quedó en <strong className="num-tabular">{mv.balance}</strong> uds
                          </>
                        ) : (
                          <span className="text-neutral-500"> — saldo no reportado</span>
                        )}
                        {mv.detail ? (
                          <>
                            <br />
                            <span className="text-neutral-500">{mv.detail}</span>
                          </>
                        ) : null}
                      </span>
                      <span
                        className={`font-extrabold num-tabular ${
                          isUp
                            ? 'text-[#16A34A]'
                            : mv.quantityDelta < 0
                              ? 'text-[#DC2626]'
                              : 'text-neutral-600'
                        }`}
                      >
                        {deltaText}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div
                className="border border-dashed border-neutral-300 rounded-lg px-2.5 py-2.5 text-xs text-neutral-600"
                data-testid="inventory-history-empty"
              >
                {humanReason(historyPayload?.reason) ||
                  'BSale no registra movimientos de stock para esta variante.'}
              </div>
            )}

            <p className="text-[10px] text-neutral-400 mt-1.5">
              Los movimientos los registra BSale (kardex de existencias) y se actualizan al abrir la prenda.
            </p>
          </section>
        </div>
      </div>

      {confirmAction === 'adjust' ? (
        <ConfirmationDialog
          isOpen={true}
          onClose={() => setConfirmAction(null)}
          onConfirm={executeConfirmedAction}
          title="Guardar ajuste de existencias"
          variant="primary"
          confirmText="Guardar ajuste"
          cancelText="Cancelar"
          isLoading={isSubmitting}
          message={
            <>
              Se registrará en FUSE la cantidad física de{' '}
              <strong>{newQty.trim() === '' ? 0 : Number(newQty)} uds</strong> para{' '}
              <strong>{product.productName}</strong> (talla <strong>{activeSize ?? '—'}</strong>)
              {reason.trim() ? (
                <>
                  {' '}
                  con motivo <strong>«{reason.trim()}»</strong>
                </>
              ) : null}
              . El stock físico de BSale se corrige en su plataforma. ¿Confirmar?
            </>
          }
        />
      ) : null}

      {confirmAction === 'publish' ? (
        <ConfirmationDialog
          isOpen={true}
          onClose={() => setConfirmAction(null)}
          onConfirm={executeConfirmedAction}
          title="Publicar en web"
          variant="success"
          confirmText="Publicar en web"
          cancelText="Cancelar"
          isLoading={isSubmitting}
          message={
            <>
              Se restaurará la disponibilidad calculada en la tienda online para{' '}
              <strong>{product.productName}</strong> (talla <strong>{activeSize ?? '—'}</strong>).
              ¿Confirmar?
            </>
          }
        />
      ) : null}

      {confirmAction === 'unpublish' ? (
        <ConfirmationDialog
          isOpen={true}
          onClose={() => setConfirmAction(null)}
          onConfirm={executeConfirmedAction}
          title="Despublicar en web"
          variant="danger"
          confirmText="Despublicar"
          cancelText="Cancelar"
          isLoading={isSubmitting}
          message={
            <>
              Se pondrá en <strong>0 uds</strong> la disponibilidad publicada en la tienda online
              para <strong>{product.productName}</strong> (talla{' '}
              <strong>{activeSize ?? '—'}</strong>). ¿Confirmar?
            </>
          }
        />
      ) : null}

      {actionToast ? (
        <div
          data-testid="inventory-action-toast"
          className={`fixed bottom-4 right-4 z-[1200] max-w-sm rounded-lg border px-3 py-2 shadow-lg ${
            !actionToast.ok
              ? 'border-[#FECACA] bg-[#FEE2E2]'
              : actionToast.appliedToShop
                ? 'border-[#BBF7D0] bg-[#F0FDF4]'
                : 'border-[#FDE68A] bg-[#FFFBEB]'
          }`}
        >
          <p
            role={actionToast.ok ? 'status' : 'alert'}
            className={`text-[12px] font-semibold ${
              !actionToast.ok
                ? 'text-[#DC2626]'
                : actionToast.appliedToShop
                  ? 'text-emerald-700'
                  : 'text-[#92400E]'
            }`}
          >
            {actionToast.message}
          </p>
        </div>
      ) : null}
    </aside>
  );
}
