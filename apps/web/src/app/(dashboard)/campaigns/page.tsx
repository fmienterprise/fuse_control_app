'use client';

import React, { useEffect, useState } from 'react';
import { Topbar } from '@/components/layout/topbar';
import { Button } from '@/components/ui/button';
import { AlertTriangle, CheckCircle2, Clock } from 'lucide-react';

interface CampaignItem {
  id: string;
  originalPricePen: string;
  salePricePen: string;
  originalCompareAtPen: string | null;
  variantMapping: {
    productName: string;
    size: string;
    bsaleSku: string;
  };
}

interface CampaignRecord {
  id: string;
  name: string;
  startAt: string;
  endAt: string;
  status: string;
  createdBy: string;
  items: CampaignItem[];
}

export default function CampaignsPage() {
  const [campaigns, setCampaigns] = useState<CampaignRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isProcessing, setIsProcessing] = useState(false);
  const [notification, setNotification] = useState<string | null>(null);

  const fetchCampaigns = async () => {
    setIsLoading(true);
    try {
      const res = await fetch('/api/promotions/campaigns', {
        credentials: 'include',
      });
      if (res.ok) {
        const data = await res.json();
        setCampaigns(data || []);
      }
    } catch {
      // Sin respuesta del servidor: estado vacío honesto
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchCampaigns();
  }, []);

  const handleRollback = async (campaignId: string) => {
    setIsProcessing(true);
    setNotification(null);
    try {
      const res = await fetch(`/api/promotions/campaigns/${campaignId}/rollback`, {
        method: 'POST',
        credentials: 'include',
      });
      const data = await res.json();
      if (res.ok) {
        setNotification(data.message || 'Rollback ejecutado exitosamente.');
        await fetchCampaigns();
      }
    } catch (err: any) {
      setNotification(`Error en rollback: ${err.message}`);
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <>
      <Topbar title="Campañas y Ofertas" subtitle="Módulo en pausa operativa" />

      <div className="flex-1 overflow-y-auto p-6 space-y-6">
        {notification && (
          <div className="bg-purple-50 border border-purple-200 text-purple-900 rounded-lg p-3 text-xs flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-purple-600 flex-shrink-0" />
              <span className="font-medium">{notification}</span>
            </div>
            <button onClick={() => setNotification(null)} className="text-purple-700 font-bold hover:text-purple-900">
              ×
            </button>
          </div>
        )}

        {/* Estado de pausa honesto */}
        <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-6 flex items-start gap-3.5 shadow-2xs">
          <div className="w-9 h-9 rounded-lg bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
            <Clock className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-bold text-amber-950">
                Módulo en pausa — la carga de campañas por Excel no está disponible por ahora
              </h2>
              <span className="bg-amber-200/80 text-amber-950 font-mono text-[10px] font-bold px-2 py-0.5 rounded uppercase">
                En pausa
              </span>
            </div>
            <p className="text-xs text-amber-900 leading-relaxed">
              Esta sección se encuentra en espera de habilitación operativa. No se cargan archivos
              Excel ni se aplican cambios masivos de precios sobre la tienda desde esta pantalla.
            </p>
          </div>
        </div>

        {/* Listado de Campañas */}
        <div className="space-y-4">
          <h2 className="text-sm font-bold text-neutral-900 uppercase tracking-wider">Campañas Registradas</h2>

          {isLoading ? (
            <div className="p-8 text-center text-xs text-neutral-500 bg-white rounded-lg border border-neutral-200">
              Cargando campañas...
            </div>
          ) : campaigns.length === 0 ? (
            <div className="p-8 text-center bg-white rounded-xl border border-neutral-200 text-xs text-neutral-500 space-y-2">
              <Clock className="w-6 h-6 text-neutral-400 mx-auto" />
              <p className="font-medium text-neutral-700">No hay campañas promocionales registradas.</p>
              <p>Módulo en pausa — la carga de campañas por Excel no está disponible por ahora.</p>
            </div>
          ) : (
            campaigns.map((camp) => (
              <div key={camp.id} className="bg-white rounded-xl border border-neutral-200 p-5 shadow-2xs space-y-4">
                <div className="flex items-center justify-between pb-3 border-b border-neutral-100 flex-wrap gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-bold text-neutral-900">{camp.name}</h3>
                      <span
                        className={`text-[10px] font-bold font-mono px-2 py-0.5 rounded ${
                          camp.status === 'ACTIVE'
                            ? 'bg-emerald-100 text-emerald-800'
                            : camp.status === 'SCHEDULED'
                            ? 'bg-purple-100 text-purple-800'
                            : camp.status === 'ROLLED_BACK'
                            ? 'bg-neutral-200 text-neutral-800'
                            : 'bg-neutral-100 text-neutral-700'
                        }`}
                      >
                        {camp.status}
                      </span>
                    </div>
                    <div className="text-[11px] text-neutral-500 mt-0.5">
                      Inicio: <strong>{new Date(camp.startAt).toLocaleString('es-PE')}</strong> · Fin: <strong>{new Date(camp.endAt).toLocaleString('es-PE')}</strong>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {camp.status === 'ACTIVE' && (
                      <Button
                        variant="destructive"
                        size="sm"
                        onClick={() => handleRollback(camp.id)}
                        isLoading={isProcessing}
                      >
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>Rollback de Emergencia</span>
                      </Button>
                    )}
                  </div>
                </div>

                {/* Tabla de prendas en la campaña */}
                <div className="overflow-x-auto border border-neutral-200 rounded-lg">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead className="bg-[#072C2C] text-white font-semibold uppercase tracking-wider text-[11px]">
                      <tr>
                        <th className="py-2 px-3">Prenda & Talla</th>
                        <th className="py-2 px-3">SKU</th>
                        <th className="py-2 px-3 text-right">Precio Normal (Snapshot)</th>
                        <th className="py-2 px-3 text-right">Precio Oferta</th>
                        <th className="py-2 px-3 text-center">Descuento</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-200 bg-white">
                      {camp.items.map((item) => {
                        const original = Number(item.originalPricePen);
                        const sale = Number(item.salePricePen);
                        const discountPct = original > 0 ? ((original - sale) / original) * 100 : 0;
                        return (
                          <tr key={item.id} className="hover:bg-neutral-50 h-[36px]">
                            <td className="py-1.5 px-3 font-semibold text-neutral-900">
                              {item.variantMapping?.productName || 'Prenda'} ({item.variantMapping?.size || 'STD'})
                            </td>
                            <td className="py-1.5 px-3 font-mono text-neutral-600">{item.variantMapping?.bsaleSku}</td>
                            <td className="py-1.5 px-3 text-right font-mono text-neutral-500 num-tabular">
                              S/ {original.toFixed(2)}
                            </td>
                            <td className="py-1.5 px-3 text-right font-mono font-bold text-emerald-700 num-tabular">
                              S/ {sale.toFixed(2)}
                            </td>
                            <td className="py-1.5 px-3 text-center">
                              <span className="bg-purple-100 text-purple-800 font-bold px-1.5 py-0.2 rounded font-mono text-[10px]">
                                -{discountPct.toFixed(1)}%
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </>
  );
}
