'use client';

import React, { useState } from 'react';
import type { ShalomRouteBoxFit } from '@/lib/shipping/types';

/**
 * T26 — Aviso de BULTO del equipo («Seguimiento del envío» / ficha de envío).
 *
 * Regla del usuario: EL SISTEMA SABE HASTA QUÉ PAQUETE PUEDE MANDAR EL EQUIPO
 * DE SAMIR Y DEBE ADVERTIRLE CUANDO ESA MEDIDA NO SE PUEDE… ESTO LO TIENE QUE
 * DECIDIR EL EQUIPO.
 *
 * · `sendable:true`  → línea tranquila «Bulto: Caja M (20×25×15 cm / 0.8 kg) —
 *   la ruta lo admite» + el máximo que la ruta admite, en tono sutil.
 * · `sendable:false` → bloque VISIBLE `role="alert"` con el `verdict` de la API
 *   VERBATIM, el `message` (categoría máxima) y las tres decisiones del equipo
 *   como botones de TEXTO inertes: jamás cambian agencia ni courier ni envían
 *   nada. «Registrar guía manual» solo abre el diálogo ya existente del panel
 *   (su confirmación sigue siendo del equipo).
 * · Sin datos reales → «Bulto: pendiente» (o nada): NUNCA una medida inventada.
 *
 * UI en español llano («Bulto», «Caja M», «La ruta admite hasta…»): aquí no
 * aparece jerga de la API (boxFit / sendable / verdict).
 */

const num = (n: number): string => String(Math.round(Number(n) * 100) / 100);

/** «20×25×15 cm / 0.8 kg» — el mismo orden de la API (ancho × alto × largo). */
const boxDims = (box: { width: number; height: number; length: number; weight: number }): string =>
  `${num(box.width)}×${num(box.height)}×${num(box.length)} cm / ${num(box.weight)} kg`;

export interface BoxFitNoticeProps {
  /** Aviso de ruta del envío (null = sin datos reales para esta ruta). */
  boxFit?: ShalomRouteBoxFit | null;
  /** Tier cotizada («Caja M») del envío, si la hubo. */
  packageTier?: string | null;
  /** Abre el diálogo «Registrar guía manual» ya existente (opcional). */
  onManualRegister?: () => void;
}

export const BoxFitNotice: React.FC<BoxFitNoticeProps> = ({
  boxFit,
  packageTier,
  onManualRegister,
}) => {
  const [decision, setDecision] = useState<string | null>(null);

  // Estado vacío honesto: sin un veredicto real no se pinta ninguna medida.
  if (!boxFit || typeof boxFit.sendable !== 'boolean') {
    return (
      <p data-testid="boxfit-pending" className="mt-3 text-[12px] text-op-muted">
        {packageTier ? `Bulto: ${packageTier} — pendiente` : 'Bulto: pendiente'}
      </p>
    );
  }

  if (boxFit.sendable) {
    // Etiqueta en español llano: la tier cotizada o, si no la hubo, la medida
    // POR DEFECTO que declara la propia API (nunca una etiqueta inventada).
    const label = boxFit.box.tier || 'medida por defecto';
    return (
      <div className="mt-3" data-testid="boxfit-ok">
        <p data-testid="boxfit-line" className="text-[13px] text-op-text">
          {`Bulto: ${label} (${boxDims(boxFit.box)}) — la ruta lo admite`}
        </p>
        {boxFit.message ? (
          <p data-testid="boxfit-message" className="mt-1 text-[11px] text-op-muted">
            {boxFit.message}
          </p>
        ) : null}
      </div>
    );
  }

  const chipCls =
    'rounded underline underline-offset-2 decoration-[#F59E0B] hover:decoration-2 text-[11px] font-bold text-[#92400E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B]';

  return (
    <div
      role="alert"
      data-testid="boxfit-warning"
      className="mt-3 rounded-lg border-2 border-[#F59E0B] bg-[#FEF3C7] p-3"
    >
      <p className="text-[10px] font-bold uppercase tracking-wider text-[#92400E]">
        Esta medida no se puede enviar por esta ruta
      </p>
      <p data-testid="boxfit-verdict" className="mt-1.5 text-[13px] font-semibold text-[#92400E]">
        {boxFit.verdict ?? 'Este bulto no entra en ninguna categoría que admita esta ruta.'}
      </p>
      {boxFit.message ? (
        <p data-testid="boxfit-message" className="mt-1.5 text-[12px] text-[#92400E]">
          {boxFit.message}
        </p>
      ) : null}

      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="text-[11px] font-bold text-[#92400E]">Decisión del equipo:</span>
        <button
          type="button"
          data-testid="boxfit-decision-sucursal"
          className={chipCls}
          onClick={() => setDecision('Otra sucursal')}
        >
          Otra sucursal
        </button>
        <button
          type="button"
          data-testid="boxfit-decision-courier"
          className={chipCls}
          onClick={() => setDecision('Otra courier')}
        >
          Otra courier
        </button>
        <button
          type="button"
          data-testid="boxfit-decision-manual"
          className={chipCls}
          onClick={() => {
            if (onManualRegister) {
              onManualRegister();
              return;
            }
            setDecision('Registrar guía manual');
          }}
        >
          Registrar guía manual
        </button>
      </div>

      {decision ? (
        <p data-testid="boxfit-decision-info" className="mt-2 text-[12px] text-[#92400E]">
          {`Decisión del equipo: ${decision}. FUSE no cambia la agencia ni la courier por su cuenta.`}
        </p>
      ) : null}
    </div>
  );
};

export default BoxFitNotice;
