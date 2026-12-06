'use client';

import React from 'react';
import { ShippingShipment } from '@/lib/shipping/types';
import { BoxFitNotice } from './BoxFitNotice';

interface ShalomInspectionPanelProps {
  shipment: ShippingShipment;
  onChangePin?: (shipmentId: string) => void;
  onHoldFraud: (shipmentId: string) => void;
}

export const ShalomInspectionPanel: React.FC<ShalomInspectionPanelProps> = ({
  shipment,
  onHoldFraud,
}) => {
  const isHeld = shipment.status === 'held' || shipment.statusLabel === 'RETENIDO';
  const isRecojo = shipment.carrier === 'recojo';
  const isOlva = shipment.carrier === 'olva';
  const carrierLabel = isRecojo ? 'Recojo en Tienda' : shipment.carrier === 'olva' ? 'Olva Courier' : 'Shalom Pro';

  return (
    <div className="w-[370px] bg-white border-l border-op-border flex flex-col shrink-0 overflow-y-auto">
      {/* Encabezado Ficha */}
      <div className="p-4 border-b border-op-border bg-neutral-50/50">
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-[10px] font-bold text-neutral-500 uppercase tracking-wider">Ficha {carrierLabel}</span>
          <span className={`text-[11px] font-bold px-2 py-0.5 rounded whitespace-nowrap ${
            isHeld 
              ? 'bg-red-100 text-red-800' 
              : shipment.status === 'in_transit' 
              ? 'bg-emerald-100 text-emerald-800' 
              : 'bg-neutral-100 text-neutral-700'
          }`}>
            {isHeld ? 'RETENIDO' : shipment.statusLabel || shipment.status.toUpperCase()}
          </span>
        </div>
        <div className="text-base font-bold font-mono text-op-teal">
          {shipment.guideNumber || 'Guía: pendiente de emisión'}
        </div>
        {!isOlva && shipment.securityCode ? (
          <div className="text-xs text-neutral-500 font-mono mt-0.5">
            PIN Recojo: <strong className="text-neutral-900 font-bold">{shipment.securityCode}</strong>
          </div>
        ) : null}
        {isRecojo && !shipment.securityCode && (
          <div className="text-xs text-emerald-700 font-medium mt-0.5">🏪 Sin PIN — Retiro directo en tienda</div>
        )}
      </div>

      {/* Datos del Destinatario & Paquete */}
      <div className="p-4 border-b border-op-border space-y-3 text-xs">
        <div>
          <span className="text-neutral-500 block text-[11px]">Cliente / Destinatario:</span>
          <strong className="text-sm font-semibold text-neutral-900 block">{shipment.customerName}</strong>
          <div className="text-neutral-500 font-mono text-[11px] mt-0.5">
            {shipment.customerDoc} · Tel: {shipment.customerPhone || 'Sin teléfono'}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 pt-2 border-t border-neutral-100">
          <div>
            <span className="text-neutral-500 block text-[11px]">Origen:</span>
            <strong className="text-neutral-900 block truncate">{shipment.origin || 'Origen: pendiente'}</strong>
          </div>
          <div>
            <span className="text-neutral-500 block text-[11px]">Destino:</span>
            <strong className="text-neutral-900 text-emerald-800 block truncate">{shipment.destination}</strong>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 pt-2 border-t border-neutral-100">
          <div>
            <span className="text-neutral-500 block text-[11px]">Tipo Bulto:</span>
            <strong className="text-neutral-900 block">{shipment.packageType || 'Sin tipo de bulto'}</strong>
          </div>
          <div>
            <span className="text-neutral-500 block text-[11px]">Flete Neto:</span>
            <strong className="text-sm font-mono text-op-teal block">
              {typeof shipment.amountPen === 'number'
                ? `S/ ${shipment.amountPen.toFixed(2)}`
                : 'Flete: pendiente de cotización'}
            </strong>
          </div>
        </div>

        {shipment.boxFit || shipment.carrier === 'shalom' ? (
          <BoxFitNotice boxFit={shipment.boxFit} packageTier={shipment.packageTier} />
        ) : null}
      </div>

      {/* Timeline Oficial en Vivo */}
      <div className="p-4 border-b border-op-border flex-1">
        <h4 className="text-[11px] font-bold text-neutral-700 uppercase tracking-wider mb-3">Timeline {carrierLabel} en Vivo</h4>
        <div className="space-y-3.5 relative before:absolute before:left-2 before:top-2 before:bottom-2 before:w-0.5 before:bg-neutral-200">
          {shipment.timeline?.map((ev, idx) => (
            <div key={idx} className="relative pl-5">
              <div className={`absolute left-0 top-1 w-3.5 h-3.5 rounded-full border-2 bg-white flex items-center justify-center ${
                ev.state === 'completed'
                  ? 'border-emerald-500 bg-emerald-50 text-emerald-600'
                  : ev.state === 'current'
                  ? 'border-blue-500 bg-blue-50 animate-pulse'
                  : 'border-neutral-300'
              }`}>
                {ev.state === 'completed' ? (
                  <span className="text-[8px] font-bold">✓</span>
                ) : (
                  <span className="w-1 h-1 rounded-full bg-blue-600"></span>
                )}
              </div>
              <div className={`text-xs font-semibold ${ev.state === 'current' ? 'text-blue-700' : 'text-neutral-800'}`}>
                {ev.title}
              </div>
              <div className="text-[11px] text-neutral-500 mt-0.5">{ev.detail}</div>
              <div className="text-[10px] font-mono text-neutral-400 mt-0.5">{ev.time}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Acciones de Autogestión Oficiales */}
      <div className="p-3 bg-neutral-50 border-t border-op-border space-y-2">
        <label className="block text-[10px] font-bold text-neutral-500 uppercase tracking-wider">Autogestiones Oficiales</label>
        <div className="grid grid-cols-1 gap-2">
          <button
            onClick={() => onHoldFraud(shipment.id)}
            className="py-1.5 px-2 text-[11px] font-semibold bg-red-50 border border-red-200 hover:bg-red-100 rounded text-red-700 flex items-center justify-center gap-1 transition"
          >
            <svg className="w-3.5 h-3.5 text-red-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <span>Retener Guía</span>
          </button>
        </div>
      </div>
    </div>
  );
};
