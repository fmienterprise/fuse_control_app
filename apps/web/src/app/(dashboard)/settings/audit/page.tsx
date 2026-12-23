'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Topbar } from '@/components/layout/topbar';
import { Pagination } from '@/components/ui/pagination';

/**
 * Registro de Auditoría (HU-009 / slice 2) — datos reales de
 * GET /api/settings/audit (guardado: SUPER_ADMIN 'Sa' + OWNER 'Ow').
 * Estilo de tabla establecido: cabecera teal #072C2C, filas de 40px.
 */
interface AuditRow {
  id: string;
  createdAt: string;
  actorRole: string;
  actionCode: string;
  targetRef: string;
  payloadDiff: unknown;
  actorName: string | null;
  actorEmail: string | null;
}

const ROLE_LABELS: Record<string, string> = {
  Sa: 'Soporte TI',
  SUPER_ADMIN: 'Soporte TI',
  Ow: 'Dirección',
  OWNER: 'Dirección',
  Op: 'Almacén',
  OPERATOR: 'Almacén',
  Cat: 'Catálogo',
  CATALOG: 'Catálogo',
};

const ACTION_LABELS: Record<string, string> = {
  GUIDE_EMITTED: 'Guía emitida con courier',
  GUIDE_REGISTERED_MANUALLY: 'Guía registrada manualmente',
  QUOTE_CONFIRMED: 'Cotización confirmada',
  ORDER_PREPARED: 'Pedido alistado',
  ORDER_DISPATCHED: 'Pedido despachado',
  ORDER_DELIVERED_STORE: 'Pedido entregado en tienda',
  SHIPPING_FLOW_RESET: 'Flujo de envío reiniciado',
  SHIPPING_FLOW_REVERTED: 'Flujo retrocedido a fase inicial',
  DELIVERY_MODE_CHANGED_TO_PICKUP: 'Cambiado de Envío a Recojo en tienda',
  DELIVERY_MODE_CHANGED_TO_SHIPPING: 'Cambiado de Recojo en tienda a Envío',
  BSALE_DISPATCH_VOIDED_AND_REVERTED: 'Despacho BSale DC01 anulado y retrocedido',
  ORDER_FRAUD_HELD: 'Retención por contracargo activada',
  ORDER_FRAUD_RELEASED: 'Retención por contracargo liberada',
  CARRIER_SWITCHED: 'Courier actualizada',
  ORDER_STOCK_OVERRIDE_APPROVED: 'Stock físico confirmado en tienda',
  ORDER_VARIANT_REPLACED: 'Prenda o talla cambiada',
  ORDER_CANCELLED_REVIEW: 'Pedido cancelado sin emitir',
  ORDER_REISSUED_AFTER_VOID: 'Pedido re-emitido tras anulación BSale',
  SALE_DOCUMENT_EMITTED: 'Comprobante emitido en BSale',
  SALE_EMISSION_FAILED: 'Error al emitir comprobante en BSale',
  REFLECTION_PENDING: 'Reflejo en BSale pendiente',
  OBSERVATION_ADDED: 'Observación agregada',
  OBSERVATION_DELETED: 'Observación eliminada',
  OBSERVATION_MIRRORED_CLIENT: 'Observación copiada a BSale',
  OBSERVATION_MIRROR_FAILED: 'Observación sin copiar a BSale',
  OBSERVATION_IMPORTED_FROM_BSALE: 'Observación importada desde BSale',
  SHALOM_SESSION_IMPORTED: 'Sesión Shalom conectada',
  STOCK_ADJUSTED: 'Stock ajustado manualmente',
  BSALE_MANUAL_RECONCILE: 'Conciliación manual con BSale',
};

