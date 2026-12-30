'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { AuthUser, UserRole } from '@fuse/shared-types';
import { getNavForRole } from '@/config/navigation.config';
import {
  LayoutDashboard,
  Receipt,
  AlertTriangle,
  Boxes,
  Tags,
  Clock,
  Truck,
  Server,
  FileText,
  LogOut,
  BarChart3,
  X,
  ChevronsLeft,
  ChevronsRight,
} from 'lucide-react';

interface SidebarProps {
  user: AuthUser;
  onClose?: () => void;
}

const COLLAPSE_STORAGE_KEY = 'fuse.sidebar.collapsed';

const ROLE_LABELS: Record<string, string> = {
  [UserRole.OWNER]: 'Dirección',
  [UserRole.SUPER_ADMIN]: 'Administrador del Sistema',
  [UserRole.CATALOG]: 'Gestión de Catálogo',
  [UserRole.OPERATOR]: 'Operador de Almacén',
};

const iconMap: Record<string, React.ReactNode> = {
  LayoutDashboard: <LayoutDashboard className="w-4 h-4 text-emerald-600" />,
  BarChart3: <BarChart3 className="w-4 h-4 text-purple-600" />,
  Receipt: <Receipt className="w-4 h-4 text-neutral-500" />,
  AlertTriangle: <AlertTriangle className="w-4 h-4 text-amber-600" />,
  Boxes: <Boxes className="w-4 h-4 text-neutral-500" />,
  Tags: <Tags className="w-4 h-4 text-neutral-500" />,
  Clock: <Clock className="w-4 h-4 text-purple-600" />,
  Truck: <Truck className="w-4 h-4 text-neutral-500" />,
  Server: <Server className="w-4 h-4 text-[#072C2C]" />,
  FileText: <FileText className="w-4 h-4 text-[#072C2C]" />,
};

