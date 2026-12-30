'use client';

import React, { useEffect, useState, useMemo } from 'react';
import { Topbar } from '@/components/layout/topbar';
import { Button } from '@/components/ui/button';
import { Pagination } from '@/components/ui/pagination';
import { RefreshCw, Search, Package, ShieldCheck, X, SlidersHorizontal } from 'lucide-react';
import {
  SnapshotItem,
  GroupedInventoryProduct,
  groupProducts,
  formatPhysical,
  formatRetention,
  formatUnits,
  listingSummary,
} from './components/inventory-utils';
import { ManagePanel } from './components/ManagePanel';

interface SyncLine {
  tone: 'idle' | 'ok' | 'warn' | 'error';
  text: string;
}

const SEM_CHIP_CLASS: Record<string, string> = {
  ok: 'bg-[#DCFCE7] text-[#166534]',
  low: 'bg-[#FEF3C7] text-[#92400E]',
  out: 'bg-[#FEE2E2] text-[#991B1B]',
};

function formatSyncTime(iso: string | null | undefined): string {
  if (!iso) return 'sin datos';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'sin datos';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) return `hoy, ${hh}:${mm}`;
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}, ${hh}:${mm}`;
}

export default function InventoryPage() {
  const [items, setItems] = useState<SnapshotItem[]>([]);
  const [webPriceByProduct, setWebPriceByProduct] = useState<Record<string, number | null>>({});
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<string>('ALL');
  const [isLoading, setIsLoading] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncLine, setSyncLine] = useState<SyncLine>({ tone: 'idle', text: 'Última sincronización: sin datos' });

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

  const fetchSnapshots = async (query = '', silent = false) => {
    if (!silent) setIsLoading(true);
    try {
      const url = query
        ? `/api/inventory/snapshots?search=${encodeURIComponent(query)}`
        : '/api/inventory/snapshots';
      const res = await fetch(url, { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setItems(data.items || []);
      }
    } catch {
      // Fallback
    } finally {
      if (!silent) setIsLoading(false);
    }
  };

  useEffect(() => {
    // R2.22 (T58): aborta la request de prices si el efecto se limpia
    // (navegación/desmonte) — una request colgada ya no acumula `.then`
    // tardíos sobre el estado de la página.
    const controller = new AbortController();
    fetchSnapshots();
    fetch('/api/inventory/prices', { credentials: 'include', signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data || !Array.isArray(data.items)) return;
        const map: Record<string, number | null> = {};
        for (const it of data.items) {
          const pName = String(it?.productName ?? '').trim().toLowerCase();
          const shopPrice =
            it?.shopify?.ok && typeof it?.shopify?.price === 'number' ? it.shopify.price : null;
          if (pName && shopPrice !== null && map[pName] === undefined) {
            map[pName] = shopPrice;
          }
        }
        setWebPriceByProduct(map);
      })
      .catch(() => {
        // Honest fallback: cell renders "—" (o abort silencioso en cleanup)
      });
    return () => {
      controller.abort();
    };
  }, []);

  // Honest sync line: real last-synced time from the snapshots themselves.
  useEffect(() => {
    if (items.length === 0) return;
    const latest = items
      .map((i) => i.lastSyncedAt)
      .filter((v): v is string => !!v)
      .sort()
      .pop();
    setSyncLine((prev) =>
      prev.tone === 'idle' ? { tone: 'idle', text: `Última sincronización: ${formatSyncTime(latest)}` } : prev,
    );
  }, [items]);

  const handleManualSync = async () => {
    setIsSyncing(true);
    setSyncLine({ tone: 'idle', text: 'Sincronizando stock…' });
    try {
      const res = await fetch('/api/inventory/sync-now', {
        method: 'POST',
        credentials: 'include',
      });
      if (!res.ok) {
        setSyncLine({ tone: 'error', text: `Error en sincronización: HTTP ${res.status}` });
        return;
      }
      const summary = await res.json();
      const writes = summary.liveWritesExecuted ?? 0;
      const detail = `Evaluadas: ${summary.totalEvaluated ?? 0} · Omitidas: ${summary.omittedCount ?? 0} · ${
        summary.executionTimeMs ?? 0
      } ms`;
      if (writes > 0) {
        setSyncLine({
          tone: 'ok',
          text: `Última sincronización: ahora · ${writes} variantes escritas en Shopify · Modo: escritura habilitada · ${detail}`,
        });
      } else {
        // Honest no-op: the response carried no writes.
        setSyncLine({
          tone: 'warn',
          text: `Última sincronización: ahora · Escritura deshabilitada — solo lectura · ${detail}`,
        });
      }
      await fetchSnapshots(search);
    } catch (err: any) {
      setSyncLine({ tone: 'error', text: `Error en sincronización: ${err?.message || 'fallo de red'}` });
    } finally {
      setIsSyncing(false);
    }
  };

  const groupedProducts: GroupedInventoryProduct[] = useMemo(() => groupProducts(items), [items]);

  // Filtered by semaphore bucket, packs or search
  const filteredProducts = useMemo(() => {
    return groupedProducts.filter((p) => {
      if (filterMode === 'IN_STOCK' && p.stockStatus !== 'IN_STOCK') return false;
      if (filterMode === 'LOW_STOCK' && p.stockStatus !== 'LOW_STOCK') return false;
      if (filterMode === 'OUT_OF_STOCK' && p.stockStatus !== 'OUT_OF_STOCK') return false;
      if (filterMode === 'SHARED' && !p.hasSharedGroup) return false;
      if (filterMode === 'PACK' && !p.variants.some((v) => v.listingType === 'CREA_TU_PACK')) return false;
      if (filterMode === 'INDIVIDUAL' && p.variants.every((v) => v.listingType === 'CREA_TU_PACK')) return false;

      if (search) {
        const q = search.toLowerCase();
        const matchName = p.productName.toLowerCase().includes(q);
        const matchSku = p.variants.some((v) => (v.bsaleSku || '').toLowerCase().includes(q));
        return matchName || matchSku;
      }
      return true;
    });
  }, [groupedProducts, filterMode, search]);

  const paginatedProducts = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredProducts.slice(start, start + pageSize);
  }, [filteredProducts, currentPage, pageSize]);

  const selectedProduct: GroupedInventoryProduct | undefined = useMemo(
    () => groupedProducts.find((p) => p.productName === selectedProductName),
    [groupedProducts, selectedProductName],
  );

  // Keep a product selected so the panel is never empty while rows exist.
  useEffect(() => {
    if (paginatedProducts.length === 0) return;
    if (!paginatedProducts.some((p) => p.productName === selectedProductName)) {
      setSelectedProductName(paginatedProducts[0].productName);
    }
  }, [paginatedProducts, selectedProductName]);

  // Size selection defaults to the size with a physical shortage first ("gestión primero").
  useEffect(() => {
    if (!selectedProduct) {
      setSelectedSize(null);
      return;
    }
    const shortage = selectedProduct.sizeGroups.find((sg) => sg.physical < 0);
    setSelectedSize(shortage ? shortage.size : selectedProduct.sizeGroups[0]?.size ?? null);
  }, [selectedProduct?.productName]); // eslint-disable-line react-hooks/exhaustive-deps

  // KPIs
  const inStockCount = groupedProducts.filter((p) => p.stockStatus === 'IN_STOCK').length;
  const lowStockCount = groupedProducts.filter((p) => p.stockStatus === 'LOW_STOCK').length;
  const outOfStockCount = groupedProducts.filter((p) => p.stockStatus === 'OUT_OF_STOCK').length;
  const totalReserved = items.reduce((acc, i) => acc + i.reservedPending, 0);

  const filterOptions = [
    { mode: 'ALL', label: `Todos (${groupedProducts.length})` },
    { mode: 'IN_STOCK', label: `En Stock (${inStockCount})` },
    { mode: 'LOW_STOCK', label: `Poco Stock (${lowStockCount})` },
    { mode: 'OUT_OF_STOCK', label: `Agotados (${outOfStockCount})` },
    { mode: 'SHARED', label: `Packs (${groupedProducts.filter((p) => p.hasSharedGroup).length})` },
    { mode: 'PACK', label: 'Solo Crea Tu Pack' },
    { mode: 'INDIVIDUAL', label: 'Solo Venta Individual' },
  ];

  return (
    <>
      <Topbar title="Stock y Existencias" subtitle="Semáforo de Disponibilidad · Almacén Lima Norte → Tienda Online">
        <Button variant="sync" size="sm" onClick={handleManualSync} isLoading={isSyncing} className="min-h-[40px] sm:min-h-0 text-xs px-2.5 sm:px-3.5">
          <RefreshCw className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Sincronizar Stock Ahora</span>
          <span className="sm:hidden">Sincronizar</span>
        </Button>
      </Topbar>

      <div className="flex-1 overflow-y-auto p-3 sm:p-6 space-y-4 sm:space-y-6">
        {/* Honest sync status line: it always states what really happened. */}
        <div className="flex items-center gap-1.5 text-[10px] text-neutral-400 -mb-2 sm:-mb-4" data-testid="inventory-sync-status">
          <span
            className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${
              syncLine.tone === 'ok'
                ? 'bg-emerald-500'
                : syncLine.tone === 'warn'
                ? 'bg-amber-500'
                : syncLine.tone === 'error'
                ? 'bg-red-600'
                : 'bg-neutral-400'
            }`}
          />
          <span className="truncate">{syncLine.text}</span>
        </div>

        {/* Banner de Ayuda / Regla de Negocio */}
        <div className="bg-[#072C2C] text-white p-3 sm:p-3.5 rounded-lg flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 sm:gap-4 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="w-7 h-7 rounded-full bg-[#00D4AA]/20 flex items-center justify-center text-[#00D4AA] flex-shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div className="text-xs">
              <strong className="text-[#00D4AA] block">Regla de Protección de Stock FUSE (Tope Máximo 3)</strong>
              <span className="text-neutral-300">
                Para prevenir sobreventas, la tienda online nunca muestra más de 3 unidades por talla, restando
                automáticamente las compras en proceso de empaque.
              </span>
            </div>
          </div>
          <div className="text-[11px] font-mono text-neutral-300 whitespace-nowrap bg-black/30 px-2.5 py-1 rounded">
            Sincronización automática cada 5 min
          </div>
        </div>

        {/* Semáforo de Existencias (KPIs de Estado) */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-4">
          <div className="bg-white border border-neutral-200 rounded-lg p-3 sm:p-4 shadow-2xs">
            <div className="text-[10px] sm:text-[11px] font-bold text-neutral-500 uppercase flex items-center gap-1.5 truncate">
              <span className="w-2 h-2 rounded-full bg-emerald-500 flex-shrink-0"></span>
              En stock
            </div>
            <div className="text-xl sm:text-2xl font-black font-mono text-neutral-900 num-tabular mt-1">{inStockCount}</div>
            <div className="text-[10px] sm:text-[11px] text-neutral-500 mt-0.5 truncate">Disponibilidad plena</div>
          </div>
          <div className="bg-white border border-neutral-200 rounded-lg p-3 sm:p-4 shadow-2xs">
            <div className="text-[10px] sm:text-[11px] font-bold text-neutral-500 uppercase flex items-center gap-1.5 truncate">
              <span className="w-2 h-2 rounded-full bg-amber-500 flex-shrink-0"></span>
              Poco stock
            </div>
            <div className="text-xl sm:text-2xl font-black font-mono text-neutral-900 num-tabular mt-1">{lowStockCount}</div>
            <div className="text-[10px] sm:text-[11px] text-neutral-500 mt-0.5 truncate">1–2 uds restantes</div>
          </div>
          <div className="bg-white border border-neutral-200 rounded-lg p-3 sm:p-4 shadow-2xs">
            <div className="text-[10px] sm:text-[11px] font-bold text-neutral-500 uppercase flex items-center gap-1.5 truncate">
              <span className="w-2 h-2 rounded-full bg-red-600 flex-shrink-0"></span>
              Agotados
            </div>
            <div className="text-xl sm:text-2xl font-black font-mono text-neutral-900 num-tabular mt-1">{outOfStockCount}</div>
            <div className="text-[10px] sm:text-[11px] text-neutral-500 mt-0.5 truncate">Sin stock (0 uds)</div>
          </div>
          <div className="bg-white border border-neutral-200 rounded-lg p-3 sm:p-4 shadow-2xs">
            <div className="text-[10px] sm:text-[11px] font-bold text-neutral-500 uppercase flex items-center gap-1.5 truncate">
              <span className="w-2 h-2 rounded-full bg-blue-600 flex-shrink-0"></span>
              En empaque
            </div>
            <div
              className={`font-black font-mono num-tabular mt-1 ${
                totalReserved > 0 ? 'text-xl sm:text-2xl text-neutral-900' : 'text-sm sm:text-base text-neutral-500'
              }`}
            >
              {totalReserved > 0 ? `${totalReserved} uds` : '0 uds'}
            </div>
            <div className="text-[10px] sm:text-[11px] text-neutral-500 mt-0.5 truncate">Retenidas por ventas</div>
          </div>
        </div>

        {/* Filtros por semáforo / packs + buscador */}
        <div className="bg-white rounded-lg border border-op-border p-3 sm:p-4 shadow-sm flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 sm:gap-4">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0 max-w-full">
            {filterOptions.map((opt) => (
              <button
                key={opt.mode}
                type="button"
                onClick={() => {
                  setFilterMode(opt.mode);
                  setCurrentPage(1);
                }}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border whitespace-nowrap transition flex-shrink-0 min-h-[36px] sm:min-h-0 ${
                  filterMode === opt.mode
                    ? 'bg-[#072C2C] text-white border-[#072C2C]'
                    : 'bg-white text-neutral-700 border-neutral-200 hover:text-black'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-56 ml-auto flex-shrink-0">
            <input
              type="text"
              placeholder="Buscar prenda..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full bg-neutral-50 border border-neutral-300 focus:border-black focus:bg-white rounded-lg pl-8 pr-3 py-2 sm:py-1.5 text-base sm:text-xs text-neutral-900 outline-none transition"
            />
            <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-2.5 top-3 sm:top-2.5" />
          </div>
        </div>

        {/* Layout del artboard: tabla + panel lateral de gestión */}
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_364px] gap-3.5 items-start">
          <section className="bg-white rounded-xl border border-neutral-200 overflow-hidden" aria-label="Tablero de disponibilidad">
            <div className="px-3 sm:px-4 py-3 sm:py-3.5 flex items-center justify-between border-b border-neutral-100">
              <div>
                <h2 className="text-xs font-bold text-neutral-900 uppercase tracking-wider">
                  Tablero de disponibilidad por prenda y talla
                </h2>
                <p className="text-[11px] text-neutral-500 mt-0.5">
                  Selecciona una prenda para gestionar sus existencias.
                </p>
              </div>
              <span className="text-[11px] font-mono text-neutral-500 num-tabular">
                {filteredProducts.length} modelos
              </span>
            </div>

            {/* Versión Mobile: Tarjetas apiladas (< 768px) */}
            <div className="md:hidden divide-y divide-neutral-200">
              {isLoading ? (
                <div className="py-12 text-center text-xs text-neutral-500">
                  Calculando disponibilidad de stock en tiempo real...
                </div>
              ) : paginatedProducts.length === 0 ? (
                <div className="py-12 text-center text-xs text-neutral-500">
                  No se encontraron modelos con los filtros seleccionados.
                </div>
              ) : (
                paginatedProducts.map((prod) => {
                  const isSelected = prod.productName === selectedProductName;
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
                            <img src={prod.imageUrl} alt={prod.productName} className="w-full h-full object-cover" loading="lazy" />
                          ) : (
                            <Package className="w-6 h-6 text-neutral-400" />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <h3 className="font-bold text-xs text-neutral-900 truncate">{prod.productName}</h3>
                          <p className="text-[11px] text-neutral-500 truncate mt-0.5">{listingSummary(prod.variants)}</p>
                          <div className="flex items-center gap-1.5 mt-1">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                prod.stockStatus === 'IN_STOCK'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : prod.stockStatus === 'LOW_STOCK'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-red-100 text-red-800'
                              }`}
                            >
                              {prod.semLabel}
                            </span>
                            {prod.hasSharedGroup && (
                              <span className="bg-purple-100 text-purple-800 text-[10px] font-bold px-1.5 py-0.2 rounded font-mono">
                                Pack
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Tallas pills */}
                      <div className="flex items-center gap-1 flex-wrap pt-1 border-t border-neutral-100">
                        <span className="text-[10px] text-neutral-400 font-bold uppercase mr-1">Tallas:</span>
                        {prod.sizeGroups.map((sg) => (
                          <span
                            key={sg.size}
                            className={`w-6 h-6 rounded text-[10px] font-extrabold inline-flex items-center justify-center ${
                              SEM_CHIP_CLASS[sg.chip]
                            }`}
                          >
                            {sg.size}
                          </span>
                        ))}
                      </div>

                      {/* Metric Stats Grid */}
                      <div className="grid grid-cols-4 gap-2 bg-neutral-50 rounded-lg p-2 text-center text-xs">
                        <div>
                          <span className="text-[9px] uppercase font-bold text-neutral-400 block">Físico</span>
                          <span className="font-mono font-bold text-neutral-900 num-tabular text-xs">
                            {formatPhysical(prod.totalBsaleAvailable)}
                          </span>
                        </div>
                        <div>
                          <span className="text-[9px] uppercase font-bold text-neutral-400 block">Retención</span>
                          <span className="font-mono text-neutral-700 num-tabular text-xs">
                            {prod.totalReservedPending === 0 ? '0' : formatRetention(prod.totalReservedPending)}
                          </span>
                        </div>
                        <div>
                          <span className="text-[9px] uppercase font-bold text-neutral-400 block">Disp. Web</span>
                          <span className="font-mono font-bold text-emerald-700 num-tabular text-xs">
                            {formatUnits(prod.totalEffectiveTarget)}
                          </span>
                        </div>
                        <div>
                          <span className="text-[9px] uppercase font-bold text-neutral-400 block">Precio</span>
                          <span className="font-mono font-semibold text-neutral-900 num-tabular text-xs">
                            {typeof webPriceByProduct[prod.productName.trim().toLowerCase()] === 'number'
                              ? `S/ ${webPriceByProduct[prod.productName.trim().toLowerCase()]!.toFixed(2)}`
                              : '—'}
                          </span>
                        </div>
                      </div>

                      {/* Button Gestionar Prenda */}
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
                        <span>Gestionar Prenda y Stock</span>
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {/* Versión Desktop: Tabla (>= 768px) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full table-fixed text-xs border-collapse">
                <colgroup>
                  <col className="w-[21%]" />
                  <col className="w-[9%]" />
                  <col className="w-[12%]" />
                  <col className="w-[10%]" />
                  <col className="w-[10%]" />
                  <col className="w-[13%]" />
                  <col className="w-[10%]" />
                  <col className="w-[15%]" />
                </colgroup>
                <thead className="bg-[#072C2C] text-white text-[9.5px] uppercase tracking-[0.04em] font-bold leading-tight">
                  <tr>
                    <th className="px-2 py-2.5 text-left">Prenda</th>
                    <th className="px-1 py-2.5 text-right">Físico</th>
                    <th className="px-1 py-2.5 text-right">Retención web</th>
                    <th className="px-1 py-2.5 text-right">Disponible web</th>
                    <th className="px-1 py-2.5 text-right">Precio web</th>
                    <th className="px-1.5 py-2.5 text-left">Semáforo</th>
                    <th className="px-1 py-2.5 text-right">Publicado</th>
                    <th className="px-1.5 py-2.5 text-center whitespace-nowrap">Acción</th>
                  </tr>
                </thead>
                <tbody>
                  {isLoading ? (
                    <tr>
                      <td colSpan={8} className="py-12 text-center text-xs text-neutral-500">
                        Calculando disponibilidad de stock en tiempo real...
                      </td>
                    </tr>
                  ) : paginatedProducts.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-12 text-center text-xs text-neutral-500">
                        No se encontraron modelos con los filtros seleccionados.
                      </td>
                    </tr>
                  ) : (
                    paginatedProducts.map((prod) => {
                      const isSelected = prod.productName === selectedProductName;
                      return (
                        <tr
                          key={prod.productName}
                          onClick={() => setSelectedProductName(prod.productName)}
                          className={`cursor-pointer border-t border-neutral-200 transition ${
                            isSelected
                              ? 'bg-[#E7F6F1] shadow-[inset_3px_0_0_#072C2C]'
                              : 'hover:bg-[#EDEADE]'
                          }`}
                        >
                          <td className="px-2 py-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <div className="w-8 h-8 rounded-md overflow-hidden bg-neutral-100 border border-neutral-200 flex items-center justify-center flex-shrink-0">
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
                                <strong className="text-[11.5px] font-semibold text-neutral-900 block leading-tight">
                                  {prod.productName}
                                </strong>
                                <span className="text-[9.5px] text-neutral-500 leading-tight block">
                                  {prod.sizeGroups.length} tallas · {listingSummary(prod.variants)}
                                </span>
                              </div>
                            </div>
                          </td>
                          <td className="px-1.5 py-2 text-right font-mono font-semibold text-neutral-900 num-tabular whitespace-nowrap text-[11px]">
                            {formatPhysical(prod.totalBsaleAvailable)}
                          </td>
                          <td className="px-1.5 py-2 text-right num-tabular leading-tight">
                            {prod.totalReservedPending === 0 ? (
                              <span className="text-neutral-400 italic text-[10.5px]">Sin retenciones</span>
                            ) : (
                              <strong className="text-neutral-900 text-[11px]">
                                {formatRetention(prod.totalReservedPending)}
                              </strong>
                            )}
                          </td>
                          <td className="px-1.5 py-2 text-right font-mono text-neutral-900 num-tabular whitespace-nowrap text-[11px]">
                            {formatUnits(prod.totalEffectiveTarget)}
                          </td>
                          <td className="px-1.5 py-2 text-right num-tabular whitespace-nowrap font-semibold text-neutral-900 text-[11px]">
                            {typeof webPriceByProduct[prod.productName.trim().toLowerCase()] === 'number' ? (
                              `S/ ${webPriceByProduct[prod.productName.trim().toLowerCase()]!.toFixed(2)}`
                            ) : (
                              <span className="text-neutral-400 font-normal" title="Precio web no disponible">
                                —
                              </span>
                            )}
                          </td>
                          <td className="px-1.5 py-2">
                            <div className="flex flex-wrap items-center gap-1" data-testid="inventory-sem">
                              {prod.sizeGroups.map((sg) => (
                                <span
                                  key={sg.size}
                                  title={`Talla ${sg.size}`}
                                  className={`w-[18px] h-[18px] rounded text-[9px] font-extrabold inline-flex items-center justify-center ${
                                    SEM_CHIP_CLASS[sg.chip]
                                  }`}
                                >
                                  {sg.size}
                                </span>
                              ))}
                              <span className="text-[9.5px] font-bold uppercase tracking-wide text-neutral-500 leading-tight">
                                {prod.semLabel}
                              </span>
                            </div>
                          </td>
                          <td className="px-1.5 py-2 text-right font-mono text-neutral-900 num-tabular whitespace-nowrap text-[11px]">
                            {formatUnits(prod.totalShopifyPublished)}
                          </td>
                          <td className="px-2 py-2 text-center whitespace-nowrap">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedProductName(prod.productName);
                              }}
                              data-testid="inventory-manage-row"
                              className="inline-flex items-center justify-center whitespace-nowrap bg-[#072C2C] text-white border border-[#072C2C] rounded-[7px] px-2.5 py-1.5 text-[10px] font-bold leading-none shrink-0"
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
              totalItems={filteredProducts.length}
              pageSize={pageSize}
              onPageChange={setCurrentPage}
              onPageSizeChange={setPageSize}
            />
          </section>

          {/* Desktop Side Management Panel (>= 1024px) */}
          <div className="hidden lg:block">
            {selectedProduct ? (
              <ManagePanel
                key={`${selectedProduct.productName}::${selectedSize}`}
                product={selectedProduct}
                selectedSize={selectedSize}
                onSelectSize={setSelectedSize}
                onActionComplete={() => fetchSnapshots(search, true)}
              />
            ) : (
              <aside className="lg:sticky lg:top-4" aria-label="Gestionar prenda">
                <div className="bg-white border border-neutral-200 rounded-xl px-4 py-10 text-center text-xs text-neutral-500">
                  Selecciona una prenda para gestionar sus existencias.
                </div>
              </aside>
            )}
          </div>
        </div>

        {/* Mobile Floating Action Button (FAB) para abrir ManagePanel */}
        {selectedProduct && (
          <button
            type="button"
            onClick={() => setIsMobilePanelOpen(true)}
            data-testid="inventory-mobile-fab"
            className="lg:hidden fixed right-4 bottom-20 z-40 bg-[#072C2C] text-white pl-3.5 pr-4 py-2.5 rounded-full shadow-2xl flex items-center gap-2 border border-white/20 min-h-[48px] active:scale-95 transition"
            aria-label="Abrir panel de gestión de stock"
          >
            <SlidersHorizontal className="w-4 h-4 text-[#00D4AA]" />
            <span className="text-xs font-bold truncate max-w-[140px]">Gestionar</span>
          </button>
        )}

        {/* Mobile Drawer para ManagePanel (Sheet deslizable desde la derecha) */}
        {isMobilePanelOpen && selectedProduct && (
          <div className="lg:hidden fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Panel de gestión de stock">
            <div
              className="fixed inset-0 bg-neutral-900/60 backdrop-blur-xs transition-opacity animate-in fade-in duration-200"
              onClick={() => setIsMobilePanelOpen(false)}
              aria-hidden="true"
            />
            <div className="relative w-full max-w-md h-full bg-white shadow-2xl flex flex-col z-10 animate-in slide-in-from-right duration-200 overflow-y-auto">
              <div className="sticky top-0 z-20 bg-[#072C2C] text-white px-4 py-3 flex items-center justify-between shadow-xs">
                <div className="min-w-0">
                  <span className="font-bold text-xs uppercase tracking-wider text-[#00D4AA] block">Panel de Gestión</span>
                  <h3 className="text-sm font-semibold truncate text-white">{selectedProduct.productName}</h3>
                </div>
                <button
                  onClick={() => setIsMobilePanelOpen(false)}
                  className="min-h-[44px] min-w-[44px] -mr-2 p-2 rounded-lg text-neutral-300 hover:text-white flex items-center justify-center transition"
                  aria-label="Cerrar panel de gestión"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="p-4 flex-1 pb-24">
                <ManagePanel
                  key={`mobile::${selectedProduct.productName}::${selectedSize}`}
                  product={selectedProduct}
                  selectedSize={selectedSize}
                  onSelectSize={setSelectedSize}
                  onActionComplete={() => {
                    fetchSnapshots(search, true);
                  }}
                />
              </div>
            </div>
          </div>
        )}

      </div>
    </>
  );
}
