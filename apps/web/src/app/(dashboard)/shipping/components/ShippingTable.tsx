'use client';

import React, { useState } from 'react';
import { ShippingShipment } from '@/lib/shipping/types';
import { Pagination } from '@/components/ui/pagination';
import { Search } from 'lucide-react';

interface ShippingTableProps {
  shipments: ShippingShipment[];
  activeFilter: string;
  onFilterChange: (filter: string) => void;
  searchQuery: string;
  onSearchChange: (query: string) => void;
  onOpenCommand: (shipment: ShippingShipment) => void;
  onSwitchCarrier?: (shipmentId: string, carrier: 'shalom' | 'olva') => void;
  carrierFilter?: 'ALL' | 'SHALOM' | 'OLVA' | 'RECOJO';
  onCarrierFilterChange?: (filter: 'ALL' | 'SHALOM' | 'OLVA' | 'RECOJO') => void;
  hidePinColumn?: boolean;
  hideCarrierSwitch?: boolean;
  title?: string;
  subtitle?: string;
  showRecojoBadge?: boolean;
}

export const ShippingTable: React.FC<ShippingTableProps> = ({
  shipments,
  activeFilter,
  onFilterChange,
  searchQuery,
  onSearchChange,
  onOpenCommand,
  onSwitchCarrier,
  carrierFilter = 'ALL',
  onCarrierFilterChange,
  hidePinColumn = false,
  hideCarrierSwitch = false,
  title = 'Bandeja de Despachos y Logística Multicourier',
  subtitle = 'Control de guías oficiales, PIN de recojo, fletes y trazabilidad satelital en tiempo real.',
  showRecojoBadge = false,
}) => {
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [internalCarrierFilter, setInternalCarrierFilter] = useState<'ALL' | 'SHALOM' | 'OLVA' | 'RECOJO'>('ALL');

  // Use external carrierFilter if provided, otherwise internal state
  const effectiveCarrierFilter = onCarrierFilterChange ? carrierFilter : internalCarrierFilter;
  const setEffectiveCarrierFilter = onCarrierFilterChange ? onCarrierFilterChange : setInternalCarrierFilter;

  // Filtrado reactivo combinado: Estado + Courier + Búsqueda
  const filtered = shipments.filter((s) => {
    // Filtro de Courier
    if (effectiveCarrierFilter !== 'ALL') {
      if (effectiveCarrierFilter === 'SHALOM' && s.carrier !== 'shalom') return false;
      if (effectiveCarrierFilter === 'OLVA' && s.carrier !== 'olva') return false;
      if (effectiveCarrierFilter === 'RECOJO' && s.carrier !== 'recojo') return false;
    }

    // Filtro de Estado
    if (activeFilter !== 'ALL') {
      if (activeFilter === 'EN TRÁNSITO' && s.status !== 'in_transit') return false;
      if (activeFilter === 'PENDIENTE' && s.status !== 'pending') return false;
      if (activeFilter === 'RETENIDO' && s.status !== 'held') return false;
      if (activeFilter === 'ENTREGADO' && s.status !== 'delivered') return false;
    }

    // Filtro de Búsqueda
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const match =
        s.orderNumber.toLowerCase().includes(q) ||
        s.customerName.toLowerCase().includes(q) ||
        s.customerDoc.toLowerCase().includes(q) ||
        (s.guideNumber || '').toLowerCase().includes(q) ||
        s.destination.toLowerCase().includes(q);
      if (!match) return false;
    }
    return true;
  });

  const totalItems = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const page = Math.min(currentPage, totalPages);
  const startIndex = (page - 1) * pageSize;
  const pageItems = filtered.slice(startIndex, startIndex + pageSize);

  const getStepLabel = (step: number) => {
    switch (step) {
      case 1: return 'Fase 1: Validación DNI';
      case 2: return 'Fase 2: Cotizando Flete';
      case 3: return 'Fase 3: Guía Emitida';
      case 4: return 'Fase 4: Rótulo Impreso';
      case 5: return 'Fase 5: En Tránsito GPS';
      case 6: return 'Fase 6: Entrega Conforme';
      default: return `Fase ${step}`;
    }
  };

  // Determinar si mostrar PIN: solo cuando currentStep >= 3 (guía emitida)
  const shouldShowPin = (shipment: ShippingShipment) => {
    if (hidePinColumn) return false;
    if (shipment.carrier === 'recojo') return false;
    // Olva = envío a DOMICILIO: NO existe PIN en Olva (regla FUSE) → jamás
    // fila ni placeholder de PIN para sus envíos.
    if (shipment.carrier === 'olva') return false;
    // PIN solo visible si la guía ya fue emitida (step >= 3)
    return shipment.currentStep >= 3;
  };

  return (
    <div className="space-y-6">
      {/* 1. Barra de Filtros: Filtro de Transportista (Courier) + Estados + Búsqueda */}
      <div className="bg-white rounded-lg border border-op-border p-4 shadow-xs flex flex-col gap-3">
        
        {/* Fila A: Selector de Courier Oficial */}
        <div className="flex items-center justify-between pb-3 border-b border-neutral-100 flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-neutral-500 uppercase mr-1">Operador Logístico:</span>
            <button
              onClick={() => { setEffectiveCarrierFilter('ALL'); setCurrentPage(1); }}
              className={`px-3 py-1 rounded-md text-xs font-semibold transition ${
                effectiveCarrierFilter === 'ALL' ? 'bg-black text-white shadow-2xs' : 'bg-neutral-100 text-neutral-700 hover:text-black'
              }`}
            >
              Todos los Operadores ({shipments.length})
            </button>
            <button
              onClick={() => { setEffectiveCarrierFilter('SHALOM'); setCurrentPage(1); }}
              className={`px-3 py-1 rounded-md text-xs font-semibold transition flex items-center gap-1.5 ${
                effectiveCarrierFilter === 'SHALOM' ? 'bg-red-600 text-white shadow-2xs' : 'bg-red-50 text-red-800 hover:bg-red-100'
              }`}
            >
              <span className="w-2 h-2 rounded-full bg-red-600"></span>
              <span>Shalom Pro ({shipments.filter(s => s.carrier === 'shalom').length})</span>
            </button>
            <button
              onClick={() => { setEffectiveCarrierFilter('OLVA'); setCurrentPage(1); }}
              className={`px-3 py-1 rounded-md text-xs font-semibold transition flex items-center gap-1.5 ${
                effectiveCarrierFilter === 'OLVA' ? 'bg-amber-500 text-white shadow-2xs' : 'bg-amber-50 text-amber-900 hover:bg-amber-100'
              }`}
            >
              <span className="w-2 h-2 rounded-full bg-amber-500"></span>
              <span>Olva Courier ({shipments.filter(s => s.carrier === 'olva').length})</span>
            </button>
            <button
              onClick={() => { setEffectiveCarrierFilter('RECOJO'); setCurrentPage(1); }}
              className={`px-3 py-1 rounded-md text-xs font-semibold transition flex items-center gap-1.5 ${
                effectiveCarrierFilter === 'RECOJO' ? 'bg-emerald-700 text-white shadow-2xs' : 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
              }`}
            >
              <span className="w-2 h-2 rounded-full bg-emerald-600"></span>
              <span>Recojo en Tienda ({shipments.filter(s => s.carrier === 'recojo').length})</span>
            </button>
          </div>

          <div className="text-[11px] text-neutral-500 font-mono">
            Red Combinada: <strong>989 Puntos</strong> (556 Shalom + 433 Olva)
          </div>
        </div>

        {/* Fila B: Estados de Entrega + Búsqueda */}
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-bold text-neutral-500 uppercase mr-1">Estado:</span>
            {[
              { id: 'ALL', label: `Todos` },
              { id: 'EN TRÁNSITO', label: `En Tránsito (${shipments.filter(s => s.status === 'in_transit').length})` },
              { id: 'PENDIENTE', label: `Por Emitir (${shipments.filter(s => s.status === 'pending').length})` },
              { id: 'RETENIDO', label: `Retenidas (${shipments.filter(s => s.status === 'held').length})` },
              { id: 'ENTREGADO', label: `Entregadas (${shipments.filter(s => s.status === 'delivered').length})` },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => {
                  onFilterChange(tab.id);
                  setCurrentPage(1);
                }}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition ${
                  activeFilter === tab.id
                    ? 'bg-neutral-900 text-white font-semibold shadow-2xs'
                    : 'bg-neutral-100 text-neutral-700 hover:text-black hover:bg-neutral-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex-1 max-w-xs relative">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                onSearchChange(e.target.value);
                setCurrentPage(1);
              }}
              placeholder="Buscar orden, DNI, guía o cliente..."
              className="w-full bg-neutral-50 border border-neutral-300 focus:border-black focus:bg-white rounded-lg pl-9 pr-3 py-1.5 text-xs text-neutral-900 outline-none transition"
            />
            <Search className="w-4 h-4 text-neutral-400 absolute left-2.5 top-2.5" />
          </div>
        </div>

      </div>

      {/* 2. Tarjeta Contenedora de Tabla Enterprise */}
      <div className="bg-white rounded-lg border border-op-border p-6 shadow-xs">
        <div className="flex items-center justify-between mb-4 pb-2 border-b border-op-border">
          <div>
            <h2 className="text-sm font-bold text-op-text uppercase tracking-wider flex items-center gap-2">
              <span>{title}</span>
              {showRecojoBadge && (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                  Recojo Tienda
                </span>
              )}
              {!showRecojoBadge && (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-teal-100 text-teal-800">
                  Shalom Pro + Olva Courier
                </span>
              )}
            </h2>
            <p className="text-xs text-op-muted">{subtitle}</p>
          </div>
        </div>

        {/* Tabla Enterprise con Encabezado #072C2C */}
        <div className="overflow-x-auto border border-neutral-200 rounded-lg">
          <table className="w-full text-xs text-left border-collapse">
            <thead className="bg-[#072C2C] text-white font-semibold uppercase tracking-wider text-[11px]">
              <tr>
                <th className="py-2.5 px-3">Orden / Modo</th>
                <th className="py-2.5 px-3">Operador (Courier)</th>
                <th className="py-2.5 px-3">Cliente (Padrón)</th>
                <th className="py-2.5 px-3">Destino (Punto Oficial)</th>
                <th className="py-2.5 px-3">{hidePinColumn ? 'Guía' : 'Guía · PIN'}</th>
                <th className="py-2.5 px-3">Fase Despacho</th>
                <th className="py-2.5 px-3 text-right">Venta Prendas</th>
                <th className="py-2.5 px-3 text-right">Flete Courier</th>
                <th className="py-2.5 px-3 text-center">Estado</th>
                <th className="py-2.5 px-3 text-center">Acción</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200 bg-white">
              {pageItems.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-neutral-500">
                    No se encontraron órdenes de despacho para este filtro.
                  </td>
                </tr>
              ) : (
                pageItems.map((s) => {
                  const isOlva = s.carrier === 'olva';
                  const isRecojo = s.carrier === 'recojo';
                  const showPin = shouldShowPin(s);
                  // MANUAL solo cuando lo es de verdad: pedido enlazado con «MAN»
                  // o guía de mostrador SIN pedido enlazado (nunca «AUTO» inventado).
                  const isManualOrder = !s.orderNumber || s.orderNumber.includes('MAN');

                  return (
                    <tr
                      key={s.id}
                      onClick={() => onOpenCommand(s)}
                      className={`hover:bg-[#EDEADE]/40 transition cursor-pointer h-[40px]`}
                    >
                      <td className="py-2 px-3">
                        <div className="flex items-center gap-1.5">
                          <span className="font-bold text-neutral-900 font-mono text-xs">{s.orderNumber || '—'}</span>
                          <span className={`text-[9px] font-bold px-1.5 py-0.2 rounded ${
                            isManualOrder ? 'bg-blue-500/15 text-blue-800' : 'bg-emerald-500/15 text-emerald-800'
                          }`}>
                            {isManualOrder ? 'MANUAL' : 'AUTO'}
                          </span>
                        </div>
                      </td>

                      {/* Columna de Courier / Operador Logístico */}
                      <td className="py-2 px-3" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center gap-1.5">
                          {isRecojo ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-600"></span>
                              RECOJO TIENDA
                            </span>
                          ) : isOlva ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-200">
                              <span className="w-1.5 h-1.5 rounded-full bg-amber-500"></span>
                              OLVA COURIER
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-red-900 border border-red-200">
                              <span className="w-1.5 h-1.5 rounded-full bg-red-600"></span>
                              SHALOM PRO
                            </span>
                          )}

                          {/* Botón de cambio de courier en caliente solo si está pendiente y no está oculto */}
                          {!hideCarrierSwitch && !isRecojo && s.status === 'pending' && onSwitchCarrier && (
                            <button
                              onClick={(e) => { e.stopPropagation(); onSwitchCarrier(s.id, isOlva ? 'shalom' : 'olva'); }}
                              title={`Cambiar a ${isOlva ? 'Shalom Pro' : 'Olva Courier'}`}
                              className="text-[9px] text-neutral-500 hover:text-black bg-neutral-100 hover:bg-neutral-200 px-1 py-0.5 rounded transition"
                            >
                              ⇄
                            </button>
                          )}
                        </div>
                      </td>

                      <td className="py-2 px-3">
                        <div className="font-medium text-neutral-900">{s.customerName || '—'}</div>
                        <div className="text-[10px] font-mono text-neutral-500">{s.customerDoc || 'Sin documento'}</div>
                      </td>
                      <td className="py-2 px-3 text-neutral-700 font-medium">
                        {s.destination}
                        {/* Petición P2/P3/P4 — elección del cliente y sus avisos */}
                        {s.deliveryChoiceConflict ? (
                          <span className="mt-0.5 block w-fit rounded bg-red-100 px-1.5 py-0.5 text-[9px] font-bold text-red-800">
                            Elección difiere del checkout
                          </span>
                        ) : null}
                        {s.deliveryBranchFound === false ? (
                          <span className="mt-0.5 block w-fit rounded bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold text-amber-800">
                            Agencia elegida no encontrada
                            {s.deliveryBranchName ? ` · ${s.deliveryBranchName}` : ''}
                          </span>
                        ) : s.deliveryMode === 'courier_branch' && s.deliveryBranchFound ? (
                          <span className="mt-0.5 block w-fit rounded bg-sky-100 px-1.5 py-0.5 text-[9px] font-bold text-sky-800">
                            Agencia elegida: {s.deliveryBranchName || s.deliveryBranchId}
                          </span>
                        ) : null}
                      </td>
                      <td className="py-2 px-3 font-mono">
                        {s.guideNumber ? (
                          <span className="font-bold text-op-teal">{s.guideNumber}</span>
                        ) : (
                          <span className="text-[11px] font-semibold text-amber-700">
                            Guía: pendiente de emisión
                          </span>
                        )}
                        {showPin && s.securityCode ? (
                          <span className="text-[10px] text-neutral-400 block">PIN: {s.securityCode}</span>
                        ) : null}
                        {!showPin && s.carrier !== 'recojo' && s.carrier !== 'olva' ? (
                          <span className="text-[10px] text-neutral-300 block">PIN: —</span>
                        ) : null}
                      </td>
                      <td className="py-2 px-3">
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-medium text-neutral-700">
                            {getStepLabel(s.currentStep)}
                          </span>
                          <div className="flex gap-0.5">
                            {[1, 2, 3, 4, 5, 6].map((st) => (
                              <span
                                key={st}
                                className={`w-1.5 h-1.5 rounded-full ${
                                  st <= s.currentStep ? (s.status === 'held' ? 'bg-red-500' : 'bg-emerald-500') : 'bg-neutral-200'
                                }`}
                              />
                            ))}
                          </div>
                        </div>
                      </td>
                      <td className="py-2 px-3 text-right font-mono text-neutral-600 num-tabular">
                        {/* Solo la venta REAL del pedido enlazado: sin ella → «—».
                            Antes, con total desconocido (0), se pintaba el FLETE
                            como si fuera la venta (columna «Venta Prendas»). */}
                        {typeof s.orderTotalPen === 'number' && s.orderTotalPen > 0
                          ? `S/ ${s.orderTotalPen.toFixed(2)}`
                          : '—'}
                      </td>
                      <td className="py-2 px-3 text-right font-mono font-bold text-neutral-900 num-tabular">
                        {s.amountPen === 0 ? (
                          <span className="text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded text-[10px]">
                            Gratis (Recojo)
                          </span>
                        ) : (
                          `S/ ${s.amountPen?.toFixed(2)}`
                        )}
                      </td>
                      <td className="py-2 px-3 text-center">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          s.status === 'in_transit'
                            ? 'bg-emerald-100 text-emerald-800'
                            : s.status === 'held'
                            ? 'bg-red-100 text-red-800'
                            : s.status === 'pending'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-neutral-100 text-neutral-700'
                        }`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${
                            s.status === 'in_transit'
                              ? 'bg-emerald-600 animate-pulse'
                              : s.status === 'held'
                              ? 'bg-red-600'
                              : s.status === 'pending'
                              ? 'bg-amber-500'
                              : 'bg-neutral-400'
                          }`} />
                          {s.status === 'held' ? 'RETENIDO' : s.statusLabel || s.status.toUpperCase()}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-center" onClick={(e) => e.stopPropagation()}>
                        <button
                          onClick={(e) => { e.stopPropagation(); onOpenCommand(s); }}
                          className="px-2.5 py-1 text-xs font-semibold bg-op-teal text-white rounded hover:bg-op-teal-light transition shadow-2xs flex items-center gap-1 mx-auto"
                        >
                          <span>Abrir 360°</span>
                          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 5l7 7-7 7" />
                          </svg>
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Paginación */}
        <div className="mt-4">
          <Pagination
            currentPage={page}
            totalItems={totalItems}
            pageSize={pageSize}
            onPageChange={setCurrentPage}
            onPageSizeChange={setPageSize}
          />
        </div>
      </div>
    </div>
  );
};