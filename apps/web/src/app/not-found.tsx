'use client';

import { Home, RotateCcw } from 'lucide-react';
import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 text-center px-4">
      <h1 className="text-6xl font-bold text-op-text">404</h1>
      <p className="text-xl text-op-muted">Página no encontrada</p>
      <p className="text-op-muted max-w-md">
        La página que buscas no existe o ha sido movida.
      </p>
      <div className="flex gap-3 mt-4">
        <Link
          href="/overview"
          className="h-10 px-5 rounded-lg bg-[#072C2C] text-white font-semibold hover:bg-[#0a3a3a] transition-colors"
        >
          <Home className="mr-2 h-4 w-4" />
          Volver al inicio
        </Link>
        <Link
          href="/sales"
          className="h-10 px-5 rounded-lg border border-op-border bg-white text-op-text font-semibold hover:bg-op-bg transition-colors"
        >
          <RotateCcw className="mr-2 h-4 w-4" />
          Ir a Ventas
        </Link>
      </div>
    </div>
  );
}