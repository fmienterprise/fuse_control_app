'use client';

import React, { useEffect, useState } from 'react';
import { Topbar } from '@/components/layout/topbar';
import { Button } from '@/components/ui/button';
import {
  BarChart3,
  TrendingUp,
  AlertTriangle,
  Package,
  MapPin,
  Download,
  Calendar,
  Layers,
  ArrowUpRight,
  Info,
  RefreshCw,
} from 'lucide-react';

export default function AnalyticsPage() {
  const [data, setData] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(true);

  const fetchAnalytics = () => {
    setIsLoading(true);
    fetch('/api/analytics/summary', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((resData) => {
        if (resData) setData(resData);
      })
      .catch((err) => console.error(err))
      .finally(() => setIsLoading(false));
  };

  useEffect(() => {
    fetchAnalytics();
  }, []);

  const kpis = data?.kpis || {
    totalGrossRevenuePen: 0,
    netRevenuePen: 0,
    totalOrders: 0,
    totalUnitsSold: 0,
    aovPen: 0,
    upt: 0,
    deadStockModelsCount: 0,
    deadStockUnits: 0,
  };

  const sizes = data?.sizeDistribution || {
    S: { count: 0, percentage: 0, status: 'NORMAL', daysOfInventory: 0 },
    M: { count: 0, percentage: 0, status: 'NORMAL', daysOfInventory: 0 },
    L: { count: 0, percentage: 0, status: 'NORMAL', daysOfInventory: 0 },
  };
  const rankedSizes = (['S', 'M', 'L'] as const)
    .map((key) => ({
      key,
      count: Number(sizes[key]?.count || 0),
      percentage: Number(sizes[key]?.percentage || 0),
    }))
    .sort((a, b) => b.count - a.count || b.percentage - a.percentage);
  const leadSize = rankedSizes[0];
  const secondSize = rankedSizes[1];
  const thirdSize = rankedSizes[2];

  const categories = data?.categories || [];
  const deliveryModes = data?.deliveryModes || [];
  const topModels = data?.topModels || [];

  return (
    <>
      <Topbar
        title="Inteligencia de Negocio & Curvas"
        subtitle="Analítica Retail Real · Datos Vivos de Shopify y Almacén Lima Norte"
      >
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={fetchAnalytics} isLoading={isLoading}>
            <RefreshCw className="w-3.5 h-3.5 mr-1" />
            <span>Actualizar Métricas</span>
          </Button>

          <Button variant="primary" size="sm" onClick={() => window.print()}>
            <Download className="w-3.5 h-3.5" />
            <span>Exportar Informe</span>
          </Button>
        </div>
      </Topbar>

      <div className="flex-1 overflow-y-auto p-6 space-y-6">

        {/* ================= 1. BANCA EJECUTIVA DE 10 SEGUNDOS ================= */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-neutral-200 rounded-xl p-4 shadow-2xs">
            <div className="flex items-center justify-between text-neutral-500 text-[11px] font-bold uppercase tracking-wider">
              <span>Facturación Total Web</span>
              <span className="text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded font-mono font-bold">100% Real</span>
            </div>
            <div className="text-2xl font-black font-mono text-neutral-900 num-tabular mt-2">
              S/ {Number(kpis.totalGrossRevenuePen || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
            <div className="text-[11px] text-neutral-500 mt-1 flex items-center justify-between">
              <span>Neta IGV: S/ {Number(kpis.netRevenuePen || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
              <span className="font-bold text-neutral-700 font-mono">{kpis.totalOrders} pedidos</span>
            </div>
          </div>

          <div className="bg-white border border-neutral-200 rounded-xl p-4 shadow-2xs">
            <div className="flex items-center justify-between text-neutral-500 text-[11px] font-bold uppercase tracking-wider">
              <span>Ticket Promedio (AOV)</span>
              <span className="text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded font-mono font-bold">Por Pedido</span>
            </div>
            <div className="text-2xl font-black font-mono text-neutral-900 num-tabular mt-2">
              S/ {Number(kpis.aovPen || 0).toFixed(2)}
            </div>
            <div className="text-[11px] text-neutral-500 mt-1">
              Prendas por orden: <strong>{Number(kpis.upt || 0).toFixed(2)} uds</strong> ({kpis.totalUnitsSold} total)
            </div>
          </div>

          <div className="bg-white border border-neutral-200 rounded-xl p-4 shadow-2xs">
            <div className="flex items-center justify-between text-neutral-500 text-[11px] font-bold uppercase tracking-wider">
              <span>Inventario Estancado</span>
              <span className="text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded font-mono font-bold">Stock Frío</span>
            </div>
            <div className="text-2xl font-black font-mono text-amber-700 num-tabular mt-2">
              {kpis.deadStockModelsCount} Modelos
            </div>
            <div className="text-[11px] text-neutral-500 mt-1">
              <strong>{kpis.deadStockUnits} unidades</strong> con stock en Lima Norte y 0 ventas
            </div>
          </div>

          <div className="bg-white border border-neutral-200 rounded-xl p-4 shadow-2xs border-l-4 border-l-blue-600">
            <div className="flex items-center justify-between text-neutral-500 text-[11px] font-bold uppercase tracking-wider">
              <span>Talla Mayoritaria</span>
              <span className="text-blue-800 bg-blue-50 px-1.5 py-0.5 rounded font-bold text-[10px]">LÍDER</span>
            </div>
            <div className="text-2xl font-black font-mono text-blue-700 num-tabular mt-2">
              Talla {leadSize.key} ({leadSize.percentage}%)
            </div>
            <div className="text-[11px] text-neutral-500 font-medium mt-1 truncate">
              {leadSize.count} prendas vendidas en talla {leadSize.key}
            </div>
          </div>
        </div>

        {/* ================= 2. CURVA DE TALLAS REAL + FAMILIAS REALES ================= */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">

          {/* CURVA DE TALLAS REAL */}
          <div className="lg:col-span-7 bg-white rounded-xl border border-op-border p-6 shadow-sm space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-op-border">
              <div>
                <h3 className="text-sm font-bold text-neutral-900 uppercase tracking-wider flex items-center gap-2">
                  <span>Curva de Tallas Real (S / M / L)</span>
                </h3>
                <p className="text-xs text-neutral-500 mt-0.5">
                  Proporción exacta calculada sobre las {kpis.totalUnitsSold} prendas vendidas en la tienda online.
                </p>
              </div>
              <span className="bg-neutral-100 text-neutral-800 text-[11px] font-mono font-bold px-2 py-0.5 rounded">
                {kpis.totalUnitsSold} prendas
              </span>
            </div>

            <div className="space-y-4">
              <div>
                <div className="flex justify-between text-xs font-semibold mb-1">
                  <span className="flex items-center gap-1.5">
                    <span className="w-3 h-3 rounded-full bg-teal-600"></span>
                    Talla M (Mayor Demanda)
                  </span>
                  <span className="font-mono font-bold">
                    {sizes.M?.percentage}% de las compras · <strong>{sizes.M?.count} uds</strong>
                  </span>
                </div>
                <div className="w-full bg-neutral-100 rounded-full h-3 overflow-hidden flex">
                  <div className="bg-teal-600 h-full rounded-full" style={{ width: `${sizes.M?.percentage}%` }}></div>
                </div>
              </div>

              <div>
                <div className="flex justify-between text-xs font-semibold mb-1">
                  <span className="flex items-center gap-1.5">
                    <span className="w-3 h-3 rounded-full bg-blue-600"></span>
                    Talla S (Demanda Media)
                  </span>
                  <span className="font-mono font-bold">
                    {sizes.S?.percentage}% de las compras · <strong>{sizes.S?.count} uds</strong>
                  </span>
                </div>
                <div className="w-full bg-neutral-100 rounded-full h-3 overflow-hidden flex">
                  <div className="bg-blue-600 h-full rounded-full" style={{ width: `${sizes.S?.percentage}%` }}></div>
                </div>
              </div>

              <div>
                <div className="flex justify-between text-xs font-semibold mb-1">
                  <span className="flex items-center gap-1.5">
                    <span className="w-3 h-3 rounded-full bg-neutral-400"></span>
                    Talla L (Demanda Menor)
                  </span>
                  <span className="font-mono font-bold">
                    {sizes.L?.percentage}% de las compras · <strong>{sizes.L?.count} uds</strong>
                  </span>
                </div>
                <div className="w-full bg-neutral-100 rounded-full h-3 overflow-hidden flex">
                  <div className="bg-neutral-400 h-full rounded-full" style={{ width: `${sizes.L?.percentage}%` }}></div>
                </div>
              </div>
            </div>

            <div className="bg-neutral-50 border border-neutral-200 rounded-lg p-3 text-xs text-neutral-800 flex items-start gap-3">
              <Info className="w-5 h-5 text-blue-600 flex-shrink-0 mt-0.5" />
              <div>
                <strong className="font-bold block">Hallazgo sobre el Historial Real de FUSE:</strong>
                <p className="mt-0.5 text-neutral-600 leading-relaxed">
                  La talla <strong>{leadSize.key}</strong> concentra el <strong>{leadSize.percentage}%</strong> de las compras registradas, seguida por la talla <strong>{secondSize.key}</strong> ({secondSize.percentage}%). La talla {thirdSize.key} representa el {thirdSize.percentage}%.
                </p>
              </div>
            </div>
          </div>

          {/* FAMILIAS DE PRENDA REALES */}
          <div className="lg:col-span-5 bg-white rounded-xl border border-op-border p-6 shadow-sm space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-op-border">
              <div>
                <h3 className="text-sm font-bold text-neutral-900 uppercase tracking-wider flex items-center gap-2">
                  <span>Familias de Prenda Reales</span>
                </h3>
                <p className="text-xs text-neutral-500 mt-0.5">Qué categorías generan más ingresos en la tienda.</p>
              </div>
              <span className="text-xs font-mono font-bold text-neutral-700">{categories.length} Familias</span>
            </div>

            <div className="space-y-3 text-xs">
              {categories.map((c: any, idx: number) => {
                const colors = ['bg-black', 'bg-blue-600', 'bg-teal-600', 'bg-amber-600', 'bg-purple-600'];
                const color = colors[idx % colors.length];

                return (
                  <div key={c.name} className="p-2.5 rounded-lg bg-neutral-50 border border-neutral-200">
                    <div className="flex justify-between items-center mb-1">
                      <div className="flex items-center gap-2 font-bold text-neutral-900">
                        <span className={`w-3 h-3 rounded-full ${color}`}></span>
                        <span>{c.name}</span>
                      </div>
                      <span className="font-mono font-bold text-neutral-900">
                        {c.share}% (S/ {Number(c.revenue).toFixed(2)})
                      </span>
                    </div>
                    <div className="w-full bg-neutral-200 rounded-full h-2 overflow-hidden">
                      <div className={`${color} h-2 rounded-full`} style={{ width: `${c.share}%` }}></div>
                    </div>
                    <div className="flex justify-between text-[10px] text-neutral-500 mt-1 font-mono">
                      <span>{c.qty} prendas vendidas</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* ================= 3. TOP MODELOS REALES + MODALIDADES REALES ================= */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">

          {/* TOP MODELOS REALES */}
          <div className="lg:col-span-7 bg-white rounded-xl border border-op-border p-6 shadow-sm space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-op-border">
              <div>
                <h3 className="text-sm font-bold text-neutral-900 uppercase tracking-wider flex items-center gap-2">
                  <span>Prendas Más Vendidas (Top Histórico Real)</span>
                </h3>
                <p className="text-xs text-neutral-500 mt-0.5">Modelos con mayor volumen de unidades vendidas.</p>
              </div>
              <span className="bg-[#072C2C] text-[#00D4AA] text-[10px] font-bold px-2 py-0.5 rounded font-mono">
                RANKING REAL
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead className="text-[10px] uppercase font-bold text-neutral-500 border-b border-neutral-200">
                  <tr>
                    <th className="py-2 px-3">Prenda / Foto</th>
                    <th className="py-2 px-3 text-right">Venta Total</th>
                    <th className="py-2 px-3 text-right">Facturación</th>
                    <th className="py-2 px-3 text-right">Físico Lima N.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200">
                  {topModels.map((tm: any, idx: number) => (
                    <tr key={tm.name} className="hover:bg-neutral-50">
                      <td className="py-2.5 px-3 flex items-center gap-3">
                        <div className="w-10 h-10 rounded-lg overflow-hidden bg-neutral-100 border border-neutral-200 flex-shrink-0 flex items-center justify-center">
                          {tm.imageUrl ? (
                            <img src={tm.imageUrl} alt={tm.name} className="w-full h-full object-cover" />
                          ) : (
                            <Package className="w-5 h-5 text-neutral-400" />
                          )}
                        </div>
                        <div>
                          <strong className="text-neutral-900 block font-semibold">{tm.name}</strong>
                          <span className="text-[10px] text-neutral-500 font-mono">SKU: {tm.bsaleSku}</span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-neutral-900">
                        {tm.qtySold} uds
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-emerald-700 font-semibold">
                        S/ {Number(tm.revenue).toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-neutral-700">
                        {tm.stockBsale} uds
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* MODALIDADES DE ENTREGA REALES */}
          <div className="lg:col-span-5 bg-white rounded-xl border border-op-border p-6 shadow-sm space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-op-border">
              <div>
                <h3 className="text-sm font-bold text-neutral-900 uppercase tracking-wider flex items-center gap-2">
                  <span>Modalidad de Entrega de Pedidos</span>
                </h3>
                <p className="text-xs text-neutral-500 mt-0.5">Cómo deciden recibir sus compras los clientes de FUSE.</p>
              </div>
              <span className="text-xs font-mono font-bold text-neutral-700">{kpis.totalOrders} Pedidos</span>
            </div>

            <div className="space-y-3 text-xs">
              {deliveryModes.map((dm: any) => (
                <div key={dm.name} className="p-3 rounded-lg bg-neutral-50 border border-neutral-200">
                  <div className="flex items-center justify-between font-bold text-neutral-900 mb-1">
                    <span>{dm.name}</span>
                    <span className="font-mono">{dm.share}%</span>
                  </div>
                  <div className="w-full bg-neutral-200 rounded-full h-2 overflow-hidden mb-1">
                    <div
                      className={`h-2 rounded-full ${
                        dm.name.includes('Recojo')
                          ? 'bg-[#072C2C]'
                          : dm.name.includes('Lima')
                          ? 'bg-blue-600'
                          : 'bg-purple-600'
                      }`}
                      style={{ width: `${dm.share}%` }}
                    ></div>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-neutral-500 font-mono">
                    <span>{dm.ordersCount} pedidos registrados</span>
                    <span className="font-semibold text-neutral-800">S/ {Number(dm.revenue).toFixed(2)}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

      </div>
    </>
  );
}
