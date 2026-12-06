import { UserRole } from '@fuse/shared-types';

export interface NavItem {
  id: string;
  title: string;
  href: string;
  icon: string;
  allowedRoles: UserRole[];
  dynamicBadgeKey?: 'reviewPending';
}

export interface NavSection {
  title: string;
  items: NavItem[];
}

export const NAVIGATION_CONFIG: NavSection[] = [
  {
    title: 'Operaciones',
    items: [
      {
        id: 'overview',
        title: 'Panel General',
        href: '/overview',
        icon: 'LayoutDashboard',
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.OPERATOR, UserRole.CATALOG],
      },
      {
        id: 'analytics',
        title: 'Analítica BI & Curvas',
        href: '/analytics',
        icon: 'BarChart3',
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.OPERATOR],
      },
      {
        id: 'sales',
        title: 'Registro de Ventas',
        href: '/sales',
        icon: 'Receipt',
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.OPERATOR],
      },
      {
        id: 'sales-review',
        title: 'Bandeja de Validación',
        href: '/sales/review',
        icon: 'AlertTriangle',
        dynamicBadgeKey: 'reviewPending',
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.OPERATOR],
      },
    ],
  },
  {
    title: 'Inventario & Catálogo',
    items: [
      {
        id: 'inventory',
        title: 'Stock y Existencias',
        href: '/inventory',
        icon: 'Boxes',
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.OPERATOR, UserRole.CATALOG],
      },
      {
        id: 'mappings',
        title: 'Homologación de SKUs',
        href: '/mappings',
        icon: 'Tags',
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.CATALOG],
      },
    ],
  },
  {
    title: 'Ventas & Envíos',
    items: [
      {
        id: 'campaigns',
        title: 'Campañas y Ofertas',
        href: '/campaigns',
        icon: 'Clock',
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.CATALOG],
      },
    ],
  },
  {
    title: 'Administración',
    items: [
      {
        id: 'cutover',
        title: 'Estado del Servidor',
        href: '/settings/cutover',
        icon: 'Server',
        allowedRoles: [UserRole.SUPER_ADMIN],
      },
      {
        id: 'audit',
        title: 'Registro de Auditoría',
        href: '/settings/audit',
        icon: 'FileText',
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.OWNER],
      },
    ],
  },
];

export function getNavForRole(role: UserRole): NavSection[] {
  return NAVIGATION_CONFIG.map((section) => ({
    ...section,
    items: section.items.filter((item) => item.allowedRoles.includes(role)),
  })).filter((section) => section.items.length > 0);
}
