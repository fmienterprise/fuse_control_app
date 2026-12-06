'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LayoutDashboard, Receipt, Boxes, Tags, Menu } from 'lucide-react';
import { useMobileNav } from './mobile-nav-context';

export function BottomNav() {
  const pathname = usePathname();
  const { toggle, isOpen } = useMobileNav();

  const items = [
    {
      title: 'Panel',
      href: '/overview',
      icon: <LayoutDashboard className="w-5 h-5" />,
      active: pathname === '/overview',
    },
    {
      title: 'Ventas',
      href: '/sales',
      icon: <Receipt className="w-5 h-5" />,
      active: pathname.startsWith('/sales'),
    },
    {
      title: 'Stock',
      href: '/inventory',
      icon: <Boxes className="w-5 h-5" />,
      active: pathname.startsWith('/inventory'),
    },
    {
      title: 'Mapeos',
      href: '/mappings',
      icon: <Tags className="w-5 h-5" />,
      active: pathname.startsWith('/mappings'),
    },
  ];

  return (
    <nav
      aria-label="Navegación móvil inferior"
      className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-white border-t border-op-border shadow-[0_-2px_10px_rgba(0,0,0,0.05)] safe-area-bottom"
    >
      <div className="flex items-center justify-around h-16 px-1 max-w-md mx-auto">
        {items.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className={`flex flex-col items-center justify-center flex-1 h-full min-h-[44px] px-1 transition-colors rounded-lg ${
              item.active
                ? 'text-[#072C2C] font-bold'
                : 'text-neutral-500 hover:text-neutral-800'
            }`}
          >
            <div className={`p-1 rounded-md ${item.active ? 'bg-neutral-100 text-[#072C2C]' : ''}`}>
              {item.icon}
            </div>
            <span className="text-[10px] mt-0.5 tracking-tight">{item.title}</span>
          </Link>
        ))}

        <button
          type="button"
          onClick={toggle}
          aria-label={isOpen ? 'Cerrar menú' : 'Abrir menú completo'}
          aria-expanded={isOpen}
          className={`flex flex-col items-center justify-center flex-1 h-full min-h-[44px] px-1 transition-colors rounded-lg ${
            isOpen ? 'text-[#072C2C] font-bold' : 'text-neutral-500 hover:text-neutral-800'
          }`}
        >
          <div className={`p-1 rounded-md ${isOpen ? 'bg-neutral-100 text-[#072C2C]' : ''}`}>
            <Menu className="w-5 h-5" />
          </div>
          <span className="text-[10px] mt-0.5 tracking-tight">Más</span>
        </button>
      </div>
    </nav>
  );
}
