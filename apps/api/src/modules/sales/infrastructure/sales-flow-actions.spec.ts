import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@fuse/shared-types';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/infrastructure/guards/roles.guard';
import { ROLES_KEY } from '../../auth/infrastructure/decorators/roles.decorator';
import { SalesFlowActionsController } from './sales-flow-actions.controller';

/**
 * A1 (L18/L19) — RBAC de `POST sales/orders/:orderId/*` (las8 mutaciones
 * del flujo): roles Ventas (OWNER/SUPER_ADMIN/OPERATOR, los mismos que la
 * V1 muestra en /sales) y CATALOG fuera. Patrón: shipping-fraud-hold.spec
 * (metadata @Roles + RolesGuard con Reflector real).
 */
const VENTAS_ROLES = [UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR];

const ROUTES: Array<[string, string]> = [
  ['confirmQuote', 'orders/:orderId/confirm-quote'],
  ['prepare', 'orders/:orderId/prepare'],
  ['deliverStore', 'orders/:orderId/deliver-store'],
  ['dispatch', 'orders/:orderId/dispatch'],
  ['revertFlow', 'orders/:orderId/revert-flow'],
  ['switchToPickup', 'orders/:orderId/switch-to-pickup'],
  ['switchToShipping', 'orders/:orderId/switch-to-shipping'],
  ['voidDispatchAndRevert', 'orders/:orderId/void-dispatch-and-revert'],
];

describe('SalesFlowActionsController — contrato RBAC de las 8 mutaciones (A1)', () => {
  it('clase con prefijo sales y JwtAuthGuard + RolesGuard', () => {
    expect(Reflect.getMetadata('path', SalesFlowActionsController)).toBe('sales');
    const guards = Reflect.getMetadata('__guards__', SalesFlowActionsController) || [];
    expect(guards).toEqual([JwtAuthGuard, RolesGuard]);
  });

  it.each(ROUTES)(
    '%s → POST %s con roles Ventas (metadata @Roles, sin CATALOG)',
    (handler, path) => {
      const fn = (SalesFlowActionsController.prototype as any)[handler];
      expect(fn).toBeDefined();
      expect(Reflect.getMetadata('method', fn)).toBe(1); // RequestMethod.POST
      expect(Reflect.getMetadata('path', fn)).toBe(path);
      expect(Reflect.getMetadata(ROLES_KEY, fn)).toEqual(VENTAS_ROLES);
      expect(Reflect.getMetadata(ROLES_KEY, fn)).not.toContain(UserRole.CATALOG);
    },
  );

  it('RolesGuard deniega a CATALOG en revert-flow y permite OWNER/OPERATOR/SUPER_ADMIN', () => {
    const guard = new RolesGuard(new Reflector());
    const fn = (SalesFlowActionsController.prototype as any).revertFlow;
    const ctx = (role: string) =>
      ({
        getHandler: () => fn,
        getClass: () => ({}),
        switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
      }) as any;

    expect(() => guard.canActivate(ctx(UserRole.CATALOG))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(ctx('SinRol'))).toThrow(ForbiddenException);
    expect(guard.canActivate(ctx(UserRole.OPERATOR))).toBe(true);
    expect(guard.canActivate(ctx(UserRole.OWNER))).toBe(true);
    expect(guard.canActivate(ctx(UserRole.SUPER_ADMIN))).toBe(true);
  });
});
