import * as fs from 'node:fs';
import * as path from 'node:path';
import 'reflect-metadata';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/infrastructure/guards/roles.guard';
import { ROLES_KEY } from '../../auth/infrastructure/decorators/roles.decorator';
import { UserRole } from '@fuse/shared-types';
import { ShippingController } from './shipping.controller';

/**
 * Contrato HTTP de /api/shipping — PIN de la refactorización G-04/G-05.
 *
 * Cada fila fija método + ruta + guards de método + roles + @HttpCode:
 * cualquier cambio aquí rompe este test antes que al cliente web. El JSON
 * de respuesta y los mensajes de error quedan fijados por los specs de
 * comportamiento (quote, tracking, fraud, switch-carrier, courier-document,
 * olva-extension, evidence, boxfit).
 */
const ROUTE = 'shipping';

const ALL_SHIPPING_ROLES = [UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR];

interface RouteRow {
  http: 'GET' | 'POST';
  route: string;
  handler: string;
  guards?: Array<unknown>;
  roles?: string[];
  httpCode?: number;
}

const ROUTES: RouteRow[] = [
  { http: 'GET', route: 'shipments', handler: 'listShipments', roles: ALL_SHIPPING_ROLES },
  { http: 'POST', route: 'quote', handler: 'quote', roles: ALL_SHIPPING_ROLES },
  {
    http: 'GET',
    route: 'shipments/:orderNumber/tracking',
    handler: 'trackingForOrder',
    roles: ALL_SHIPPING_ROLES,
  },
  {
    http: 'GET',
    route: 'couriers/shalom-products',
    handler: 'shalomProducts',
    roles: ALL_SHIPPING_ROLES,
  },
  {
    http: 'GET',
    route: 'shipments/:orderNumber/courier-document',
    handler: 'courierDocument',
    roles: ALL_SHIPPING_ROLES,
  },
  {
    http: 'GET',
    route: 'shipments/:orderNumber/courier-document/status',
    handler: 'courierDocumentStatus',
    roles: ALL_SHIPPING_ROLES,
  },
  {
    http: 'POST',
    route: 'shipments/:id/hold-fraud',
    handler: 'holdFraud',
    guards: [JwtAuthGuard, RolesGuard],
    roles: ALL_SHIPPING_ROLES,
  },
  {
    http: 'POST',
    route: 'shipments/:id/release-fraud',
    handler: 'releaseFraud',
    guards: [JwtAuthGuard, RolesGuard],
    roles: ALL_SHIPPING_ROLES,
  },
  {
    http: 'POST',
    route: 'shipments/:id/switch-carrier',
    handler: 'switchCarrier',
    roles: ALL_SHIPPING_ROLES,
  },
  { http: 'GET', route: 'couriers/olva-ubigeos', handler: 'getOlvaUbigeos', roles: ALL_SHIPPING_ROLES },
  { http: 'GET', route: 'couriers/olva-offices', handler: 'getOlvaOffices', roles: ALL_SHIPPING_ROLES },
  {
    http: 'POST',
    route: 'shipments/:orderNumber/emit-guide',
    handler: 'emitGuideForOrder',
    roles: ALL_SHIPPING_ROLES,
  },
  {
    http: 'POST',
    route: 'shipments/:orderNumber/update-shalom-clave',
    handler: 'updateShalomClave',
    roles: ALL_SHIPPING_ROLES,
  },
  {
    http: 'POST',
    route: 'shipments/:orderNumber/register-guide',
    handler: 'registerGuideForOrder',
    roles: ALL_SHIPPING_ROLES,
  },
  {
    http: 'GET',
    route: 'shipments/:orderNumber/olva-prefill',
    handler: 'getOlvaPrefill',
    roles: ALL_SHIPPING_ROLES,
  },
  {
    http: 'POST',
    route: 'shipments/:orderNumber/attach-olva-guide',
    handler: 'attachOlvaGuideFromExtension',
    roles: ALL_SHIPPING_ROLES,
    httpCode: 200,
  },
  {
    http: 'POST',
    route: 'shipments/:orderNumber/olva-tracking-snapshot',
    handler: 'saveOlvaTrackingSnapshot',
    roles: ALL_SHIPPING_ROLES,
    httpCode: 200,
  },
  {
    http: 'POST',
    route: 'shipments/:orderNumber/evidence',
    handler: 'uploadEvidence',
    roles: ALL_SHIPPING_ROLES,
  },
  {
    http: 'GET',
    route: 'shipments/:orderNumber/evidence',
    handler: 'listEvidence',
    roles: ALL_SHIPPING_ROLES,
  },
  {
    http: 'GET',
    route: 'shipments/:orderNumber/evidence/:fileId',
    handler: 'downloadEvidence',
    roles: ALL_SHIPPING_ROLES,
  },
  {
    http: 'POST',
    route: 'couriers/shalom-session',
    handler: 'importShalomSession',
    roles: ALL_SHIPPING_ROLES,
    httpCode: 200,
  },
  {
    http: 'GET',
    route: 'couriers/session',
    handler: 'couriersSession',
    roles: ALL_SHIPPING_ROLES,
  },
];

const CONTROLLER_FILE = path.join(__dirname, 'shipping.controller.ts');

describe('Contrato HTTP de /api/shipping (pin G-04/G-05)', () => {
  it('clase con prefijo /shipping y guard de sesión + RolesGuard en TODAS las rutas', () => {
    const classPath = Reflect.getMetadata('path', ShippingController);
    const classGuards = Reflect.getMetadata('__guards__', ShippingController) ?? [];
    expect(classPath).toBe(ROUTE);
    expect(classGuards).toContain(JwtAuthGuard);
    expect(classGuards).toContain(RolesGuard);
  });

  it.each(ROUTES)(
    '$http $route → $handler (guards/roles/@HttpCode exactos)',
    ({ http, route, handler, guards, roles, httpCode }) => {
      const fn = (ShippingController.prototype as any)[handler];
      expect(fn).toBeDefined();
      expect(Reflect.getMetadata('method', fn)).toBe(http === 'GET' ? 0 : 1);
      expect(Reflect.getMetadata('path', fn)).toBe(route);

      const methodGuards = Reflect.getMetadata('__guards__', fn) ?? [];
      if (guards) {
        for (const guard of guards) expect(methodGuards).toContain(guard);
      } else {
        expect(methodGuards).toHaveLength(0);
      }

      const routeRoles = Reflect.getMetadata(ROLES_KEY, fn);
      if (roles) {
        expect(routeRoles).toEqual(roles);
      } else {
        expect(routeRoles).toBeUndefined();
      }

      const code = Reflect.getMetadata('__httpCode__', fn);
      if (httpCode !== undefined) {
        expect(code).toBe(httpCode);
      }
    },
  );

  it('el controlador no importa Prisma ni accede al ORM (G-04)', () => {
    const source = fs.readFileSync(CONTROLLER_FILE, 'utf8');
    expect(source).not.toMatch(/PrismaService/);
    expect(source).not.toMatch(/@prisma\//);
    expect(source).not.toMatch(/prisma\./);
    expect(source).not.toMatch(/\$queryRaw|\$executeRaw/);
  });

  it('el controlador se mantiene delgado (<400 líneas, G-05)', () => {
    const lines = fs.readFileSync(CONTROLLER_FILE, 'utf8').split('\n').length;
    expect(lines).toBeLessThan(400);
  });
});
