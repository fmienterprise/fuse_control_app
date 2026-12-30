'use client';

import React, { useEffect, useState } from 'react';
import { Topbar } from '@/components/layout/topbar';
import { Button } from '@/components/ui/button';
import Link from 'next/link';
import {
  isBsaleVoidedOrder,
  isDirectStoreSale,
  isOperationalPickup,
  isOperationalShipping,
} from '@/lib/shipping/sales-operational-status';

interface OrderItem {
  id: string;
  orderNumber: string;
  salesId: string;
  customerName: string;
  customerDniRuc: string;
  grossTotalPen: string;
  documentTypeId: number;
  shippingServiceVariantId: number | null;
  source?: string | null;
  channel?: string | null;
  deliveryMode?: string | null;
  state: string;
  errorCode?: string | null;
  paidAt: string;
  shopifyCreatedAt?: string | null;
  createdAt: string;
  shippingFlowState?: string | null;
  shippingGuideNumber?: string | null;
}

function orderStateMeta(state: string, errorCode?: string | null): { label: string; cls: string } {
  if (isBsaleVoidedOrder({ state, errorCode })) {
    return { label: 'Anulada', cls: 'bg-neutral-100 text-neutral-500 border border-neutral-200' };
  }
  switch (state) {
    case 'COMPLETED':
      return { label: 'Emitida en BSale', cls: 'bg-emerald-100 text-emerald-800 border border-emerald-200' };
    case 'RECONCILING':
      return { label: 'Reconciliando', cls: 'bg-purple-100 text-purple-800 border border-purple-200 animate-pulse' };
    case 'REVIEW_REQUIRED':
      return { label: 'Requiere Revisión', cls: 'bg-amber-100 text-amber-800 border border-amber-200' };
    case 'VALIDATED':
      return { label: 'Validada', cls: 'bg-sky-100 text-sky-800 border border-sky-200' };
    case 'RECEIVED':
      return { label: 'Recibida', cls: 'bg-blue-50 text-blue-800 border border-blue-200' };
    case 'CANCELLED_NO_STOCK':
    case 'CANCELED':
    case 'CANCELLED':
      return { label: 'Cancelada', cls: 'bg-neutral-100 text-neutral-600 border border-neutral-200' };
    case 'FAILED':
      return { label: 'Con error', cls: 'bg-red-100 text-red-800 border border-red-200' };
    default:
      return { label: 'En proceso', cls: 'bg-neutral-100 text-neutral-700 border border-neutral-200' };
  }
}

function shippingBadgeMeta(order: OrderItem): { label: string; cls: string } {
  switch (order.shippingFlowState) {
    case 'DISPATCHED':
      return { label: 'Despachado', cls: 'bg-emerald-100 text-emerald-800 border border-emerald-200' };
    case 'DELIVERED_STORE':
      return { label: 'Entregado', cls: 'bg-emerald-100 text-emerald-800 border border-emerald-200' };
    case 'PREPARED':
      return { label: 'Alistado', cls: 'bg-sky-100 text-sky-800 border border-sky-200' };
    case 'QUOTE_CONFIRMED':
      return {
        label: order.shippingGuideNumber ? 'Con guía' : 'Cotizado',
        cls: 'bg-blue-100 text-blue-800 border border-blue-200',
      };
    default:
      if (order.state === 'REVIEW_REQUIRED') {
        return { label: 'En revisión', cls: 'bg-red-50 text-red-700 border border-red-200' };
      }
      if (
        order.state === 'CANCELLED_NO_STOCK' ||
        order.state === 'CANCELED' ||
        order.state === 'CANCELLED'
      ) {
        return { label: 'Cancelado', cls: 'bg-neutral-100 text-neutral-500 border border-neutral-200' };
      }
      return { label: 'Por procesar', cls: 'bg-neutral-100 text-neutral-700 border border-neutral-200' };
  }
}

