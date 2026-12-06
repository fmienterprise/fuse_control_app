'use client';

import React from 'react';
import Link from 'next/link';
import { Topbar } from '@/components/layout/topbar';
import { Button } from '@/components/ui/button';
import { Receipt, ArrowRight } from 'lucide-react';

export default function ShippingPage() {
  return (
    <>
      <Topbar
        title="Gestión de Envíos"
        subtitle="Flujo operativo unificado en Registro de Ventas"
      >
        <Link href="/sales">
          <Button variant="primary" size="sm" className="bg-[#072C2C] hover:bg-[#004d4d] text-white font-semibold">
            <Receipt className="w-3.5 h-3.5" />
            <span>Ir a Registro de Ventas</span>
          </Button>
        </Link>
      </Topbar>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-2xl mx-auto bg-white border border-op-border rounded-lg p-8 shadow-2xs space-y-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-[#072C2C] text-white flex items-center justify-center shrink-0">
              <Receipt className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-op-text">
                El flujo operativo de envíos vive en Ventas
              </h2>
              <p className="text-xs text-op-muted">
                Una sola fuente de verdad para pedidos, guías y entregas
              </p>
            </div>
          </div>

          <p className="text-sm text-op-text leading-relaxed">
            Para mantener una sola fuente de verdad y evitar datos duplicados, toda la operación de
            despachos y recojos en tienda se realiza directamente desde{' '}
            <strong>Registro de Ventas</strong> (<code>/sales</code>) y en la ficha de detalle de
            cada pedido (<code>/sales/view</code>).
          </p>

          <p className="text-xs text-op-muted leading-relaxed">
            Desde el detalle de cada venta puedes revisar la modalidad del pedido, cotizar con el
            operador logístico, emitir o registrar la guía real, descargar el rótulo e inspeccionar
            el seguimiento real del envío.
          </p>

          <div className="pt-2">
            <Link href="/sales">
              <Button variant="primary" size="default" className="bg-[#072C2C] hover:bg-[#004d4d] text-white font-semibold">
                <span>Abrir Registro de Ventas</span>
                <ArrowRight className="w-4 h-4" />
              </Button>
            </Link>
          </div>
        </div>
      </div>
    </>
  );
}
