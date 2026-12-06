import React from 'react';

export interface ProblemDetailsProps {
  title: string;
  detail: string;
  code: string;
  traceId?: string;
  onRetry?: () => void;
  onCancel?: () => void;
}

export function ProblemDetailsBanner({
  title,
  detail,
  code,
  traceId,
  onRetry,
  onCancel,
}: ProblemDetailsProps) {
  return (
    <div className="bg-red-50 border border-red-200 rounded-lg p-4 space-y-3">
      <div className="flex items-start gap-3">
        <div className="w-6 h-6 rounded-full bg-red-600 text-white flex items-center justify-center flex-shrink-0 mt-0.5">
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-red-900">{title}</h3>
            <span className="bg-red-200 text-red-900 text-[10px] font-mono font-bold px-2 py-0.5 rounded">
              CODE: {code}
            </span>
          </div>
          <p className="text-xs text-red-700 mt-1">{detail}</p>
          {traceId && (
            <div className="mt-2 text-[11px] text-neutral-500 font-mono">
              traceId: <span className="text-neutral-800 font-bold">{traceId}</span>
            </div>
          )}
        </div>
      </div>

      {(onRetry || onCancel) && (
        <div className="flex items-center gap-3 pt-2 border-t border-red-200 justify-end">
          {onCancel && (
            <button
              onClick={onCancel}
              className="text-xs text-neutral-600 hover:text-black font-medium px-3 py-1.5"
            >
              Cerrar
            </button>
          )}
          {onRetry && (
            <button
              onClick={onRetry}
              className="bg-red-600 hover:bg-red-700 text-white font-medium text-xs px-3 py-1.5 rounded-md transition shadow-sm"
            >
              Reintentar Operación
            </button>
          )}
        </div>
      )}
    </div>
  );
}