export function Sidebar({ user, onClose }: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const sections = getNavForRole(user.role || UserRole.OPERATOR);
  const [pendingReviewsCount, setPendingReviewsCount] = useState<number>(0);
  // The mobile drawer (rendered with `onClose`) has no collapse control; only
  // the static desktop sidebar can collapse to an icon-only rail.
  const isMobileDrawer = Boolean(onClose);
  const [collapsed, setCollapsed] = useState(false);
  const isRail = collapsed && !isMobileDrawer;
  const sidebarId = isMobileDrawer ? 'app-sidebar-mobile' : 'app-sidebar';

  // Read the persisted preference after mount so SSR and the first client render
  // match (no hydration mismatch). Default is expanded.
  useEffect(() => {
    if (isMobileDrawer) return;
    try {
      setCollapsed(window.localStorage.getItem(COLLAPSE_STORAGE_KEY) === 'true');
    } catch {
      // localStorage can be unavailable (private mode, blocked storage).
    }
  }, [isMobileDrawer]);

  const toggleCollapsed = () => {
    setCollapsed((previous) => {
      const next = !previous;
      try {
        window.localStorage.setItem(COLLAPSE_STORAGE_KEY, String(next));
      } catch {
        // Persistence is best-effort; the toggle still works for this session.
      }
      return next;
    });
  };

  // T42 — badge de validación con conteo LIGERO: antes descargaba la cola
  // completa en cada navegación solo para leer `data.length`; ahora pide
  // `GET /api/sales/review-queue/count` → `{count}`. Flag `cancelled` (R2.21)
  // para que una respuesta tardía no aplique estados tras navegar/desmontar.
  useEffect(() => {
    let cancelled = false;

    fetch('/api/sales/review-queue/count', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data && typeof data.count === 'number') {
          setPendingReviewsCount(data.count);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [pathname]);

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } finally {
      onClose?.();
      router.push('/sign-in');
    }
  };

  const roleLabel = ROLE_LABELS[user.role] || 'Operador de Almacén';

  return (
    <aside
      id={sidebarId}
      aria-label="Navegación principal"
      data-collapsed={isRail ? 'true' : 'false'}
      className={`w-full ${
        isRail ? 'md:w-[4.5rem]' : 'md:w-64'
      } bg-white border-r border-op-border flex flex-col flex-shrink-0 select-none h-full transition-[width] duration-200 ease-out`}
    >
      {/* Brand box + collapse toggle */}
      <div
        className={`p-3 border-b border-op-border flex items-center ${
          isRail ? 'md:flex-col md:gap-2' : 'justify-between gap-2'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 shrink-0 rounded-lg bg-black text-white flex items-center justify-center font-black text-sm shadow-sm tracking-tighter">
            FC
          </div>
          {!isRail && (
            <div className="leading-tight truncate">
              <h1 className="font-bold text-sm text-op-text truncate">FUSE APPAREL</h1>
              <p className="text-[11px] text-op-muted truncate">Control de Operaciones</p>
            </div>
          )}
        </div>

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="md:hidden min-h-[44px] min-w-[44px] -mr-2 p-2 rounded-lg text-neutral-500 hover:text-black hover:bg-neutral-100 flex items-center justify-center"
            aria-label="Cerrar navegación"
          >
            <X className="w-5 h-5" />
          </button>
        )}

        {!isMobileDrawer && (
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label={collapsed ? 'Expandir barra lateral' : 'Colapsar barra lateral'}
            aria-expanded={!collapsed}
            aria-controls={sidebarId}
            title={collapsed ? 'Expandir barra lateral' : 'Colapsar barra lateral'}
            className="min-h-[40px] min-w-[40px] p-2 rounded-lg text-neutral-500 hover:text-black hover:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-400 flex items-center justify-center transition"
          >
            {collapsed ? <ChevronsRight className="w-4 h-4" /> : <ChevronsLeft className="w-4 h-4" />}
          </button>
        )}
      </div>

      {/* Almacén activo */}
      <div
        className={`py-2.5 bg-neutral-50 border-b border-op-border flex items-center text-xs ${
          isRail ? 'md:justify-center md:px-2' : 'justify-between px-4'
        }`}
      >
        <div className="flex items-center gap-2 text-neutral-700 min-w-0">
          <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" aria-hidden="true"></span>
          <span className={isRail ? 'sr-only' : 'font-semibold truncate'}>Almacén Lima Norte</span>
        </div>
        {!isRail && (
          <span className="text-[10px] text-neutral-500 font-medium bg-neutral-200/60 px-1.5 py-0.5 rounded">
            Principal
          </span>
        )}
      </div>

      {/* Navegación limpia sin badges falsos */}
      <nav aria-label="Secciones" className="flex-1 overflow-y-auto px-3 py-3 space-y-4 text-xs">
        {sections.map((section) => (
          <div key={section.title}>
            <span
              className={
                isRail
                  ? 'sr-only'
                  : 'px-2 text-[10px] font-bold text-neutral-400 uppercase tracking-wider block mb-1'
              }
            >
              {section.title}
            </span>
            <ul className="space-y-1">
              {section.items.map((item) => {
                const isActive = pathname === item.href;
                const showPendingBadge = item.dynamicBadgeKey === 'reviewPending' && pendingReviewsCount > 0;
                const badgeLabel = `${item.title} (${pendingReviewsCount} pendientes de validación)`;

                return (
                  <li key={item.id}>
                    <Link
                      href={item.href}
                      onClick={() => onClose?.()}
                      title={isRail ? item.title : undefined}
                      aria-label={isRail ? (showPendingBadge ? badgeLabel : item.title) : undefined}
                      className={`flex items-center min-h-[40px] ${
                        isRail ? 'justify-center px-0 py-2.5 md:min-h-[40px]' : 'justify-between px-2.5 py-2.5 md:min-h-0 md:py-2'
                      } rounded-md font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-400 ${
                        isActive
                          ? 'bg-neutral-100 text-black font-semibold shadow-2xs'
                          : 'text-neutral-700 hover:bg-neutral-50 hover:text-black'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <span className="relative flex items-center justify-center shrink-0">
                          {iconMap[item.icon] || <LayoutDashboard className="w-4 h-4 text-neutral-400" />}
                          {isRail && showPendingBadge && (
                            <span
                              className="absolute -top-1.5 -right-1.5 min-w-[16px] h-4 px-1 bg-amber-500 text-white font-bold rounded-full text-[9px] font-mono flex items-center justify-center"
                              aria-hidden="true"
                            >
                              {pendingReviewsCount}
                            </span>
                          )}
                        </span>
                        {!isRail && <span className="text-sm md:text-xs truncate">{item.title}</span>}
                      </span>

                      {/* Badge dinámico real: solo aparece si hay órdenes pendientes reales en la base de datos */}
                      {!isRail && showPendingBadge && (
                        <span className="bg-amber-100 text-amber-900 font-bold px-2 py-0.5 rounded text-[10px] font-mono">
                          {pendingReviewsCount}
                        </span>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* Perfil de usuario */}
      <div
        className={`p-3 border-t border-op-border bg-neutral-50 flex items-center ${
          isRail ? 'md:flex-col md:gap-1 md:px-2' : 'justify-between'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="w-9 h-9 shrink-0 rounded-full bg-neutral-900 text-white flex items-center justify-center font-bold text-xs"
            title={isRail ? `${user.fullName} · ${roleLabel}` : undefined}
          >
            {user.role}
          </div>
          {!isRail && (
            <div className="min-w-0 truncate">
              <p className="text-xs font-semibold text-op-text truncate">{user.fullName}</p>
              <p className="text-[10px] text-op-muted truncate font-mono">{roleLabel}</p>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={handleLogout}
          className="text-neutral-400 hover:text-red-600 p-2 min-h-[44px] min-w-[44px] rounded-lg hover:bg-neutral-200 transition flex items-center justify-center"
          title="Cerrar sesión"
          aria-label="Cerrar sesión"
        >
          <LogOut className="w-4 h-4" />
        </button>
      </div>
    </aside>
  );
}
