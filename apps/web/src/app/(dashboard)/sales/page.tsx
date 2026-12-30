'use client';

import React, { useCallback, useEffect, useState, useMemo, useRef } from 'react';
import { Topbar } from '@/components/layout/topbar';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Select } from '@/components/ui/select';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Search, AlertTriangle, RefreshCw, CheckCircle2, ChevronDown, X, Clock } from 'lucide-react';
import {
  ORIGIN_FILTER_OPTIONS,
  CHANNEL_FILTER_OPTIONS,
  MODALITY_FILTER_OPTIONS,
  PHASE_FILTER_OPTIONS,
  SALES_SEARCH_DEBOUNCE_MS,
  createDebouncedSearchController,
  filterAndSortSalesOrders,
  formatCronCountdown,
  buildSalesListPath,
  buildSalesQueryParams,
  navigateToSalesOrderDetail,
  parseSalesListState,
  SalesOrdersTableCard,
  type ModalityFilter,
  type PhaseFilter,
  type OrderRecord,
  type OrderChannel,
  type OriginFilterKey,
  type SalesListState,
} from './sales-table';

function SalesPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const searchParamsKey = searchParams.toString();
  const listState = useMemo(
    () => parseSalesListState(new URLSearchParams(searchParamsKey)),
    [searchParamsKey],
  );
  const {
    state: filterState,
    search,
    selectedOrigins,
    channelFilter,
    modalityFilter,
    phaseFilter,
    dateFrom,
    dateTo,
    page: currentPage,
    pageSize,
  } = listState;
  const listStateRef = useRef<SalesListState>(listState);
  const [searchInput, setSearchInput] = useState(search);
  const [items, setItems] = useState<OrderRecord[]>([]);
  const [metrics, setMetrics] = useState({
    total: 0,
    received: 0,
    completed: 0,
    reconciling: 0,
    reviewReq: 0,
  });
  const [isLoading, setIsLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [isSyncingOrders, setIsSyncingOrders] = useState(false);
  const [reconcilingId, setReconcilingId] = useState<string | null>(null);
  const [notification, setNotification] = useState<string | null>(null);
  const [showBsaleTienda, setShowBsaleTienda] = useState(false);
  const [cronStatus, setCronStatus] = useState<{
    nextRunAt: string;
    lastRunAt: string | null;
    serverOffsetMs: number;
  } | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const isFetchingCronRef = useRef(false);
  const cronRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // R2.18 — guarda de secuencia: cada solicitud de listado recibe un id
  // monótonamente creciente; solo la última respuesta aplica estados.
  const requestSeqRef = useRef(0);
  const ordersAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    listStateRef.current = listState;
  }, [listState]);

  useEffect(() => {
    setSearchInput(search);
  }, [search]);

  const fetchCronStatus = useCallback(async () => {
    if (isFetchingCronRef.current) return;
    isFetchingCronRef.current = true;
    try {
      const res = await fetch('/api/sales/cron-status', { credentials: 'include' });
      if (!res.ok) {
        setCronStatus(null);
        return;
      }
      const data = await res.json();
      const nextRunAt = data?.bsaleSync?.nextRunAt;
      if (typeof nextRunAt !== 'string' || !Number.isFinite(new Date(nextRunAt).getTime())) {
        setCronStatus(null);
        return;
      }
      const parsedServerMs =
        typeof data?.serverTime === 'string' ? new Date(data.serverTime).getTime() : NaN;
      const clientNow = Date.now();
      const serverOffsetMs = Number.isFinite(parsedServerMs) ? parsedServerMs - clientNow : 0;
      setNowMs(clientNow);
      setCronStatus({
        nextRunAt,
        lastRunAt: typeof data?.bsaleSync?.lastRunAt === 'string' ? data.bsaleSync.lastRunAt : null,
        serverOffsetMs,
      });
    } catch {
      setCronStatus(null);
    } finally {
      isFetchingCronRef.current = false;
    }
  }, []);

  useEffect(() => {
    void fetchCronStatus();
    return () => {
      if (cronRetryTimerRef.current !== null) {
        clearTimeout(cronRetryTimerRef.current);
        cronRetryTimerRef.current = null;
      }
    };
  }, [fetchCronStatus]);

  useEffect(() => {
    if (!cronStatus) return;
    const intervalId = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(intervalId);
  }, [cronStatus]);

  const cronCountdown = useMemo(() => {
    if (!cronStatus) return null;
    return formatCronCountdown(cronStatus.nextRunAt, nowMs + cronStatus.serverOffsetMs);
  }, [cronStatus, nowMs]);

  useEffect(() => {
    if (!cronStatus || !cronCountdown?.expired) return;
    if (cronRetryTimerRef.current !== null) return;
    cronRetryTimerRef.current = setTimeout(() => {
      cronRetryTimerRef.current = null;
      void fetchCronStatus();
    }, 1500);
  }, [cronStatus, cronCountdown?.expired, fetchCronStatus]);

  const visibleOrders = useMemo(
    () =>
      filterAndSortSalesOrders(items, {
        selectedOrigins,
        channelFilter,
        phaseFilter,
        showBsaleTienda,
      }),
    [items, selectedOrigins, channelFilter, phaseFilter, showBsaleTienda],
  );

  // T42 — el servidor corta la ventana de página (page/limit): el filtro y
  // el orden de cliente (filterAndSortSalesOrders) siguen aplicándose sobre
  // esa ventana, pero ya no se vuelve a cortar en cliente (con una ventana de
  // pageSize filas, un slice (page-1)*pageSize dejaba la página 2 en vacío).
  // El total de la paginación sale de metrics: exacto para el filtro de
  // estado (totales por estado) y global para «Todas». La API no devuelve el
  // total filtrado por búsqueda/fechas/origen, así que bajo esos filtros el
  // total es el global (tradeoff documentado: el total filtrado lo aporta el
  // cambio agregativo de total en get-orders.query.ts).
  const listTotal = useMemo(() => {
    switch (filterState) {
      case 'RECEIVED':
        return metrics.received;
      case 'COMPLETED':
        return metrics.completed;
      case 'RECONCILING':
        return metrics.reconciling;
      case 'REVIEW_REQUIRED':
        return metrics.reviewReq;
      default:
        return metrics.total;
    }
  }, [filterState, metrics]);

  const fetchOrders = useCallback(async (stateToFetch: SalesListState) => {
    // R2.18 — solo la última solicitud manda: aborta la anterior, toma el
    // control con un id nuevo y descarta cualquier respuesta rezagada para
    // que no pise una lista más nueva ni apague el loading prematuramente.
    ordersAbortRef.current?.abort();
    const controller = new AbortController();
    ordersAbortRef.current = controller;
    const requestId = ++requestSeqRef.current;

    setIsLoading(true);
    setFetchError(null);
    try {
      const params = buildSalesQueryParams(stateToFetch);

      const res = await fetch(`/api/sales/orders?${params.toString()}`, {
        credentials: 'include',
        signal: controller.signal,
      });
      if (!res.ok) {
        let detail = `Error HTTP ${res.status}`;
        try {
          const errBody = await res.json();
          if (errBody?.message) {
            detail = Array.isArray(errBody.message)
              ? errBody.message.join(', ')
              : String(errBody.message);
          }
        } catch {
          // Ignore non-JSON error body
        }
        throw new Error(`No se pudieron cargar las ventas (${detail}).`);
      }

      const data = await res.json();
      if (requestId !== requestSeqRef.current) return; // respuesta obsoleta
      setItems(Array.isArray(data?.items) ? data.items : []);
      if (data?.metrics) setMetrics(data.metrics);
    } catch (err: unknown) {
      if (requestId !== requestSeqRef.current || controller.signal.aborted) return;
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Error de conexión al consultar las órdenes de venta.';
      setFetchError(message);
    } finally {
      if (requestId === requestSeqRef.current && !controller.signal.aborted) {
        setIsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void fetchOrders(listState);
    return () => {
      ordersAbortRef.current?.abort();
      ordersAbortRef.current = null;
    };
  }, [fetchOrders, listState]);

  const updateListState = useCallback(
    (patch: Partial<SalesListState>) => {
      const nextState = { ...listStateRef.current, ...patch };
      listStateRef.current = nextState;
      router.replace(buildSalesListPath(nextState), { scroll: false });
    },
    [router],
  );

  const updateListStateRef = useRef(updateListState);
  useEffect(() => {
    updateListStateRef.current = updateListState;
  }, [updateListState]);

  const searchController = useMemo(
    () =>
      createDebouncedSearchController((committedSearch: string) => {
        if (committedSearch !== listStateRef.current.search) {
          updateListStateRef.current({ search: committedSearch, page: 1 });
        }
      }, SALES_SEARCH_DEBOUNCE_MS),
    [],
  );

  useEffect(() => {
    return () => {
      searchController.cancel();
    };
  }, [searchController]);

  const handleSearchInputChange = (nextValue: string) => {
    setSearchInput(nextValue);
    searchController.schedule(nextValue);
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    searchController.cancel();
    if (searchInput !== listStateRef.current.search) {
      updateListState({ search: searchInput, page: 1 });
    } else {
      void fetchOrders(listStateRef.current);
    }
  };

  const handleClearSearch = () => {
    setSearchInput('');
    searchController.flush('');
  };

  const handleSyncOrders = async () => {
    setIsSyncingOrders(true);
    setNotification(null);
    try {
      const res = await fetch('/api/sales/poll-now', {
        method: 'POST',
        credentials: 'include',
      });
      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try {
          const errBody = await res.json();
          if (errBody?.message) detail = String(errBody.message);
        } catch {
          // Ignore non-JSON error body
        }
        throw new Error(detail);
      }
      const data = await res.json();
      setNotification(
        `Sincronización completada. Nuevos pedidos detectados en Shopify: ${data.newOrdersIngested}`,
      );
      await fetchOrders(listState);
    } catch (err: any) {
      setNotification(`Error al sincronizar: ${err?.message || 'Error inesperado'}`);
    } finally {
      setIsSyncingOrders(false);
    }
  };

  const handleReconcile = async (shopifyOrderId: string) => {
    if (!shopifyOrderId) return;
    setReconcilingId(shopifyOrderId);
    setNotification(null);
    try {
      const res = await fetch(`/api/sales/orders/${shopifyOrderId}/reconcile`, {
        method: 'POST',
        credentials: 'include',
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setNotification(`Resultado de reconciliación: ${data.message || data.outcome}`);
        await fetchOrders(listState);
      } else {
        setNotification(`Error en reconciliación: ${data.message || `HTTP ${res.status}`}`);
      }
    } catch (err: any) {
      setNotification(`Error de red: ${err?.message || 'Error inesperado'}`);
    } finally {
      setReconcilingId(null);
    }
  };

  const handleFilterClick = (st: string) => {
    updateListState({ state: st, page: 1 });
  };

  const handleOriginToggle = (key: OriginFilterKey) => {
    const next = selectedOrigins.includes(key)
      ? selectedOrigins.filter((item) => item !== key)
      : [...selectedOrigins, key];
    updateListState({ selectedOrigins: next, page: 1 });
  };

  const handleChannelChange = (nextChannel: 'ALL' | OrderChannel) => {
    updateListState({ channelFilter: nextChannel, page: 1 });
  };

  const handleModalityChange = (nextModality: ModalityFilter) => {
    updateListState({ modalityFilter: nextModality, page: 1 });
  };

  const handlePhaseChange = (nextPhase: PhaseFilter) => {
    updateListState({ phaseFilter: nextPhase, page: 1 });
  };

  const handleDateFromChange = (nextDateFrom: string) => {
    updateListState({ dateFrom: nextDateFrom, page: 1 });
  };

  const handleDateToChange = (nextDateTo: string) => {
    updateListState({ dateTo: nextDateTo, page: 1 });
  };

  const handleClearDates = () => {
    updateListState({ dateFrom: '', dateTo: '', page: 1 });
  };

  return (
    <>
      <Topbar title="Registro de Ventas" subtitle="Historial Multi-Canal (Shopify + BSale Lima Norte)">
        {cronCountdown && (
          <div
            data-testid="bsale-cron-countdown"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-neutral-100 border border-neutral-200 text-neutral-700 text-[11px] font-medium tabular-nums"
            title={
              cronStatus?.lastRunAt
                ? `Última sync BSale: ${new Date(cronStatus.lastRunAt).toLocaleTimeString('es-PE')}`
                : 'Próxima sincronización automática de BSale'
            }
          >
            <Clock className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">Sync BSale en</span>
            <span className="sm:hidden">BSale</span>
            <span className="font-mono font-bold text-neutral-900">{cronCountdown.label}</span>
          </div>
        )}
        <Button
          variant="sync"
          size="sm"
          onClick={handleSyncOrders}
          isLoading={isSyncingOrders}
          className="min-h-[40px] sm:min-h-0 text-xs px-2.5 sm:px-3.5"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Sincronizar Pedidos Ahora</span>
          <span className="sm:hidden">Sincronizar</span>
        </Button>
        <Link href="/sales/review">
          <Button variant="secondary" size="sm" className="bg-amber-50 border-amber-200 text-amber-900 font-semibold min-h-[40px] sm:min-h-0 text-xs px-2.5 sm:px-3.5">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
            <span className="hidden sm:inline">Bandeja de Validación</span>
            <span className="sm:hidden">Validar</span>
          </Button>
        </Link>
      </Topbar>

      <div
        data-testid="sales-list-state"
        data-page={currentPage}
        data-page-size={pageSize}
        className="flex-1 overflow-y-auto p-3 sm:p-6 space-y-4 sm:space-y-6"
      >
        {fetchError && (
          <div
            role="alert"
            data-testid="sales-fetch-error"
            className="bg-red-50 border border-red-200 text-red-900 rounded-lg p-3.5 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-start sm:items-center gap-2.5">
              <AlertTriangle className="w-4 h-4 text-red-600 flex-shrink-0 mt-0.5 sm:mt-0" />
              <div>
                <span className="font-semibold block">Error al cargar el registro de ventas</span>
                <span className="text-red-700">{fetchError}</span>
              </div>
            </div>
            <div className="flex items-center gap-2 self-end sm:self-auto">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => fetchOrders(listState)}
                isLoading={isLoading}
                className="border-red-300 text-red-900 hover:bg-red-100"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Reintentar
              </Button>
            </div>
          </div>
        )}

        {notification && (
          <div className="bg-blue-50 border border-blue-200 text-blue-900 rounded-lg p-3 text-xs flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-blue-600 flex-shrink-0" />
              <span className="font-medium">{notification}</span>
            </div>
            <button onClick={() => setNotification(null)} className="text-blue-700 font-bold hover:text-blue-900 min-h-[36px] min-w-[36px] flex items-center justify-center">
              ×
            </button>
          </div>
        )}

        {/* KPI Cards Dinámicos */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-4">
          <div className="bg-white border border-neutral-200 rounded-lg p-4 shadow-2xs">
            <div className="text-[11px] font-bold text-neutral-500 uppercase">Total de Ventas</div>
            <div className="text-2xl font-black font-mono text-neutral-900 num-tabular mt-1">{metrics.total}</div>
            <div className="text-[11px] text-neutral-500 mt-0.5">Shopify y BSale registrados</div>
          </div>
          <div className="bg-white border border-neutral-200 rounded-lg p-4 shadow-2xs">
            <div className="text-[11px] font-bold text-neutral-500 uppercase">Por Procesar en Almacén</div>
            <div className="text-2xl font-black font-mono text-blue-700 num-tabular mt-1">{metrics.received}</div>
            <div className="text-[11px] text-neutral-500 mt-0.5">Órdenes recibidas de Shopify</div>
          </div>
          <div className="bg-white border border-neutral-200 rounded-lg p-4 shadow-2xs">
            <div className="text-[11px] font-bold text-neutral-500 uppercase">Emitidas en BSale</div>
            <div className="text-2xl font-black font-mono text-emerald-700 num-tabular mt-1">{metrics.completed}</div>
            <div className="text-[11px] text-neutral-500 mt-0.5">Comprobantes confirmados</div>
          </div>
          <div className="bg-white border border-neutral-200 rounded-lg p-4 shadow-2xs">
            <div className="text-[11px] font-bold text-neutral-500 uppercase">Bandeja de Validación</div>
            <div className="text-2xl font-black font-mono text-amber-600 num-tabular mt-1">{metrics.reviewReq}</div>
            <div className="text-[11px] text-neutral-500 mt-0.5">DNI o nombres por confirmar</div>
          </div>
        </div>

        {/* Barra de Filtros y Búsqueda */}
        <div
          data-testid="sales-filters-bar"
          className="bg-white rounded-lg border border-op-border p-3 sm:p-4 shadow-sm space-y-3"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 items-end">
            <form onSubmit={handleSearchSubmit} className="sm:col-span-2 lg:col-span-4">
              <label
                htmlFor="sales-search-input"
                className="block text-[10px] font-bold text-neutral-500 uppercase tracking-wide mb-1"
              >
                Buscar
              </label>
              <div className="relative">
                <Search
                  className="w-4 h-4 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  id="sales-search-input"
                  data-testid="sales-search-input"
                  type="text"
                  placeholder="Pedido, serie BSale, despacho, DNI, cliente o teléfono..."
                  value={searchInput}
                  onChange={(e) => handleSearchInputChange(e.target.value)}
                  className="w-full h-9 bg-neutral-50 border border-neutral-300 focus:border-black focus:bg-white rounded-lg pl-8 pr-8 text-xs text-neutral-900 outline-none transition"
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={handleClearSearch}
                    aria-label="Limpiar búsqueda"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded text-neutral-400 hover:text-neutral-800 hover:bg-neutral-200/60 transition"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            </form>

            <label className="block lg:col-span-2">
              <span className="block text-[10px] font-bold text-neutral-500 uppercase tracking-wide mb-1">
                Estado
              </span>
              <div className="relative">
                <Select
                  value={filterState}
                  onChange={handleFilterClick}
                  options={[
                    { value: 'ALL', label: `Todas (${metrics.total})` },
                    { value: 'RECEIVED', label: `Por Procesar (${metrics.received})` },
                    { value: 'COMPLETED', label: `Emitidas en BSale (${metrics.completed})` },
                    { value: 'RECONCILING', label: `Reconciliando (${metrics.reconciling})` },
                    { value: 'REVIEW_REQUIRED', label: `Requiere Revisión (${metrics.reviewReq})` },
                  ]}
                  className="h-9 py-1.5 pl-2.5 pr-7 text-xs"
                  testId="state-filter"
                />
                <ChevronDown
                  className="w-3.5 h-3.5 text-neutral-500 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2"
                  aria-hidden="true"
                />
              </div>
            </label>

            <label className="block lg:col-span-2">
              <span className="block text-[10px] font-bold text-neutral-500 uppercase tracking-wide mb-1">
                Canal
              </span>
              <div className="relative">
                <Select
                  value={channelFilter}
                  onChange={(value) => handleChannelChange(value as 'ALL' | OrderChannel)}
                  options={CHANNEL_FILTER_OPTIONS.map((ch) => ({ value: ch.value, label: ch.label }))}
                  className="h-9 py-1.5 pl-2.5 pr-7 text-xs"
                  testId="channel-filter"
                />
                <ChevronDown
                  className="w-3.5 h-3.5 text-neutral-500 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2"
                  aria-hidden="true"
                />
              </div>
            </label>

            <label className="block lg:col-span-2">
              <span className="block text-[10px] font-bold text-neutral-500 uppercase tracking-wide mb-1">
                Modalidad
              </span>
              <div className="relative">
                <Select
                  value={modalityFilter}
                  onChange={(value) => handleModalityChange(value as ModalityFilter)}
                  options={MODALITY_FILTER_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
                  className="h-9 py-1.5 pl-2.5 pr-7 text-xs"
                  testId="modality-filter"
                />
                <ChevronDown
                  className="w-3.5 h-3.5 text-neutral-500 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2"
                  aria-hidden="true"
                />
              </div>
            </label>

            <label className="block lg:col-span-2">
              <span className="block text-[10px] font-bold text-neutral-500 uppercase tracking-wide mb-1">
                Fase operativa
              </span>
              <div className="relative">
                <Select
                  value={phaseFilter}
                  onChange={(value) => handlePhaseChange(value as PhaseFilter)}
                  options={PHASE_FILTER_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
                  className="h-9 py-1.5 pl-2.5 pr-7 text-xs"
                  testId="phase-filter"
                />
                <ChevronDown
                  className="w-3.5 h-3.5 text-neutral-500 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2"
                  aria-hidden="true"
                />
              </div>
            </label>
          </div>

          {/* Origen (multi-select checkboxes) y Fecha de compra en una sola fila horizontal */}
          <div className="pt-2.5 border-t border-neutral-100 flex flex-col xl:flex-row items-start xl:items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filtrar por Origen">
              <span className="text-[11px] font-bold text-neutral-500 uppercase mr-0.5">Origen:</span>
              {ORIGIN_FILTER_OPTIONS.map((option) => {
                const checked = selectedOrigins.includes(option.key);
                return (
                  <div
                    key={option.key}
                    data-testid={`origin-filter-${option.key}`}
                    className={`inline-flex items-center px-2.5 py-1 rounded-md border transition ${
                      checked
                        ? 'bg-[#072C2C]/10 border-[#072C2C] text-[#072C2C]'
                        : 'bg-neutral-50 border-neutral-200 text-neutral-700 hover:border-neutral-400'
                    }`}
                  >
                    <Checkbox
                      id={`origin-checkbox-${option.key}`}
                      checked={checked}
                      onChange={() => handleOriginToggle(option.key)}
                      label={option.label}
                    />
                  </div>
                );
              })}
              {selectedOrigins.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => updateListState({ selectedOrigins: [], page: 1 })}
                  className="text-[11px] text-neutral-500 hover:text-black px-2"
                >
                  Limpiar origen
                </Button>
              )}
              <div
                data-testid="toggle-show-bsale-tienda"
                className={`inline-flex items-center px-2.5 py-1 rounded-md border transition ${
                  showBsaleTienda
                    ? 'bg-amber-50 border-amber-400 text-amber-900'
                    : 'bg-neutral-50 border-neutral-200 text-neutral-700 hover:border-neutral-400'
                }`}
              >
                <Checkbox
                  id="show-bsale-tienda-checkbox"
                  checked={showBsaleTienda}
                  onChange={(e) => {
                    setShowBsaleTienda(e.target.checked);
                    if (currentPage !== 1) {
                      updateListState({ page: 1 });
                    }
                  }}
                  label="Mostrar BSale Tienda"
                />
              </div>
            </div>

            <div
              className="flex flex-wrap items-center gap-2"
              role="group"
              aria-label="Filtrar por fecha de compra"
            >
              <span className="text-[11px] font-bold text-neutral-500 uppercase mr-0.5">
                Fecha:
              </span>
              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-700">
                <span>Desde</span>
                <input
                  type="date"
                  data-testid="sales-date-from"
                  value={dateFrom}
                  max={dateTo || undefined}
                  onChange={(e) => handleDateFromChange(e.target.value)}
                  className="bg-neutral-50 border border-neutral-300 focus:border-black focus:bg-white rounded-md px-2 py-1 text-xs text-neutral-900 outline-none transition h-8"
                />
              </label>
              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-700">
                <span>Hasta</span>
                <input
                  type="date"
                  data-testid="sales-date-to"
                  value={dateTo}
                  min={dateFrom || undefined}
                  onChange={(e) => handleDateToChange(e.target.value)}
                  className="bg-neutral-50 border border-neutral-300 focus:border-black focus:bg-white rounded-md px-2 py-1 text-xs text-neutral-900 outline-none transition h-8"
                />
              </label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="sales-date-clear"
                onClick={handleClearDates}
                disabled={!dateFrom && !dateTo}
                className="text-[11px] text-neutral-500 hover:text-black px-2"
              >
                Limpiar fechas
              </Button>
            </div>
          </div>
        </div>

        {/* Tabla / Tarjetas de Ventas */}
        <SalesOrdersTableCard
          items={visibleOrders}
          paginatedOrders={visibleOrders}
          totalItems={listTotal}
          isLoading={isLoading}
          reconcilingId={reconcilingId}
          currentPage={currentPage}
          pageSize={pageSize}
          onPageChange={(page) => updateListState({ page })}
          onPageSizeChange={(size) => updateListState({ pageSize: size, page: 1 })}
          onViewOrder={(orderId) =>
            navigateToSalesOrderDetail(orderId, listStateRef.current, {
              openNewTab: (path) => {
                window.open(path, '_blank', 'noopener,noreferrer');
              },
              push: (path) => router.push(path),
            })
          }
          onReconcile={handleReconcile}
        />
      </div>
    </>
  );
}

export default function SalesPage() {
  return (
    <React.Suspense
      fallback={
        <div className="flex-1 p-6 text-xs text-neutral-500">Cargando registro de ventas...</div>
      }
    >
      <SalesPageContent />
    </React.Suspense>
  );
}