export default function OverviewPage() {
  const [orders, setOrders] = useState<OrderItem[]>([]);
  const [metrics, setMetrics] = useState<{
    total: number;
    shippingCount: number;
    pickupCount: number;
    totalCatalog: number | null;
  }>({
    total: 0,
    shippingCount: 0,
    pickupCount: 0,
    totalCatalog: null,
  });
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    // T42 — página acotada: el backend soporta `limit`, así que overview pide
    // solo los 8 pedidos más recientes en lugar de la colección completa.
    // Los conteos salen de `metrics` del propio endpoint: `total` (global) y
    // los KPIs de modalidad `shippingCount`/`pickupCount` (campos agregativos
    // server-side — con la ventana acotada ya no podían derivarse de las 8
    // filas sin mostrar números equivocados). totalCatalog conserva su fetch
    // dedicada de /api/catalog-mappings (no acepta limit, solo status/search).
    Promise.all([
      fetch('/api/sales/orders?limit=8', { credentials: 'include' }).then((r) => (r.ok ? r.json() : null)),
      fetch('/api/catalog-mappings', { credentials: 'include' }).then((r) => (r.ok ? r.json() : null)),
    ])
      .then(([salesData, catalogData]) => {
        if (cancelled) return;
        const orderItems: OrderItem[] = salesData?.items || [];
        setOrders(orderItems);

        const rawCatalogTotal = catalogData?.metrics?.total;
        const rawTotal = salesData?.metrics?.total;
        const rawShipping = salesData?.metrics?.shippingCount;
        const rawPickup = salesData?.metrics?.pickupCount;

        setMetrics({
          total: typeof rawTotal === 'number' ? rawTotal : orderItems.length,
          shippingCount: typeof rawShipping === 'number' ? rawShipping : 0,
          pickupCount: typeof rawPickup === 'number' ? rawPickup : 0,
          totalCatalog: typeof rawCatalogTotal === 'number' ? rawCatalogTotal : null,
        });
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      <Topbar title="Panel General" subtitle="Operaciones FUSE Apparel">
        <Link href="/sales">
          <Button variant="secondary" size="sm" className="min-h-[40px] sm:min-h-0 text-xs px-2.5 sm:px-3.5">
            <span className="hidden sm:inline">Ver Registro de Ventas</span>
            <span className="sm:hidden">Ventas</span>
          </Button>
        </Link>
        <Link href="/inventory">
          <Button variant="primary" size="sm" className="min-h-[40px] sm:min-h-0 text-xs px-2.5 sm:px-3.5">
            <span className="hidden sm:inline">Stock y Existencias</span>
            <span className="sm:hidden">Stock</span>
          </Button>
        </Link>
      </Topbar>

      <div className="flex-1 overflow-y-auto p-3 sm:p-6 space-y-4 sm:space-y-6">
        {/* KPI Cards Reales */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-4">
          <div className="bg-white border border-neutral-200 rounded-lg p-3 sm:p-4 shadow-2xs">
            <div className="text-[10px] sm:text-[11px] font-bold text-neutral-500 uppercase truncate">Ventas Shopify</div>
            <div className="text-xl sm:text-2xl font-black font-mono text-neutral-900 num-tabular mt-1">
              {isLoading ? '...' : `${metrics.total} Pedidos`}
            </div>
            <div className="text-[10px] sm:text-[11px] text-neutral-500 mt-1 truncate">
              <span className="text-emerald-700 font-semibold">{metrics.shippingCount} Env</span> · {metrics.pickupCount} Rec
            </div>
          </div>

          <div className="bg-white border border-neutral-200 rounded-lg p-3 sm:p-4 shadow-2xs">
            <div className="text-[10px] sm:text-[11px] font-bold text-neutral-500 uppercase truncate">A Domicilio</div>
            <div className="text-xl sm:text-2xl font-black font-mono text-purple-700 num-tabular mt-1">
              {isLoading ? '...' : metrics.shippingCount}
            </div>
            <div className="text-[10px] sm:text-[11px] text-neutral-500 mt-1 truncate">Con flete asignado</div>
          </div>

          <div className="bg-white border border-neutral-200 rounded-lg p-3 sm:p-4 shadow-2xs">
            <div className="text-[10px] sm:text-[11px] font-bold text-neutral-500 uppercase truncate">Recojos Tienda</div>
            <div className="text-xl sm:text-2xl font-black font-mono text-blue-700 num-tabular mt-1">
              {isLoading ? '...' : metrics.pickupCount}
            </div>
            <div className="text-[10px] sm:text-[11px] text-neutral-500 mt-1 truncate">Flete S/ 0 en tienda</div>
          </div>

          <div className="bg-white border border-neutral-200 rounded-lg p-3 sm:p-4 shadow-2xs">
            <div className="text-[10px] sm:text-[11px] font-bold text-neutral-500 uppercase truncate">Catálogo Homologado</div>
            <div className="text-xl sm:text-2xl font-black font-mono text-neutral-900 num-tabular mt-1">
              {isLoading ? '...' : metrics.totalCatalog !== null ? `${metrics.totalCatalog} Prendas` : '—'}
            </div>
            <div className="text-[10px] sm:text-[11px] text-neutral-500 mt-1 truncate">Base con BSale</div>
          </div>
        </div>

        {/* Tabla de Actividad Real */}
        <div className="bg-white rounded-lg border border-op-border p-3 sm:p-6 shadow-sm">
          <div className="flex items-center justify-between mb-4 pb-2 border-b border-op-border">
            <div>
              <h2 className="text-sm font-bold text-op-text uppercase tracking-wider flex items-center gap-2">
                <span>Últimos Pedidos</span>
                <span className="bg-emerald-100 text-emerald-800 text-[10px] font-mono font-bold px-1.5 py-0.5 rounded">
                  EN VIVO
                </span>
              </h2>
              <p className="text-xs text-op-muted">
                Listado en vivo de los pedidos pagados más recientes extraídos de Shopify.
              </p>
            </div>
            <Link href="/sales" className="text-xs text-neutral-600 hover:text-black font-semibold underline whitespace-nowrap ml-2">
              Ver todas ({metrics.total}) →
            </Link>
          </div>

          {/* Versión Mobile: Tarjetas apiladas (< 768px) */}
          <div className="md:hidden space-y-3">
            {isLoading ? (
              <div className="py-8 text-center text-xs text-neutral-500 bg-neutral-50 rounded-lg">
                Cargando pedidos en vivo desde la base de datos...
              </div>
            ) : orders.length === 0 ? (
              <div className="py-8 text-center text-xs text-neutral-500 bg-neutral-50 rounded-lg">
                No hay pedidos registrados aún.
              </div>
            ) : (
              orders.slice(0, 8).map((o) => {
                const bsaleMeta = orderStateMeta(o.state, o.errorCode);
                const shipMeta = shippingBadgeMeta(o);
                return (
                <div key={o.id} className="bg-white rounded-xl border border-neutral-200 p-3.5 shadow-2xs space-y-2.5">
                  <div className="flex items-start justify-between gap-2 border-b border-neutral-100 pb-2">
                    <div>
                      <span className="font-bold font-mono text-sm text-neutral-900 block truncate">
                        {o.orderNumber}
                      </span>
                      <span className="text-[11px] text-neutral-500 font-mono">
                        {o.salesId || 'Sin código'}
                      </span>
                    </div>
                    <div className="text-right flex-shrink-0">
                      <span className="font-bold font-mono text-sm text-neutral-900 block num-tabular">
                        S/ {Number(o.grossTotalPen).toFixed(2)}
                      </span>
                      <div className="flex flex-wrap justify-end gap-1 mt-0.5">
                        <span
                          className={`inline-flex items-center whitespace-nowrap px-2 py-0.5 rounded-full text-[10px] font-bold ${bsaleMeta.cls}`}
                        >
                          {bsaleMeta.label}
                        </span>
                        <span
                          className={`inline-flex items-center whitespace-nowrap px-2 py-0.5 rounded-full text-[10px] font-bold ${shipMeta.cls}`}
                        >
                          {shipMeta.label}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <span className="text-[10px] uppercase font-bold text-neutral-400 block">Cliente</span>
                      <span className="font-semibold text-neutral-800 truncate block">{o.customerName}</span>
                      <span className="text-[11px] text-neutral-500 font-mono">{o.customerDniRuc || '—'}</span>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase font-bold text-neutral-400 block">Modalidad</span>
                      {isOperationalShipping(o.documentTypeId, o.deliveryMode) ? (
                        <span className="inline-block bg-purple-100 text-purple-800 px-1.5 py-0.5 rounded text-[10px] font-bold mt-0.5">
                          Envío
                        </span>
                      ) : isDirectStoreSale(o) ? (
                        <span className="inline-block bg-amber-100 text-amber-900 px-1.5 py-0.5 rounded text-[10px] font-bold mt-0.5">
                          Venta en Tienda
                        </span>
                      ) : (
                        <span className="inline-block bg-blue-100 text-blue-800 px-1.5 py-0.5 rounded text-[10px] font-bold mt-0.5">
                          Recojo en Tienda
                        </span>
                      )}
                      <span className="text-[10px] text-neutral-400 block mt-0.5 font-mono">
                        {(o.shopifyCreatedAt || o.paidAt || o.createdAt)
                          ? new Date(o.shopifyCreatedAt || o.paidAt || o.createdAt).toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit' })
                          : '—'}
                      </span>
                    </div>
                  </div>

                  <Link href={`/sales/view?uuid=${o.id}`} className="block pt-1 border-t border-neutral-100">
                    <button className="w-full min-h-[44px] rounded-lg bg-[#072C2C] hover:bg-[#0a3a3a] text-white text-xs font-bold transition flex items-center justify-center gap-1.5 shadow-2xs cursor-pointer">
                      Ver Pedido
                    </button>
                  </Link>
                </div>
                );
              })
            )}
          </div>

          {/* Versión Desktop: Tabla (>= 768px) */}
          <div className="hidden md:block overflow-x-auto border border-neutral-200 rounded-lg">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-[#072C2C] text-white font-semibold uppercase tracking-wider text-[11px]">
                <tr>
                  <th className="py-2.5 px-3">Pedido Web</th>
                  <th className="py-2.5 px-3">Cliente</th>
                  <th className="py-2.5 px-3">DNI / RUC</th>
                  <th className="py-2.5 px-3">Modalidad</th>
                  <th className="py-2.5 px-3 text-right">Total (S/)</th>
                  <th className="py-2.5 px-3 text-center">Estado BSale</th>
                  <th className="py-2.5 px-3 text-center">Envío</th>
                  <th className="py-2.5 px-3 text-center">Fecha</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200 bg-white">
                {isLoading ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-neutral-500">
                      Cargando pedidos en vivo...
                    </td>
                  </tr>
                ) : orders.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-neutral-500">
                      No hay pedidos registrados aún.
                    </td>
                  </tr>
                ) : (
                  orders.slice(0, 8).map((o) => {
                    const bsaleMeta = orderStateMeta(o.state, o.errorCode);
                    const shipMeta = shippingBadgeMeta(o);
                    return (
                    <tr key={o.id} className="hover:bg-[#EDEADE]/40 transition h-[40px]">
                      <td className="py-2 px-3 font-mono font-bold text-neutral-900">
                        <Link href={`/sales/view?uuid=${o.id}`} className="hover:underline">
                          {o.orderNumber}
                        </Link>
                      </td>
                      <td className="py-2 px-3 font-semibold text-neutral-900">
                        {o.customerName}
                      </td>
                      <td className="py-2 px-3 font-mono text-neutral-700">
                        {o.customerDniRuc || '—'}
                      </td>
                      <td className="py-2 px-3">
                        {isOperationalShipping(o.documentTypeId, o.deliveryMode) ? (
                          <span className="inline-flex whitespace-nowrap bg-purple-100 text-purple-800 px-2 py-0.5 rounded text-[10px] font-bold">
                            Envío
                          </span>
                        ) : isDirectStoreSale(o) ? (
                          <span className="inline-flex whitespace-nowrap bg-amber-100 text-amber-900 px-2 py-0.5 rounded text-[10px] font-bold">
                            Venta en Tienda
                          </span>
                        ) : (
                          <span className="inline-flex whitespace-nowrap bg-blue-100 text-blue-800 px-2 py-0.5 rounded text-[10px] font-bold">
                            Recojo en Tienda
                          </span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right font-mono font-bold text-neutral-900 num-tabular whitespace-nowrap">
                        S/ {Number(o.grossTotalPen).toFixed(2)}
                      </td>
                      <td className="py-2 px-3 text-center">
                        <span className={`inline-flex items-center whitespace-nowrap font-bold px-2 py-0.5 rounded text-[10px] ${bsaleMeta.cls}`}>
                          {bsaleMeta.label}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-center">
                        <span className={`inline-flex items-center whitespace-nowrap font-bold px-2 py-0.5 rounded text-[10px] ${shipMeta.cls}`}>
                          {shipMeta.label}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-center font-mono text-neutral-500 text-[11px] whitespace-nowrap">
                        {new Date(o.shopifyCreatedAt || o.paidAt || o.createdAt).toLocaleDateString('es-PE')}
                      </td>
                    </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </>
  );
}
