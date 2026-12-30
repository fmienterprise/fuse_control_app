'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Topbar } from '@/components/layout/topbar';
import { Button } from '@/components/ui/button';
import { Pagination } from '@/components/ui/pagination';
import { RefreshCw, Search, Package, X, SlidersHorizontal } from 'lucide-react';
import {
  GroupedMappingProduct,
  MappingMetrics,
  MappingRecord,
  SizeChipTone,
  groupMappingProducts,
  isMissingWebSku,
  isReviewRequired,
  priorityVariantForProduct,
  variantTone,
} from './components/mappings-utils';
import {
  createDebouncedSearchController,
  SALES_SEARCH_DEBOUNCE_MS,
} from '../sales/sales-table';
import { MappingsManagePanel } from './components/MappingsManagePanel';

interface SyncBanner {
  tone: 'ok' | 'warn' | 'error';
  text: string;
}

const SIZE_CHIP_CLASS: Record<SizeChipTone, string> = {
  ok: 'bg-[#DCFCE7] text-[#166534]',
  auto: 'bg-[#DBEAFE] text-[#1E40AF]',
  rev: 'bg-[#FEF3C7] text-[#92400E]',
  out: 'bg-[#FEE2E2] text-[#991B1B]',
};

export default function MappingsPage() {
  const [items, setItems] = useState<MappingRecord[]>([]);
  const [metrics, setMetrics] = useState<MappingMetrics | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filterStatus, setFilterStatus] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncBanner, setSyncBanner] = useState<SyncBanner | null>(null);

  // Selection driving the side management panel
  const [selectedProductName, setSelectedProductName] = useState<string | null>(null);
  const [selectedSize, setSelectedSize] = useState<string | null>(null);
  const [isMobilePanelOpen, setIsMobilePanelOpen] = useState(false);

  // Cerrar panel móvil con Escape
  useEffect(() => {
    if (!isMobilePanelOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsMobilePanelOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isMobilePanelOpen]);

  // Pagination
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const fetchMappings = async (status = filterStatus, query = search, silent = false) => {
    if (!silent) setIsLoading(true);
    setLoadError(null);
    try {
      const params = new URLSearchParams();
      if (status && status !== 'ALL') params.append('status', status);
      if (query) params.append('search', query);
      const qs = params.toString();
      const url = qs ? `/api/catalog-mappings?${qs}` : '/api/catalog-mappings';

      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) {
        setLoadError(`No se pudo consultar la homologación de códigos (HTTP ${res.status}).`);
        return;
      }
      const data = await res.json();
      const receivedItems: MappingRecord[] = Array.isArray(data?.items) ? data.items : [];
      setItems(receivedItems);
      if (data?.metrics && typeof data.metrics === 'object') {
        setMetrics({
          total: Number(data.metrics.total ?? receivedItems.length),
          confirmed: Number(data.metrics.confirmed ?? 0),
          autoSku: Number(data.metrics.autoSku ?? 0),
          reviewReq: Number(data.metrics.reviewReq ?? 0),
          missingSku: Number(data.metrics.missingSku ?? 0),
        });
      }
    } catch (err: any) {
      setLoadError(err?.message || 'No se pudo consultar la homologación de códigos.');
    } finally {
      if (!silent) setIsLoading(false);
    }
  };

  useEffect(() => {
    void fetchMappings('ALL', '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // T42 — el buscador no refresca la colección completa en cada tecla: el
  // estado `search` se aplica al instante (filtro cliente, mismos resultados
  // visibles) y la consulta al servidor se difiere 300 ms con el mismo
  // controlador reutilizado de la lista de ventas.
  const filterStatusRef = useRef(filterStatus);
  useEffect(() => {
    filterStatusRef.current = filterStatus;
  }, [filterStatus]);

  const fetchMappingsRef = useRef(fetchMappings);
  useEffect(() => {
    fetchMappingsRef.current = fetchMappings;
  }, [fetchMappings]);

  const searchController = useMemo(
    () =>
      createDebouncedSearchController((value: string) => {
        void fetchMappingsRef.current(filterStatusRef.current, value);
      }, SALES_SEARCH_DEBOUNCE_MS),
    [],
  );

  useEffect(() => {
    return () => {
      searchController.cancel();
    };
  }, [searchController]);

  const handleSyncCatalog = async () => {
    setIsSyncing(true);
    setSyncBanner(null);
    try {
      const res = await fetch('/api/catalog-mappings/sync-catalog', {
        method: 'POST',
        credentials: 'include',
      });
      if (!res.ok) {
        setSyncBanner({
          tone: 'error',
          text: `No se pudo sincronizar el catálogo (HTTP ${res.status}).`,
        });
        return;
      }
      const data = await res.json().catch(() => ({}));
      const matched =
        data?.autoMatchedCount ??
        data?.matchedCount ??
        data?.confirmedCount ??
        data?.syncedCount ??
        0;
      const review =
        data?.needsReviewCount ??
        data?.reviewRequiredCount ??
        data?.reviewReq ??
        0;
      setSyncBanner({
        tone: review > 0 ? 'warn' : 'ok',
        text: `Catálogo sincronizado: ${matched} variantes emparejadas · ${review} por confirmar.`,
      });
      await fetchMappings(filterStatus, search, true);
    } catch (err: any) {
      setSyncBanner({
        tone: 'error',
        text: `No se pudo sincronizar el catálogo: ${err?.message || 'fallo de red'}.`,
      });
    } finally {
      setIsSyncing(false);
    }
  };

  // Filtered variants (honors server query and also filters client-side when fixture returns full list)
  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      if (filterStatus === 'MATCH_CONFIRMADO' && item.matchStatus !== 'MATCH_CONFIRMADO') {
        return false;
      }
      if (filterStatus === 'AUTO_SKU' && item.matchStatus !== 'AUTO_SKU') {
        return false;
      }
      if (filterStatus === 'REVIEW_REQUIRED' && !isReviewRequired(item) && item.matchStatus !== 'REVIEW_REQUIRED') {
        return false;
      }
      if (filterStatus === 'MISSING_SKU' && !isMissingWebSku(item)) {
        return false;
      }
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const matchName = (item.productName || '').toLowerCase().includes(q);
        const matchBsale = (item.bsaleSku || '').toLowerCase().includes(q);
        const matchShop = (item.shopifySku || '').toLowerCase().includes(q);
        return matchName || matchBsale || matchShop;
      }
      return true;
    });
  }, [items, filterStatus, search]);

  const groupedProducts: GroupedMappingProduct[] = useMemo(
    () => groupMappingProducts(filteredItems),
    [filteredItems],
  );

  const paginatedProducts = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return groupedProducts.slice(start, start + pageSize);
  }, [groupedProducts, currentPage, pageSize]);

  const selectedProduct: GroupedMappingProduct | undefined = useMemo(
    () => groupedProducts.find((p) => p.productName === selectedProductName),
    [groupedProducts, selectedProductName],
  );

  // Keep a product selected so the side panel is never empty while rows exist
  useEffect(() => {
    if (paginatedProducts.length === 0) return;
    if (!paginatedProducts.some((p) => p.productName === selectedProductName)) {
      setSelectedProductName(paginatedProducts[0].productName);
    }
  }, [paginatedProducts, selectedProductName]);

  // Default size selection prioritizes missing web code or review-required ("gestión primero")
  useEffect(() => {
    if (!selectedProduct) {
      setSelectedSize(null);
      return;
    }
    const target = priorityVariantForProduct(selectedProduct.variants);
    setSelectedSize(target?.size ?? selectedProduct.variants[0]?.size ?? null);
  }, [selectedProduct?.productName]); // eslint-disable-line react-hooks/exhaustive-deps

  const filterPills = [
    { status: 'ALL', label: 'Todas', count: metrics?.total },
    { status: 'MATCH_CONFIRMADO', label: 'Homologadas', count: metrics?.confirmed },
    { status: 'AUTO_SKU', label: 'Automáticas', count: metrics?.autoSku },
    { status: 'REVIEW_REQUIRED', label: 'Por confirmar', count: metrics?.reviewReq },
    { status: 'MISSING_SKU', label: 'Sin código en la web', count: metrics?.missingSku },
  ];

  return (
    <>
      <Topbar
        title="Homologación de SKUs"
        subtitle="el mismo código para cada talla en la tienda y en BSale"
      >
        <Button
          variant="primary"
          size="sm"
          onClick={handleSyncCatalog}
          isLoading={isSyncing}
          data-testid="mappings-sync-btn"
          className="bg-[#072C2C] hover:bg-[#0a3d3d] text-white border border-[#072C2C] font-semibold min-h-[40px] sm:min-h-0 text-xs px-2.5 sm:px-3.5"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Sincronizar catálogo</span>
          <span className="sm:hidden">Sincronizar</span>
        </Button>
      </Topbar>

      <div className="flex-1 overflow-y-auto p-3 sm:p-6 space-y-4 sm:space-y-6">
        {/* 2. Una sola línea de orientación bajo el encabezado */}
        <p
          className="flex items-start gap-2 text-[11.5px] text-neutral-500 -mt-1 bg-blue-50/50 p-2.5 rounded-lg border border-blue-100"
          data-testid="mappings-purpose-line"
        >
          <span className="w-2 h-2 rounded-full bg-[#2563EB] flex-shrink-0 mt-1.5" />
          <span>
            <strong className="text-neutral-900 font-semibold">Para qué sirve:</strong> que cada talla y variante
            tenga el mismo código SKU en la tienda y en BSale. Si el código coincide, el stock y el precio de esa
            talla se actualizan solos; si difiere, el equipo decide qué código queda.
          </span>
        </p>

        {syncBanner && (
          <div
            data-testid="mappings-sync-result"
            className={`rounded-lg px-3.5 py-2 text-xs border flex items-center justify-between ${
              syncBanner.tone === 'ok'
                ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#14532D]'
                : syncBanner.tone === 'warn'
                ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
                : 'bg-[#FEF2F2] border-[#FECACA] text-[#7F1D1D]'
            }`}
          >
            <span>{syncBanner.text}</span>
            <button
              type="button"
              onClick={() => setSyncBanner(null)}
              className="font-bold ml-3 opacity-75 hover:opacity-100 min-h-[36px] min-w-[36px] flex items-center justify-center"
              aria-label="Cerrar aviso"
            >
              ×
            </button>
          </div>
        )}

        {loadError && (
          <div
            data-testid="mappings-load-error"
            className="rounded-lg px-3.5 py-2.5 text-xs border bg-[#FEF2F2] border-[#FECACA] text-[#7F1D1D]"
          >
            {loadError}
          </div>
        )}

        {/* 3. 4 tarjetas KPI */}
        <section className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3" aria-label="Resumen de homologación">
          <div
            className="bg-white border border-neutral-200 rounded-[10px] p-3 sm:px-4 sm:py-3 shadow-2xs"
            data-testid="kpi-confirmed"
          >
            <div className="text-[10px] sm:text-[10.5px] font-bold text-neutral-500 uppercase tracking-wider flex items-center gap-1.5 truncate">
              <span className="w-2 h-2 rounded-full bg-[#16A34A] flex-shrink-0" />
              Prendas Homologadas
            </div>
            <div className="text-xl sm:text-[23px] font-extrabold font-mono text-neutral-900 num-tabular mt-1">
              {metrics !== null ? metrics.confirmed : '—'}
            </div>
            <div className="text-[10px] sm:text-[11px] text-neutral-500 mt-0.5 truncate">Mismo código en ambos lados</div>
          </div>

          <div
            className="bg-white border border-neutral-200 rounded-[10px] p-3 sm:px-4 sm:py-3 shadow-2xs"
            data-testid="kpi-auto-sku"
          >
            <div className="text-[10px] sm:text-[10.5px] font-bold text-neutral-500 uppercase tracking-wider flex items-center gap-1.5 truncate">
              <span className="w-2 h-2 rounded-full bg-[#2563EB] flex-shrink-0" />
              Automáticas
            </div>
            <div className="text-xl sm:text-[23px] font-extrabold font-mono text-neutral-900 num-tabular mt-1">
              {metrics !== null ? metrics.autoSku : '—'}
            </div>
            <div className="text-[10px] sm:text-[11px] text-neutral-500 mt-0.5 truncate">Emparejadas sin intervención</div>
          </div>

          <div
            className="bg-white border border-neutral-200 rounded-[10px] p-3 sm:px-4 sm:py-3 shadow-2xs"
            data-testid="kpi-review-req"
          >
            <div className="text-[10px] sm:text-[10.5px] font-bold text-neutral-500 uppercase tracking-wider flex items-center gap-1.5 truncate">
              <span className="w-2 h-2 rounded-full bg-[#D97706] flex-shrink-0" />
              Por confirmar
            </div>
            <div className="text-xl sm:text-[23px] font-extrabold font-mono text-neutral-900 num-tabular mt-1">
              {metrics !== null ? metrics.reviewReq : '—'}
            </div>
            <div className="text-[10px] sm:text-[11px] text-neutral-500 mt-0.5 truncate">Difieren o falta decisión</div>
          </div>

          <div
            className="bg-white border border-neutral-200 rounded-[10px] p-3 sm:px-4 sm:py-3 shadow-2xs"
            data-testid="kpi-missing-sku"
          >
            <div className="text-[10px] sm:text-[10.5px] font-bold text-neutral-500 uppercase tracking-wider flex items-center gap-1.5 truncate">
              <span className="w-2 h-2 rounded-full bg-[#DC2626] flex-shrink-0" />
              Sin código web
            </div>
            <div className="text-xl sm:text-[23px] font-extrabold font-mono text-neutral-900 num-tabular mt-1">
              {metrics !== null ? metrics.missingSku : '—'}
            </div>
            <div className="text-[10px] sm:text-[11px] text-neutral-500 mt-0.5 truncate">Publicadas sin SKU</div>
          </div>
        </section>

        {/* 4. Una sola barra de filtros */}
        <nav
          className="bg-white rounded-[10px] border border-neutral-200 p-3 sm:py-2.5 shadow-2xs flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3"
          aria-label="Filtros"
        >
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0 max-w-full">
            {filterPills.map((pill) => {
              const isActive = filterStatus === pill.status;
              return (
                <button
                  key={pill.status}
                  type="button"
                  aria-pressed={isActive}
                  data-testid={`filter-pill-${pill.status}`}
                  onClick={() => {
                    setFilterStatus(pill.status);
                    setCurrentPage(1);
                    // Cancela el debounce pendiente: esta consulta inmediata ya
                    // incluye la búsqueda actual (mismos resultados, sin duplicar).
                    searchController.cancel();
                    void fetchMappings(pill.status, search);
                  }}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold border whitespace-nowrap transition flex-shrink-0 min-h-[36px] sm:min-h-0 ${
                    isActive
                      ? 'bg-[#072C2C] text-white border-[#072C2C]'
                      : 'bg-white text-neutral-800 border-neutral-200 hover:text-black'
                  }`}
                >
                  {pill.label}{' '}
                  <span className="num-tabular opacity-80 ml-1">
                    {typeof pill.count === 'number' ? pill.count : '—'}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="relative w-full sm:w-56 ml-auto flex-shrink-0">
            <input
              type="search"
              placeholder="Buscar prenda o código…"
              aria-label="Buscar prenda o código"
              data-testid="mappings-search-input"
              value={search}
              onChange={(e) => {
                const next = e.target.value;
                setSearch(next);
                setCurrentPage(1);
                searchController.schedule(next);
              }}
              className="w-full bg-[#F7F8F8] border border-neutral-200 focus:border-black focus:bg-white rounded-lg pl-8 pr-3 py-2 sm:py-1.5 text-base sm:text-xs text-neutral-900 outline-none transition"
            />
            <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-2.5 top-3 sm:top-2" />
          </div>
        </nav>

        {/* 5. Layout de dos columnas: izquierda 1fr, derecha 372px */}
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_372px] gap-3.5 items-start">
          {/* 6. Panel izquierdo */}
          <section
            className="bg-white rounded-xl border border-neutral-200 overflow-hidden"
            aria-label="Homologación por prenda y talla"
          >
            <div className="px-3 sm:px-4 py-3 sm:py-3.5 flex items-center justify-between border-b border-neutral-100">
              <h2 className="text-xs font-bold text-neutral-900 uppercase tracking-wider">
                Homologación por prenda y talla
              </h2>
              <span className="text-[11px] font-mono text-neutral-500 num-tabular" data-testid="mappings-filtered-count">
                {filteredItems.length} {filteredItems.length === 1 ? 'variante' : 'variantes'}
              </span>
            </div>

            {/* Versión Mobile: Tarjetas apiladas (< 768px) */}
            <div className="md:hidden divide-y divide-neutral-200">
              {isLoading ? (
                <div className="py-12 text-center text-xs text-neutral-500">
                  Consultando homologación de códigos en tiempo real…
                </div>
              ) : loadError && paginatedProducts.length === 0 ? (
                <div className="py-12 text-center text-xs text-[#7F1D1D]">
                  {loadError}
                </div>
              ) : paginatedProducts.length === 0 ? (
                <div className="py-12 text-center text-xs text-neutral-500">
                  No se encontraron variantes con los filtros seleccionados.
                </div>
              ) : (
                paginatedProducts.map((prod) => {
                  const isSelected = prod.productName === selectedProductName;
                  const repVariant =
                    (isSelected && selectedSize
                      ? prod.variants.find((v) => v.size === selectedSize)
                      : undefined) ??
                    priorityVariantForProduct(prod.variants) ??
                    prod.variants[0];
                  const repMissingWeb = repVariant ? isMissingWebSku(repVariant) : false;

                  return (
                    <div
                      key={prod.productName}
                      onClick={() => {
                        setSelectedProductName(prod.productName);
                      }}
                      className={`p-3.5 space-y-3 transition ${
                        isSelected ? 'bg-[#E7F6F1]/50' : 'bg-white'
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <div className="w-12 h-12 rounded-lg overflow-hidden bg-neutral-100 border border-neutral-200 flex items-center justify-center flex-shrink-0">
                          {prod.imageUrl ? (
                            <img
                              src={prod.imageUrl}
                              alt={prod.productName}
                              className="w-full h-full object-cover"
                              loading="lazy"
                            />
                          ) : (
                            <Package className="w-6 h-6 text-neutral-400" />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <h3 className="font-bold text-xs text-neutral-900 truncate">{prod.productName}</h3>
                          <p className="text-[11px] text-neutral-500 truncate mt-0.5">{prod.metaSummary}</p>
                          <span className="inline-block text-[10px] font-bold uppercase tracking-wide text-neutral-500 mt-1">
                            {prod.semLabel}
                          </span>
                        </div>
                      </div>

                      {/* Tallas pills */}
                      <div className="flex items-center gap-1 flex-wrap pt-1 border-t border-neutral-100">
                        <span className="text-[10px] text-neutral-400 font-bold uppercase mr-1">Tallas:</span>
                        {prod.variants.map((v) => {
                          const tone = variantTone(v);
                          return (
                            <span
                              key={`${v.shopifyVariantId}-${v.size}`}
                              className={`w-6 h-6 rounded text-[10px] font-extrabold inline-flex items-center justify-center ${SIZE_CHIP_CLASS[tone]}`}
                            >
                              {v.size}
                            </span>
                          );
                        })}
                      </div>

                      {/* SKUs comparison box */}
                      <div className="grid grid-cols-2 gap-2 bg-neutral-50 rounded-lg p-2.5 text-xs">
                        <div>
                          <span className="text-[9px] uppercase font-bold text-neutral-400 block">Código BSale</span>
                          <span className="font-mono font-semibold text-neutral-900 block truncate text-xs">
                            {repVariant?.bsaleSku || '—'}
                          </span>
                        </div>
                        <div>
                          <span className="text-[9px] uppercase font-bold text-neutral-400 block">Código Web</span>
                          {repMissingWeb ? (
                            <span className="text-[#DC2626] font-bold text-xs block truncate">
                              Sin código
                            </span>
                          ) : (
                            <span className="font-mono font-semibold text-neutral-900 block truncate text-xs">
                              {repVariant?.shopifySku || '—'}
                            </span>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedProductName(prod.productName);
                          setIsMobilePanelOpen(true);
                        }}
                        className="w-full min-h-[44px] rounded-lg bg-[#072C2C] hover:bg-[#0a3a3a] text-white text-xs font-bold transition flex items-center justify-center gap-1.5 shadow-2xs active:scale-[0.99] cursor-pointer"
                      >
                        <SlidersHorizontal className="w-4 h-4 text-[#00D4AA]" />
                        <span>Gestionar Homologación</span>
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {/* Versión Desktop: Tabla (>= 768px) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-xs border-collapse" data-testid="mappings-table">
                <thead className="bg-[#072C2C] text-white text-[10px] uppercase tracking-[0.06em] font-bold">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Prenda</th>
                    <th className="px-3 py-2.5 text-left">Estado por talla</th>
                    <th className="px-3 py-2.5 text-left">Código en BSale</th>
                    <th className="px-3 py-2.5 text-left">Código en la web</th>
                    <th className="px-3 py-2.5 text-center whitespace-nowrap">Acción</th>
                  </tr>
                </thead>
                <tbody>
                  {isLoading ? (
                    <tr>
                      <td colSpan={5} className="py-12 text-center text-xs text-neutral-500">
                        Consultando homologación de códigos en tiempo real…
                      </td>
                    </tr>
                  ) : loadError && paginatedProducts.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-12 text-center text-xs text-[#7F1D1D]">
                        {loadError}
                      </td>
                    </tr>
                  ) : paginatedProducts.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-12 text-center text-xs text-neutral-500">
                        No se encontraron variantes con los filtros seleccionados.
                      </td>
                    </tr>
                  ) : (
                    paginatedProducts.map((prod) => {
                      const isSelected = prod.productName === selectedProductName;
                      const repVariant =
                        (isSelected && selectedSize
                          ? prod.variants.find((v) => v.size === selectedSize)
                          : undefined) ??
                        priorityVariantForProduct(prod.variants) ??
                        prod.variants[0];
                      const repMissingWeb = repVariant ? isMissingWebSku(repVariant) : false;

                      return (
                        <tr
                          key={prod.productName}
                          onClick={() => setSelectedProductName(prod.productName)}
                          data-testid="mappings-product-row"
                          className={`cursor-pointer border-t border-neutral-200 transition ${
                            isSelected
                              ? 'bg-[#E7F6F1] shadow-[inset_3px_0_0_#072C2C]'
                              : 'hover:bg-[#EDEADE]'
                          }`}
                        >
                          <td className="px-3 py-2.5">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div className="w-[30px] h-[30px] rounded-md overflow-hidden bg-neutral-100 border border-neutral-200 flex items-center justify-center flex-shrink-0">
                                {prod.imageUrl ? (
                                  <img
                                    src={prod.imageUrl}
                                    alt={prod.productName}
                                    className="w-full h-full object-cover"
                                    loading="lazy"
                                  />
                                ) : (
                                  <Package className="w-4 h-4 text-neutral-400" />
                                )}
                              </div>
                              <div className="min-w-0">
                                <strong className="text-xs font-semibold text-neutral-900 block leading-tight">
                                  {prod.productName}
                                </strong>
                                <span className="text-[10px] text-neutral-500 leading-tight block mt-0.5">
                                  {prod.metaSummary}
                                </span>
                              </div>
                            </div>
                          </td>

                          <td className="px-3 py-2.5">
                            <div className="flex flex-wrap items-center gap-1.5" data-testid="mappings-sem">
                              {prod.variants.map((v) => {
                                const tone = variantTone(v);
                                return (
                                  <span
                                    key={`${v.shopifyVariantId}-${v.size}`}
                                    title={`Talla ${v.size}`}
                                    className={`w-5 h-5 rounded-[6px] text-[9.5px] font-extrabold inline-flex items-center justify-center px-1 ${SIZE_CHIP_CLASS[tone]}`}
                                  >
                                    {v.size}
                                  </span>
                                );
                              })}
                              <span className="text-[10px] font-bold uppercase tracking-wide text-neutral-500 ml-1">
                                {prod.semLabel}
                              </span>
                            </div>
                          </td>

                          <td className="px-3 py-2.5 font-mono text-[11px] text-neutral-900">
                            {repVariant?.bsaleSku || '—'}
                          </td>

                          <td className="px-3 py-2.5">
                            {repMissingWeb ? (
                              <span className="text-[#DC2626] font-bold text-[10.5px]">
                                Sin código asignado
                              </span>
                            ) : (
                              <span className="font-mono text-[11px] text-neutral-900">
                                {repVariant?.shopifySku}
                              </span>
                            )}
                          </td>

                          <td className="px-3 py-2.5 text-center whitespace-nowrap">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedProductName(prod.productName);
                              }}
                              data-testid="mappings-manage-row"
                              className="inline-flex items-center justify-center whitespace-nowrap bg-[#072C2C] text-white border border-[#072C2C] rounded-[7px] px-2.5 py-1.5 text-[10.5px] font-bold leading-none shrink-0"
                            >
                              Gestionar
                            </button>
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
              totalItems={groupedProducts.length}
              pageSize={pageSize}
              onPageChange={setCurrentPage}
              onPageSizeChange={setPageSize}
            />
          </section>

          {/* Desktop Side Management Panel (>= 1024px) */}
          <div className="hidden lg:block">
            {selectedProduct ? (
              <MappingsManagePanel
                key={`${selectedProduct.productName}::${selectedSize}`}
                product={selectedProduct}
                selectedSize={selectedSize}
                onSelectSize={setSelectedSize}
                onRehomologate={handleSyncCatalog}
                isSyncing={isSyncing}
              />
            ) : (
              <aside className="lg:sticky lg:top-4" aria-label="Gestionar homologación">
                <div className="bg-white border border-neutral-200 rounded-xl px-4 py-10 text-center text-xs text-neutral-500">
                  Selecciona una prenda para gestionar la homologación de sus códigos.
                </div>
              </aside>
            )}
          </div>
        </div>

        {/* Mobile Floating Action Button (FAB) para abrir MappingsManagePanel */}
        {selectedProduct && (
          <button
            type="button"
            onClick={() => setIsMobilePanelOpen(true)}
            data-testid="mappings-mobile-fab"
            className="lg:hidden fixed right-4 bottom-20 z-40 bg-[#072C2C] text-white pl-3.5 pr-4 py-2.5 rounded-full shadow-2xl flex items-center gap-2 border border-white/20 min-h-[48px] active:scale-95 transition"
            aria-label="Abrir panel de homologación"
          >
            <SlidersHorizontal className="w-4 h-4 text-[#00D4AA]" />
            <span className="text-xs font-bold truncate max-w-[140px]">Homologar</span>
          </button>
        )}

        {/* Mobile Drawer para MappingsManagePanel (Sheet deslizable desde la derecha) */}
        {isMobilePanelOpen && selectedProduct && (
          <div className="lg:hidden fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Panel de homologación de códigos">
            <div
              className="fixed inset-0 bg-neutral-900/60 backdrop-blur-xs transition-opacity animate-in fade-in duration-200"
              onClick={() => setIsMobilePanelOpen(false)}
              aria-hidden="true"
            />
            <div className="relative w-full max-w-md h-full bg-white shadow-2xl flex flex-col z-10 animate-in slide-in-from-right duration-200 overflow-y-auto">
              <div className="sticky top-0 z-20 bg-[#072C2C] text-white px-4 py-3 flex items-center justify-between shadow-xs">
                <div className="min-w-0">
                  <span className="font-bold text-xs uppercase tracking-wider text-[#00D4AA] block">Panel de Homologación</span>
                  <h3 className="text-sm font-semibold truncate text-white">{selectedProduct.productName}</h3>
                </div>
                <button
                  onClick={() => setIsMobilePanelOpen(false)}
                  className="min-h-[44px] min-w-[44px] -mr-2 p-2 rounded-lg text-neutral-300 hover:text-white flex items-center justify-center transition"
                  aria-label="Cerrar panel de homologación"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="p-4 flex-1 pb-24">
                <MappingsManagePanel
                  key={`mobile::${selectedProduct.productName}::${selectedSize}`}
                  product={selectedProduct}
                  selectedSize={selectedSize}
                  onSelectSize={setSelectedSize}
                  onRehomologate={handleSyncCatalog}
                  isSyncing={isSyncing}
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
