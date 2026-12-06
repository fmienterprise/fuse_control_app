'use client';

import React from 'react';
import { Menu } from 'lucide-react';
import { useMobileNav } from './mobile-nav-context';

interface TopbarProps {
  title?: string;
  subtitle?: string;
  children?: React.ReactNode;
}

export function Topbar({ title, subtitle, children }: TopbarProps) {
  const { toggle } = useMobileNav();

  return (
    <header className="h-14 bg-white border-b border-op-border px-3 sm:px-6 flex items-center justify-between flex-shrink-0 z-10 gap-2">
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        {/* Hamburger Menu button on mobile */}
        <button
          type="button"
          onClick={toggle}
          aria-label="Abrir navegación principal"
          className="md:hidden min-h-[44px] min-w-[44px] -ml-1 p-2 rounded-lg text-neutral-600 hover:text-black hover:bg-neutral-100 flex items-center justify-center transition"
        >
          <Menu className="w-5 h-5" />
        </button>

        {/* FC Badge for mobile branding */}
        <div className="w-7 h-7 rounded-md bg-black text-white md:hidden flex items-center justify-center font-black text-xs shadow-xs tracking-tighter flex-shrink-0">
          FC
        </div>

        <div className="min-w-0 flex items-center gap-2">
          <nav className="flex items-center gap-1.5 sm:gap-2 text-xs text-neutral-500 font-medium truncate">
            <span className="hidden sm:inline text-neutral-400">FUSE Control</span>
            <span className="hidden sm:inline text-neutral-300">/</span>
            <span className="text-neutral-900 font-bold truncate text-sm sm:text-xs">
              {title || 'Panel'}
            </span>
          </nav>
          {subtitle && (
            <span className="hidden lg:inline text-xs text-neutral-400 truncate">
              · {subtitle}
            </span>
          )}
        </div>
      </div>

      {children && (
        <div className="flex items-center gap-1.5 sm:gap-3 flex-shrink-0">
          {children}
        </div>
      )}
    </header>
  );
}