function fmtFecha(iso: string): string {
  return new Date(iso).toLocaleString('es-PE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function AuditPage() {
  const [items, setItems] = useState<AuditRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchAudit = useCallback(async (p: number, size: number) => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/settings/audit?page=${p}&pageSize=${size}`, {
        credentials: 'include',
      });
      if (!res.ok) {
        setError(
          res.status === 403
            ? 'Acceso restringido: este registro es solo para SUPER_ADMIN y OWNER.'
            : `No se pudo cargar el registro de auditoría (HTTP ${res.status}).`,
        );
        setItems([]);
        setTotal(0);
        return;
      }
      const data = await res.json();
      setItems(Array.isArray(data.items) ? data.items : []);
      setTotal(Number(data.total) || 0);
    } catch {
      setError('Sin conexión con la API: no se pudo cargar la auditoría.');
      setItems([]);
      setTotal(0);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAudit(page, pageSize);
  }, [page, pageSize, fetchAudit]);

  return (
    <>
      <Topbar title="Administración" subtitle="Registro de Auditoría" />

      <div className="flex-1 overflow-y-auto p-6 space-y-4">
        <div className="bg-white border border-neutral-200 rounded-lg shadow-sm overflow-hidden">
          <div className="px-4 py-3 border-b border-neutral-200 flex items-center justify-between gap-3 flex-wrap">
            <div>
              <h1 className="text-sm font-black text-neutral-900 uppercase tracking-wide">
                Registro de Auditoría
              </h1>
              <p className="text-[11px] text-neutral-500 mt-0.5">
                Acciones reales registradas en audit_logs · ordenado por fecha descendente
              </p>
            </div>
            <span className="text-xs font-mono num-tabular text-neutral-600 bg-neutral-100 border border-neutral-200 rounded px-2 py-1">
              {total} eventos
            </span>
          </div>

          {error ? (
            <div
              role="alert"
              data-testid="audit-error"
              className="m-4 bg-red-50 border border-red-200 text-red-800 rounded-lg p-3 text-xs"
            >
              {error}
            </div>
          ) : null}

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-[#072C2C] text-white font-semibold uppercase tracking-wider text-[11px]">
                <tr>
                  <th className="py-2 px-3 text-left">Fecha</th>
                  <th className="py-2 px-3 text-left">Actor</th>
                  <th className="py-2 px-3 text-left">Rol</th>
                  <th className="py-2 px-3 text-left">Acción</th>
                  <th className="py-2 px-3 text-left">Objetivo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200 bg-white">
                {isLoading ? (
                  <tr>
                    <td colSpan={5} className="h-10 px-3 text-neutral-500">
                      Cargando registro de auditoría…
                    </td>
                  </tr>
                ) : items.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="h-10 px-3 text-neutral-500">
                      {error ? 'Sin datos disponibles.' : 'Aún sin eventos de auditoría.'}
                    </td>
                  </tr>
                ) : (
                  items.map((row) => (
                    <tr key={row.id} className="h-10 hover:bg-neutral-50">
                      <td className="px-3 font-mono num-tabular text-neutral-700 whitespace-nowrap">
                        {fmtFecha(row.createdAt)}
                      </td>
                      <td className="px-3 text-neutral-900 font-medium max-w-[220px] truncate">
                        {row.actorName || row.actorEmail || '—'}
                      </td>
                      <td className="px-3">
                        <span className="inline-flex items-center rounded-full bg-[#EDEADE] text-[#072C2C] px-2 py-px text-[10px] font-bold">
                          {ROLE_LABELS[row.actorRole] || row.actorRole}
                        </span>
                      </td>
                      <td
                        className="px-3 text-neutral-800 font-medium whitespace-nowrap"
                        title={row.actionCode}
                      >
                        {ACTION_LABELS[row.actionCode] || row.actionCode}
                      </td>
                      <td
                        className="px-3 font-mono text-neutral-500 max-w-[280px] truncate"
                        title={row.targetRef}
                      >
                        {row.targetRef}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <Pagination
            currentPage={page}
            totalItems={total}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        </div>
      </div>
    </>
  );
}
