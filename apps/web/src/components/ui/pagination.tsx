'use client';

import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

interface PaginationProps {
  currentPage: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
}

export function Pagination({
  currentPage,
  totalItems,
  pageSize,
  onPageChange,
  onPageSizeChange,
}: PaginationProps) {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const startItem = totalItems === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const endItem = Math.min(currentPage * pageSize, totalItems);

  if (totalItems === 0) {
    return null;
  }

  return (
    <div className="p-3 border-t border-neutral-200 bg-white flex flex-col sm:flex-row items-center justify-between text-xs text-neutral-600 select-none gap-3">
      <div className="flex items-center justify-between w-full sm:w-auto gap-3 text-xs">
        <span>
          <span className="hidden sm:inline">Mostrando </span>
          <strong className="text-neutral-900 num-tabular">{startItem}</strong>-
          <strong className="text-neutral-900 num-tabular">{endItem}</strong> de{' '}
          <strong className="text-neutral-900 num-tabular">{totalItems}</strong>
          <span className="hidden sm:inline"> registros</span>
        </span>

        {onPageSizeChange && (
          <div className="flex items-center gap-1.5 text-xs text-neutral-500 ml-auto sm:ml-0">
            <span className="hidden sm:inline">Mostrar:</span>
            <select
              value={pageSize}
              onChange={(e) => {
                onPageSizeChange(Number(e.target.value));
                onPageChange(1);
              }}
              className="bg-neutral-50 border border-neutral-300 rounded px-2 py-1 min-h-[36px] sm:min-h-0 text-xs font-medium text-neutral-900 outline-none"
            >
              <option value={10}>10 / pág</option>
              <option value={25}>25 / pág</option>
              <option value={50}>50 / pág</option>
            </select>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between sm:justify-end w-full sm:w-auto gap-2">
        <span className="font-mono text-neutral-500 mr-2 text-[11px]">
          Pág <strong className="text-neutral-900">{currentPage}</strong> de{' '}
          <strong className="text-neutral-900">{totalPages}</strong>
        </span>

        <div className="flex items-center gap-1">
          <button
            onClick={() => onPageChange(currentPage - 1)}
            disabled={currentPage <= 1}
            className="min-h-[44px] min-w-[44px] p-2 rounded-lg border border-neutral-300 bg-white hover:bg-neutral-50 text-neutral-700 disabled:opacity-30 disabled:pointer-events-none transition flex items-center justify-center shadow-2xs"
            title="Página anterior"
            aria-label="Página anterior"
          >
            <ChevronLeft className="w-5 h-5 sm:w-4 sm:h-4" />
          </button>

          <button
            onClick={() => onPageChange(currentPage + 1)}
            disabled={currentPage >= totalPages}
            className="min-h-[44px] min-w-[44px] p-2 rounded-lg border border-neutral-300 bg-white hover:bg-neutral-50 text-neutral-700 disabled:opacity-30 disabled:pointer-events-none transition flex items-center justify-center shadow-2xs"
            title="Página siguiente"
            aria-label="Página siguiente"
          >
            <ChevronRight className="w-5 h-5 sm:w-4 sm:h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
