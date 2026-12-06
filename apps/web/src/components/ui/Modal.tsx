'use client';

import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

/**
 * Modal base de FUSE Control — UNA sola implementación para todos los
 * diálogos de la app (feedback del usuario: «debería haber solo un componente
 * modal para todos los casos»).
 *
 * Contrato (design/system.md):
 *  - Diálogo centrado y fijo sobre el backdrop, `z-[1000]` (por encima de los
 *    paneles de Leaflet, que usan z-index 400–800).
 *  - Escape cierra; el foco entra al abrir y vuelve al disparador (onClose).
 *  - NUNCA desborde horizontal: ancho máximo por `size` + `max-h-[85vh]` con
 *    scroll interno (`overflow-y-auto`) en el contenido; el contenido se
 *    recorta en X (`overflow-x-hidden`) para que el documento no tenga
 *    scrollbar horizontal.
 *  - Pie fijo DENTRO del diálogo (`footer`, siempre visible): el contenido
 *    scrollea, el pie no.
 *  - `rounded-xl` + `shadow-2xl` (patrón de modales del design system).
 */
export type ModalSize = 'sm' | 'md' | 'lg' | 'xl';

export interface ModalProps {
  /** Título del diálogo (se usa como accessible name via aria-labelledby). */
  title: React.ReactNode;
  /** Línea secundaria bajo el título. */
  subtitle?: React.ReactNode;
  /** Acciones a la derecha de la cabecera (p. ej. «Descargar PDF»). */
  headerActions?: React.ReactNode;
  /** Pie fijo dentro del diálogo (siempre visible mientras hay scroll). */
  footer?: React.ReactNode;
  /** Ancho máximo del diálogo. */
  size?: ModalSize;
  /** Cierra el diálogo (Escape, backdrop y botón ✕). */
  onClose: () => void;
  /** Contenido con scroll interno (nunca desborda el ancho). */
  children?: React.ReactNode;
  /** Clases extra para el ÁREA de contenido (p. ej. tinte de variante). */
  contentClassName?: string;
  /** Clases extra para el panel (p. ej. borde de variante). */
  className?: string;
  /** data-testid del panel del diálogo. */
  'data-testid'?: string;
  /** id del elemento título (para aria-labelledby); tiene default. */
  labelledById?: string;
  /** accessible name del botón de cierre. */
  closeLabel?: string;
}

const SIZE_CLASSES: Record<ModalSize, string> = {
  sm: 'max-w-md',
  md: 'max-w-xl',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
};

export const Modal: React.FC<ModalProps> = ({
  title,
  subtitle,
  headerActions,
  footer,
  size = 'md',
  onClose,
  children,
  contentClassName = '',
  className = '',
  'data-testid': testId,
  labelledById = 'modal-title',
  closeLabel = 'Cerrar',
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  // El foco entra al diálogo al abrir; Escape lo cierra (mismo contrato que
  // tenía cada modal a mano — ahora vive SOLO aquí).
  useEffect(() => {
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="fixed inset-0 z-[1000] flex items-center justify-center p-2 sm:p-4">
      <div
        className="fixed inset-0 bg-neutral-900/60 backdrop-blur-xs transition-opacity"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledById}
        data-testid={testId}
        className={`relative w-full ${SIZE_CLASSES[size]} max-h-[92vh] sm:max-h-[85vh] flex flex-col overflow-hidden rounded-xl shadow-2xl bg-white border border-op-border outline-none animate-in fade-in zoom-in-95 duration-200 ${className}`}
      >
        <header className="flex items-start justify-between gap-3 px-4 py-3 sm:px-5 sm:py-4 bg-[#072C2C] text-white shrink-0">
          <div className="min-w-0">
            <h2 id={labelledById} className="text-[14px] sm:text-[15px] font-semibold break-words">
              {title}
            </h2>
            {subtitle ? (
              <p className="text-[11px] sm:text-[12px] text-white/70 mt-0.5 break-words">{subtitle}</p>
            ) : null}
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {headerActions}
            <button
              type="button"
              onClick={onClose}
              aria-label={closeLabel}
              className="min-h-[44px] min-w-[44px] -mr-1 sm:mr-0 sm:w-8 sm:h-8 rounded-lg bg-white/10 hover:bg-white/20 text-neutral-200 hover:text-white flex items-center justify-center transition cursor-pointer"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Contenido: scroll interno vertical; en X se recorta NUNCA desborda */}
        <div className={`flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-3.5 sm:p-5 ${contentClassName}`}>
          {children}
        </div>

        {footer ? (
          <footer className="shrink-0 border-t border-op-border bg-neutral-50 px-4 py-3 sm:px-5 sm:py-4 flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2">
            {footer}
          </footer>
        ) : null}
      </div>
    </div>
  );
};

export default Modal;
