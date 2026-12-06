'use client';

import React, { useState } from 'react';
import {
  GroupedMappingProduct,
  MappingRecord,
  SizeChipTone,
  formatVerifiedAt,
  isMissingWebSku,
  isReviewRequired,
  priorityVariantForProduct,
  variantStatusLabel,
  variantTone,
} from './mappings-utils';

interface MappingsManagePanelProps {
  product: GroupedMappingProduct;
  selectedSize: string | null;
  onSelectSize: (size: string) => void;
  onRehomologate: () => Promise<void>;
  isSyncing: boolean;
}

const STATUS_BADGE_CLASS: Record<SizeChipTone, string> = {
  ok: 'bg-[#DCFCE7] text-[#166534]',
  auto: 'bg-[#DBEAFE] text-[#1E40AF]',
  rev: 'bg-[#FEF3C7] text-[#92400E]',
  out: 'bg-[#FEE2E2] text-[#991B1B]',
};

export function MappingsManagePanel({
  product,
  selectedSize,
  onSelectSize,
  onRehomologate,
  isSyncing,
}: MappingsManagePanelProps) {
  const defaultVariant = priorityVariantForProduct(product.variants);
  const activeSize = selectedSize ?? defaultVariant?.size ?? product.variants[0]?.size ?? null;
  const activeVariant: MappingRecord | undefined =
    product.variants.find((v) => v.size === activeSize) ?? defaultVariant ?? product.variants[0];

  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);

  const handleCopyBsaleCode = async () => {
    const code = activeVariant?.bsaleSku || '';
    if (!code) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      }
      setCopyFeedback(`Código ${code} copiado al portapapeles`);
    } catch {
      setCopyFeedback(`Código BSale: ${code}`);
    }
  };

  const totalSizes = product.variants.length;
  const alignedTotal = product.confirmedCount + product.autoCount;
  const pendingTotal = product.reviewCount + product.missingCount;

  const missingWeb = activeVariant ? isMissingWebSku(activeVariant) : false;
  const reviewReq = activeVariant ? isReviewRequired(activeVariant) : false;

  const verifiedText =
    formatVerifiedAt(activeVariant?.verifiedAt) ??
    formatVerifiedAt(product.variants.find((v) => !!v.verifiedAt)?.verifiedAt);

  return (
    <aside
      className="lg:sticky lg:top-4"
      aria-label="Gestionar homologación"
      data-testid="mappings-manage-panel"
    >
      <div className="bg-white border border-neutral-200 rounded-xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3.5 border-b border-neutral-200">
          <h2 className="text-xs font-bold uppercase tracking-wider text-neutral-900">Gestionar</h2>
          <span className="text-[11px] text-neutral-500">Homologación de SKU</span>
        </div>

        <div className="px-4 py-3.5">
          {/* (a) Identidad de la prenda y resumen real */}
          <h3 className="text-sm font-semibold text-neutral-900 leading-tight">{product.productName}</h3>
          <p className="text-[11px] text-neutral-500 mt-0.5 mb-2">
            {totalSizes} {totalSizes === 1 ? 'talla' : 'tallas'} · {alignedTotal}{' '}
            {alignedTotal === 1 ? 'homologada' : 'homologadas'} · {pendingTotal} por confirmar
          </p>

          {/* (b) Línea de datos en mono (IDs solo aquí) */}
          <p
            className="text-[10px] text-neutral-500 font-mono num-tabular -mt-1 mb-3"
            data-testid="mappings-sku-line"
          >
            SKU BSale: <strong className="text-neutral-900">{activeVariant?.bsaleSku || 'sin registrar'}</strong>
            {' · '}Código web:{' '}
            <strong className={missingWeb ? 'text-[#DC2626]' : 'text-neutral-900'}>
              {activeVariant?.shopifySku || 'Sin código asignado'}
            </strong>
            {' · '}Variante web: {activeVariant?.shopifyVariantId || 'sin registrar'}
          </p>

          {/* (c) Chips de talla (44px mínimo, activa en teal) */}
          <div className="flex flex-wrap gap-2 mb-3.5" role="group" aria-label="Elegir talla">
            {product.variants.map((v) => {
              const isActive = v.size === activeSize;
              return (
                <button
                  key={`${v.shopifyVariantId}-${v.size}`}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => {
                    onSelectSize(v.size);
                    setCopyFeedback(null);
                  }}
                  data-testid="mappings-size-select"
                  className={`min-w-[44px] min-h-[44px] px-2 py-2 rounded-lg border text-xs font-bold text-center transition flex items-center justify-center cursor-pointer ${
                    isActive
                      ? 'bg-[#072C2C] text-white border-[#072C2C]'
                      : 'bg-white text-neutral-800 border-neutral-200 hover:border-neutral-400'
                  }`}
                >
                  {v.size}
                </button>
              );
            })}
          </div>

          {/* (d) Nota honesta según el estado real */}
          {missingWeb ? (
            <div
              className="bg-[#FEF2F2] border border-[#FECACA] text-[#7F1D1D] rounded-lg px-3 py-2.5 text-[11px] my-2.5 leading-relaxed"
              data-testid="mappings-status-note"
            >
              <strong className="block mb-0.5">Falta código en la web</strong>
              {activeVariant?.bsaleSku ? (
                <>
                  BSale usa <span className="font-mono font-semibold">{activeVariant.bsaleSku}</span> y la variante en
                  la tienda figura como <strong>Sin código asignado</strong>. Copia el código de BSale, asigna el
                  código en la tienda y vuelve a homologar esta prenda.
                </>
              ) : (
                <>
                  Esta variante todavía no está registrada en BSale. Créala en BSale con su código y vuelve a homologar
                  esta prenda.
                </>
              )}
            </div>
          ) : reviewReq ? (
            <div
              className="bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] rounded-lg px-3 py-2.5 text-[11px] my-2.5 leading-relaxed"
              data-testid="mappings-status-note"
            >
              <strong className="block mb-0.5">Los códigos no coinciden</strong>
              {activeVariant?.bsaleSku ? (
                <>
                  BSale usa <span className="font-mono font-semibold">{activeVariant.bsaleSku}</span> y la tienda usa{' '}
                  <span className="font-mono font-semibold">{activeVariant.shopifySku}</span>. Copia el código de BSale,
                  actualiza la variante en la tienda y vuelve a homologar esta prenda.
                </>
              ) : (
                <>
                  La tienda usa <span className="font-mono font-semibold">{activeVariant?.shopifySku}</span>, pero esta
                  variante no tiene un código equivalente en BSale. Créala en BSale con ese código y vuelve a homologar
                  esta prenda.
                </>
              )}
            </div>
          ) : (
            <div
              className="bg-[#F0FDF4] border border-[#BBF7D0] text-[#14532D] rounded-lg px-3 py-2.5 text-[11px] my-2.5 leading-relaxed"
              data-testid="mappings-status-note"
            >
              <strong className="block mb-0.5">Código homologado en ambos sistemas</strong>
              Ambos sistemas usan <span className="font-mono font-semibold">{activeVariant?.bsaleSku}</span>. El stock y
              el precio de esta talla se actualizan solos entre BSale y la tienda.
            </div>
          )}

          {/* (e) Bloque de confirmación con las acciones reales */}
          <div className="border border-neutral-200 rounded-xl p-3 mt-2.5">
            <p className="text-xs font-semibold text-neutral-900 mb-2">¿Volver a homologar esta prenda?</p>
            <div className="flex flex-col sm:flex-row flex-wrap gap-2">
              <button
                type="button"
                onClick={onRehomologate}
                disabled={isSyncing}
                data-testid="mappings-rehomologate-btn"
                className="bg-[#072C2C] text-white border border-[#072C2C] rounded-lg px-3.5 py-2.5 min-h-[44px] text-xs font-bold disabled:opacity-50 w-full sm:w-auto transition active:scale-[0.99] cursor-pointer"
              >
                {isSyncing ? 'Homologando…' : 'Volver a homologar'}
              </button>
              <button
                type="button"
                onClick={handleCopyBsaleCode}
                data-testid="mappings-copy-bsale-btn"
                className="bg-white text-[#16A34A] border border-[#16A34A] rounded-lg px-3.5 py-2.5 min-h-[44px] text-xs font-bold w-full sm:w-auto transition active:scale-[0.99] cursor-pointer"
              >
                Copiar código de BSale
              </button>
            </div>
            {copyFeedback && (
              <p
                className="mt-2 text-[11px] text-[#166534] bg-[#F0FDF4] border border-[#BBF7D0] rounded-lg px-2.5 py-1.5"
                data-testid="mappings-copy-feedback"
              >
                {copyFeedback}
              </p>
            )}
          </div>

          {/* (f) Sección "Estado por talla" */}
          <h4 className="text-[11px] font-bold uppercase tracking-wide text-neutral-500 mt-4 mb-1.5">
            Estado por talla
          </h4>
          <div className="border border-neutral-200 rounded-lg overflow-x-auto" data-testid="mappings-sizes-table">
            <table className="w-full text-[11px]">
              <thead>
                <tr className="bg-neutral-100 text-neutral-500 text-[9px] uppercase tracking-wide">
                  <th className="px-2.5 py-1.5 text-left font-bold">Tallas</th>
                  <th className="px-2.5 py-1.5 text-left font-bold">Código BSale</th>
                  <th className="px-2.5 py-1.5 text-left font-bold">Código web</th>
                  <th className="px-2.5 py-1.5 text-left font-bold">Estado</th>
                </tr>
              </thead>
              <tbody>
                {/* Agrupar variantes por combinación única de (bsaleSku, shopifySku, tone) para evitar duplicados en packs */}
                {(() => {
                  const groups = new Map<string, { sizes: string[]; bsaleSku: string; shopifySku: string | null; tone: SizeChipTone }>();
                  product.variants.forEach((v) => {
                    const key = `${v.bsaleSku}|${v.shopifySku || ''}|${variantTone(v)}`;
                    if (!groups.has(key)) {
                      groups.set(key, { sizes: [], bsaleSku: v.bsaleSku, shopifySku: v.shopifySku, tone: variantTone(v) });
                    }
                    groups.get(key)!.sizes.push(v.size);
                  });
                  return Array.from(groups.values()).map((g) => {
                    const isRowActive = g.sizes.includes(activeSize);
                    return (
                      <tr
                        key={`${g.bsaleSku}|${g.shopifySku || ''}|${g.tone}`}
                        onClick={() => onSelectSize(g.sizes[0])}
                        className={`border-t border-neutral-200 cursor-pointer ${isRowActive ? 'font-bold bg-neutral-50' : ''}`}
                      >
                        <td className="px-2.5 py-1.5">{g.sizes.join(', ')}</td>
                        <td className="px-2.5 py-1.5 font-mono text-neutral-900">{g.bsaleSku}</td>
                        <td className="px-2.5 py-1.5 font-mono">
                          {g.shopifySku ? (
                            <span className="text-neutral-900">{g.shopifySku}</span>
                          ) : (
                            <span className="font-sans text-[#DC2626] font-bold text-[10.5px]">
                              Sin código asignado
                            </span>
                          )}
                        </td>
                        <td className="px-2.5 py-1.5">
                          <span
                            className={`inline-flex items-center rounded-full px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide ${STATUS_BADGE_CLASS[g.tone]}`}
                          >
                            {g.tone === 'ok' ? 'OK' : g.tone === 'auto' ? 'AUTO' : g.tone === 'rev' ? 'REV' : 'SIN'}
                          </span>
                        </td>
                      </tr>
                    );
                  });
                })()}
              </tbody>
            </table>
          </div>

          {/* (g) Sección "Reporte de homologación" */}
          <h4 className="text-[11px] font-bold uppercase tracking-wide text-neutral-500 mt-4 mb-1.5">
            Reporte de homologación
          </h4>
          <div className="border border-neutral-200 rounded-lg p-3" data-testid="mappings-report-section">
            <p className="text-[10.5px] text-neutral-500 mb-2">
              Un archivo con el estado de cada talla, listo para revisar y compartir con el equipo.
            </p>
            <ul className="list-disc pl-4 mb-2.5 text-[11px] text-neutral-800 space-y-0.5">
              <li>Variantes homologadas al 100 %</li>
              <li>Variantes con código faltante o con discrepancia</li>
            </ul>
            <a
              href="/api/catalog-mappings/report"
              download
              data-testid="mappings-report-link"
              className="inline-flex items-center justify-center bg-white text-neutral-900 border border-neutral-200 hover:border-neutral-400 rounded-lg px-3.5 py-2 text-[11.5px] font-bold transition"
            >
              Descargar reporte (Excel)
            </a>
            <p className="mt-2 text-[10px] text-neutral-500">
              Se genera con los datos reales del catálogo al momento de descargarlo.
            </p>
          </div>

          {/* (h) Línea final con verifiedAt real cuando exista */}
          {verifiedText && (
            <p className="mt-3 text-[10px] text-neutral-500 num-tabular" data-testid="mappings-verified-at">
              {verifiedText}
            </p>
          )}
        </div>
      </div>
    </aside>
  );
}
