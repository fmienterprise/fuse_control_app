'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LayoutDashboard, Receipt, Boxes, Tags, Menu } from 'lucide-react';
import { UserRole } from '@fuse/shared-types';
import { useMobileNav } from './mobile-nav-context';

/**
 * A1 (L18) — el bottom nav pintaba /sales y /mappings a CATALOG (no miraba
 * el rol). Cada item declara los roles que la V1 le permite (navigation.config
 * con la corrección del hallazgo: /mappings sin CATALOG); el rol viene de
 * /api/auth/me (mismo endpoint que ya usa el layout). Hasta que la respuesta
 * llega —o si falla— no se pinta ningún item: jamás se muestra un acceso que
 * el rol no tenga.
 */
interface BottomNavItem {
  title: string;
  href: string;
  icon: React.ReactNode;
  roles: UserRole[];
  isActive: (pathname: string) => boolean;
}

const BOTTOM_NAV_ITEMS: BottomNavItem[] = [
  {
    title: 'Panel',
    href: '/overview',
    icon: <LayoutDashboard className="w-5 h-5" />,
    roles: [UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.OPERATOR, UserRole.CATALOG],
    isActive: (pathname) => pathname === '/overview',
  },
  {
    title: 'Ventas',
    href: '/sales',
    icon: <Receipt className="w-5 h-5" />,
    roles: [UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.OPERATOR],
    isActive: (pathname) => pathname.startsWith('/sales'),
  },
  {
    title: 'Stock',
    href: '/inventory',
    icon: <Boxes className="w-5 h-5" />,
    roles: [UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.OPERATOR, UserRole.CATALOG],
    isActive: (pathname) => pathname.startsWith('/inventory'),
  },
  {
    title: 'Mapeos',
    href: '/mappings',
    icon: <Tags className="w-5 h-5" />,
    // Hallazgo A1: /mappings NO se muestra a CATALOG en el nav inferior.
    roles: [UserRole.SUPER_ADMIN, UserRole.OWNER],
    isActive: (pathname) => pathname.startsWith('/mappings'),
  },
];

export function BottomNav() {
  const pathname = usePathname();
  const { toggle, isOpen } = useMobileNav();
  const [role, setRole] = useState<UserRole | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/me', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data?.user?.role) setRole(data.user.role);
      })
      .catch(() => {
        // Sin rol verificable no se muestran accesos (seguro por defecto).
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const items = BOTTOM_NAV_ITEMS.filter(
    (item) => role !== null && item.roles.includes(role),
  );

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
              item.isActive(pathname)
                ? 'text-[#072C2C] font-bold'
                : 'text-neutral-500 hover:text-neutral-800'
            }`}
          >
            <div className={`p-1 rounded-md ${item.isActive(pathname) ? 'bg-neutral-100 text-[#072C2C]' : ''}`}>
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
            isOpen
              ? 'text-[#072C2C] font-bold'
              : 'text-neutral-500 hover:text-neutral-800'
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
