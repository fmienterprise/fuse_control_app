'use client';

import React from 'react';
import Link from 'next/link';
import { ShippingShipment } from '@/lib/shipping/types';
import { Modal } from '@/components/ui/Modal';

interface NewShipmentModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated?: (newShipment: ShippingShipment) => void;
}

export const NewShipmentModal: React.FC<NewShipmentModalProps> = ({
  isOpen,
  onClose,
}) => {
  if (!isOpen) return null;

  return (
    <Modal
      title="Emisión y registro de guías en Ventas"
      size="md"
      onClose={onClose}
      data-testid="new-shipment-modal"
    >
      <div className="space-y-4 text-xs text-op-text">
        <p className="leading-relaxed">
          Para mantener una sola fuente de verdad, las guías no se crean en memoria desde esta
          vista. Toda emisión o registro manual de guía se realiza sobre el pedido real en{' '}
          <strong>Registro de Ventas</strong> (<code>/sales</code> y <code>/sales/view</code>).
        </p>
        <div className="pt-2 border-t border-op-border flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded border border-op-border text-xs font-semibold hover:bg-neutral-100"
          >
            Cerrar
          </button>
          <Link
            href="/sales"
            className="px-3.5 py-1.5 rounded bg-[#072C2C] text-white text-xs font-semibold hover:bg-[#004d4d] transition"
          >
            Ir a Registro de Ventas
          </Link>
        </div>
      </div>
    </Modal>
  );
};
