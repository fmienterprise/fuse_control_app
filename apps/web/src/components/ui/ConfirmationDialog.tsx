'use client';

import React from 'react';
import { AlertCircle, CheckCircle, AlertTriangle, Info } from 'lucide-react';
import { Modal } from './Modal';

type DialogVariant = 'danger' | 'warning' | 'info' | 'success' | 'primary';

interface ConfirmationDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  /** Mensaje de consecuencia: texto plano o con <strong> para guía/PIN/montos. */
  message: React.ReactNode;
  variant?: DialogVariant;
  confirmText?: string;
  cancelText?: string;
  isLoading?: boolean;
  showCheckbox?: boolean;
  checkboxLabel?: string;
  checkboxChecked?: boolean;
  onCheckboxChange?: (checked: boolean) => void;
  /** Contenido extra entre el mensaje y el pie (T15: campo de nombre, etc.). */
  children?: React.ReactNode;
  /** Bloquea el confirmar sin usar isLoading (T15: nombre vacío, etc.). */
  confirmDisabled?: boolean;
}

const variantConfig: Record<DialogVariant, { icon: React.ReactNode; bg: string; border: string; text: string; btnBg: string; btnHover: string }> = {
  danger: {
    icon: <AlertTriangle className="w-6 h-6 text-red-600" />,
    bg: 'bg-red-50',
    border: 'border-red-200',
    text: 'text-red-900',
    btnBg: 'bg-red-600',
    btnHover: 'hover:bg-red-700',
  },
  warning: {
    icon: <AlertCircle className="w-6 h-6 text-amber-600" />,
    bg: 'bg-amber-50',
    border: 'border-amber-200',
    text: 'text-amber-900',
    btnBg: 'bg-amber-600',
    btnHover: 'hover:bg-amber-700',
  },
  info: {
    icon: <Info className="w-6 h-6 text-blue-600" />,
    bg: 'bg-blue-50',
    border: 'border-blue-200',
    text: 'text-blue-900',
    btnBg: 'bg-blue-600',
    btnHover: 'hover:bg-blue-700',
  },
  success: {
    icon: <CheckCircle className="w-6 h-6 text-emerald-600" />,
    bg: 'bg-emerald-50',
    border: 'border-emerald-200',
    text: 'text-emerald-900',
    // Éxito FUSE (design/system.md): botón de confirmar #16A34A
    btnBg: 'bg-[#16A34A]',
    btnHover: 'hover:bg-[#15803D]',
  },
  // Primario FUSE (design/system.md): botón de confirmar #072C2C
  primary: {
    icon: <Info className="w-6 h-6 text-[#072C2C]" />,
    bg: 'bg-white',
    border: 'border-neutral-200',
    text: 'text-neutral-900',
    btnBg: 'bg-[#072C2C]',
    btnHover: 'hover:bg-[#0A3A3A]',
  },
};

/**
 * Diálogo de confirmación reutilizable (danger/warning/info/success/primary).
 *
 * T15 — re-implementado SOBRE el Modal base (components/ui/Modal.tsx): conserva
 * su API pública completa (variant, checkbox, isLoading, children,
 * confirmDisabled…) para que todos los llamadores actuales sigan funcionando
 * igual, pero el shell (centrado, z-[1000], Escape, foco, sin desbordes,
 * pie fijo) vive en un solo lugar.
 */
export const ConfirmationDialog: React.FC<ConfirmationDialogProps> = ({
  isOpen,
  onClose,
  onConfirm,
  title,
  message,
  variant = 'primary',
  confirmText = 'Confirmar',
  cancelText = 'Cancelar',
  isLoading = false,
  showCheckbox = false,
  checkboxLabel,
  checkboxChecked = false,
  onCheckboxChange,
  children,
  confirmDisabled = false,
}) => {
  if (!isOpen) return null;

  // Ensure checkboxChecked is strictly boolean for disabled logic
  const isCheckboxChecked: boolean = Boolean(checkboxChecked);
  // Compute disabled state separately to avoid TypeScript inference issues
  const isConfirmDisabled: boolean =
    isLoading ||
    Boolean(confirmDisabled) ||
    (showCheckbox && Boolean(checkboxLabel) && isCheckboxChecked !== true);

  const { icon, bg, border, text, btnBg, btnHover } = variantConfig[variant];

  return (
    <Modal
      title={title}
      size="sm"
      onClose={onClose}
      className={`border ${border}`}
      contentClassName={bg}
    >
      <div className="flex items-start gap-3">
        <div className="flex-shrink-0 mt-0.5">{icon}</div>
        <div className="flex-1 min-w-0">
          <p className={`text-sm ${text.replace('900', '700')}`}>{message}</p>
        </div>
      </div>

      {showCheckbox && checkboxLabel && (
        <div className="mt-4">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={isCheckboxChecked}
              onChange={(e) => onCheckboxChange?.(e.target.checked)}
              className="w-4 h-4 rounded border-neutral-300 text-[#072C2C] focus:ring-2 focus:ring-[#072C2C] focus:ring-offset-2"
            />
            <span className="text-sm text-neutral-700">{checkboxLabel}</span>
          </label>
        </div>
      )}

      {children ? <div className="mt-4">{children}</div> : null}

      <div className="mt-4 flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2">
        <button
          onClick={onClose}
          disabled={isLoading}
          className="w-full sm:w-auto min-h-[44px] px-4 py-2 text-sm font-semibold text-neutral-700 bg-white border border-neutral-300 rounded-lg hover:bg-neutral-50 transition disabled:opacity-50 flex items-center justify-center cursor-pointer"
        >
          {cancelText}
        </button>
        <button
          onClick={onConfirm}
          disabled={isConfirmDisabled}
          className={`w-full sm:w-auto min-h-[44px] px-4 py-2 text-sm font-semibold text-white rounded-lg transition disabled:opacity-50 flex items-center justify-center cursor-pointer ${btnBg} ${btnHover}`}
        >
          {isLoading ? (
            <span className="flex items-center gap-2">
              <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path></svg>
              Procesando...
            </span>
          ) : (
            confirmText
          )}
        </button>
      </div>
    </Modal>
  );
};

export default ConfirmationDialog;
