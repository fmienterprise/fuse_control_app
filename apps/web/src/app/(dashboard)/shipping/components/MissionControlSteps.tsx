'use client';

import React from 'react';
import Link from 'next/link';
import { ShippingShipment } from '@/lib/shipping/types';

interface MissionControlStepsProps {
  shipment: ShippingShipment;
  currentStep: number;
  onAdvanceStep?: (step: number) => void;
  onHoldFraud?: (shipmentId: string) => void;
  onReleaseFraud?: (shipmentId: string) => void;
  onArchive?: (shipmentId: string) => void;
}

export const MissionControlSteps: React.FC<MissionControlStepsProps> = ({
  shipment,
}) => {
  return (
    <div className="bg-white border border-op-border rounded-lg p-5 shadow-xs space-y-3 text-xs">
      <div className="flex items-center justify-between border-b border-op-border pb-2.5">
        <div>
          <h2 className="text-sm font-bold text-op-teal">
            Flujo operativo de envío unificado en Ventas
          </h2>
          <p className="text-xs text-op-muted mt-0.5">
            Pedido: <strong className="font-mono text-op-text">{shipment.orderNumber || '—'}</strong>
          </p>
        </div>
        <Link
          href="/sales"
          className="px-3 py-1.5 rounded-md bg-[#072C2C] text-white text-xs font-semibold hover:bg-[#004d4d] transition"
        >
          Ir a Registro de Ventas
        </Link>
      </div>

      <p className="text-op-text leading-relaxed">
        La cotización, emisión de guía, impresión de rótulo y seguimiento del envío se gestionan
        directamente en <strong>Registro de Ventas</strong> (<code>/sales</code>) y en el detalle
        del pedido (<code>/sales/view</code>), como única fuente de verdad.
      </p>
    </div>
  );
};
