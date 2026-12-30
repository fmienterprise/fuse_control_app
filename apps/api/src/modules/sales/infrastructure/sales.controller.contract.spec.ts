import { readFileSync } from 'fs';
import { join } from 'path';
import { ForbiddenException, RequestMethod } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@fuse/shared-types';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/infrastructure/guards/roles.guard';
import { ROLES_KEY } from '../../auth/infrastructure/decorators/roles.decorator';
import { SalesController } from './sales.controller';
import { ObservationsController } from './observations.controller';

/** Roles que la V1 permite para el trabajo de Ventas (navigation.config). */
const VENTAS_ROLES = [UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR];
/** Roles que la V1 muestra en páginas de TODOS los roles (overview, badge del sidebar). */
const ALL_ROLES = [UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR, UserRole.CATALOG];

/**
 * G-04/G-05 — Contrato HTTP de `sales` pinneado (patrón
 * inventory.controller.contract.spec.ts): ruta raíz, guard de clase,
 * método/ruta/HttpCode/roles de los 18 endpoints, lectura de parámetros,
 * delegación en los casos de uso y las restricciones arquitectónicas del
 * controlador (cero acceso al ORM, menos de 400 líneas).
 *
 * Los tests de delegación construyen el controlador con dobles de casos de
 * uso por posición; el orden del constructor es parte del contrato interno
 * que el módulo (`sales.module.ts`) inyecta.
 */
function mockUseCase() {
  return { execute: jest.fn() };
}

function buildController() {
  const getOrders = mockUseCase();
  const getReviewQueue = mockUseCase();
  const getReviewQueueCount = mockUseCase();
  const getOrderDetail = mockUseCase();
  const bsaleReads = {
    readDocument: jest.fn(),
    readClient: jest.fn(),
    readDispatchDocument: jest.fn(),
  };
  const resolveReview = mockUseCase();
  const reissue = mockUseCase();
  const convertToShipping = mockUseCase();
  const convertToPickup = mockUseCase();
  const updateCustomerAndEmit = mockUseCase();
  const changeCustomerDocument = mockUseCase();
  const updateCustomer = mockUseCase();
  const reconcile = mockUseCase();
  const poller = { pollRecentOrders: jest.fn() };
  const emit = mockUseCase();
  const bsalePolling = { getCronStatus: jest.fn() };

  const Ctor = SalesController as any;
  const controller = new Ctor(
    getOrders,
    getReviewQueue,
    getOrderDetail,
    bsaleReads,
    resolveReview,
    reissue,
    convertToShipping,
    convertToPickup,
    updateCustomerAndEmit,
    changeCustomerDocument,
    updateCustomer,
    reconcile,
    poller,
    emit,
    bsalePolling,
    getReviewQueueCount,
  );

  return {
    controller,
    getOrders,
    getReviewQueue,
    getReviewQueueCount,
    getOrderDetail,
    bsaleReads,
    resolveReview,
    reissue,
    convertToShipping,
    convertToPickup,
    updateCustomerAndEmit,
    changeCustomerDocument,
    updateCustomer,
    reconcile,
    poller,
    emit,
    bsalePolling,
  };
}

const argsOf = (method: string) =>
  Object.values(
    Reflect.getMetadata(ROUTE_ARGS_METADATA, SalesController, method) || {},
  ) as any[];
const byIndex = (args: any[], index: number) => args.find((arg) => arg.index === index);

describe('SalesController — contrato HTTP del módulo de ventas', () => {
  it('conserva la ruta raíz y el guard de clase del contrato original', () => {
    expect(Reflect.getMetadata('path', SalesController)).toBe('sales');

    const guards = Reflect.getMetadata('__guards__', SalesController) || [];
    expect(guards).toEqual([JwtAuthGuard, RolesGuard]);
  });

  it('conserva método, ruta, HttpCode y fija los roles A1 de los 18 endpoints', () => {
    const proto = SalesController.prototype as any;

    const expectGet = (method: string, path: string, roles: string[]) => {
      expect(Reflect.getMetadata('method', proto[method])).toBe(RequestMethod.GET);
      expect(Reflect.getMetadata('path', proto[method])).toBe(path);
      expect(Reflect.getMetadata('__httpCode__', proto[method])).toBeUndefined();
      // toEqual fija la lista exacta: VENTAS_ROLES no contiene CATALOG y
      // ALL_ROLES es la única excepción (lecturas que la V1 muestra a todos).
      expect(Reflect.getMetadata(ROLES_KEY, proto[method])).toEqual(roles);
    };
    const expectPost200 = (method: string, path: string, roles: string[]) => {
      expect(Reflect.getMetadata('method', proto[method])).toBe(RequestMethod.POST);
      expect(Reflect.getMetadata('path', proto[method])).toBe(path);
      expect(Reflect.getMetadata('__httpCode__', proto[method])).toBe(200);
      expect(Reflect.getMetadata(ROLES_KEY, proto[method])).toEqual(roles);
    };

    // Lecturas que la V1 muestra a TODOS los roles (overview + badge sidebar)
    expectGet('getOrders', 'orders', ALL_ROLES);
    expectGet('getReviewQueue', 'review-queue', ALL_ROLES);
    // T42 — badge del sidebar: conteo ligero con los MISMOS roles que la cola.
    expectGet('getReviewQueueCount', 'review-queue/count', ALL_ROLES);

    // El resto de lecturas viven solo en las páginas de Ventas (Sa/Ow/Op)
    expectGet('getCronStatus', 'cron-status', VENTAS_ROLES);
    expectGet('getBsaleDocument', 'orders/:bsaleDocumentId/document', VENTAS_ROLES);
    expectGet('getDispatchDocument', 'orders/:orderId/dispatch-document', VENTAS_ROLES);
    expectGet('getBsaleClient', 'clients/:code', VENTAS_ROLES);
    expectGet('getOrderById', 'orders/:id', VENTAS_ROLES);

    // Toda mutación de ventas exige roles Ventas (CATALOG queda fuera)
    expectPost200('pollNow', 'poll-now', VENTAS_ROLES);
    expectPost200('reconcileOrder', 'orders/:shopifyOrderId/reconcile', VENTAS_ROLES);
    expectPost200('emitPending', 'emit-pending', VENTAS_ROLES);
    expectPost200('resolveReview', 'orders/:shopifyOrderId/resolve-review', VENTAS_ROLES);
    expectPost200('reissueAfterVoid', 'orders/:shopifyOrderId/reissue-after-void', VENTAS_ROLES);
    expectPost200('convertToShipping', 'orders/:shopifyOrderId/convert-to-shipping', VENTAS_ROLES);
    expectPost200('convertToPickup', 'orders/:shopifyOrderId/convert-to-pickup', VENTAS_ROLES);
    expectPost200('updateCustomerAndEmit', 'orders/:id/update-customer-and-emit', VENTAS_ROLES);
    expectPost200('changeCustomerDocument', 'orders/:shopifyOrderId/change-customer-document', VENTAS_ROLES);
    expectPost200('updateCustomer', 'orders/:id/update-customer', VENTAS_ROLES);
  });

  it('lee los mismos parámetros de query, body, path y usuario que el contrato original', () => {
    const ordersArgs = argsOf('getOrders');
    expect(ordersArgs).toHaveLength(9);
    expect(byIndex(ordersArgs, 0)).toMatchObject({ index: 0, data: 'state' });
    expect(byIndex(ordersArgs, 1)).toMatchObject({ index: 1, data: 'search' });
    expect(byIndex(ordersArgs, 2)).toMatchObject({ index: 2, data: 'source' });
    expect(byIndex(ordersArgs, 3)).toMatchObject({ index: 3, data: 'channel' });
    expect(byIndex(ordersArgs, 4)).toMatchObject({ index: 4, data: 'documentTypeId' });
    expect(byIndex(ordersArgs, 5)).toMatchObject({ index: 5, data: 'page' });
    expect(byIndex(ordersArgs, 6)).toMatchObject({ index: 6, data: 'limit' });
    expect(byIndex(ordersArgs, 7)).toMatchObject({ index: 7, data: 'dateFrom' });
    expect(byIndex(ordersArgs, 8)).toMatchObject({ index: 8, data: 'dateTo' });

    expect(argsOf('getReviewQueue')).toHaveLength(0);
    expect(argsOf('getReviewQueueCount')).toHaveLength(0);
    expect(argsOf('getCronStatus')).toHaveLength(0);
    expect(argsOf('pollNow')).toHaveLength(0);

    expect(byIndex(argsOf('reconcileOrder'), 0)).toMatchObject({
      index: 0,
      data: 'shopifyOrderId',
    });
    expect(byIndex(argsOf('getBsaleDocument'), 0)).toMatchObject({
      index: 0,
      data: 'bsaleDocumentId',
    });
    expect(byIndex(argsOf('getDispatchDocument'), 0)).toMatchObject({
      index: 0,
      data: 'orderId',
    });
    expect(byIndex(argsOf('getBsaleClient'), 0)).toMatchObject({ index: 0, data: 'code' });
    expect(byIndex(argsOf('getOrderById'), 0)).toMatchObject({ index: 0, data: 'id' });

    const emitArgs = argsOf('emitPending');
    expect(emitArgs).toHaveLength(2);
    expect(typeof byIndex(emitArgs, 0).factory).toBe('function'); // @CurrentUser()
    expect(byIndex(emitArgs, 1)).toMatchObject({ index: 1 }); // @Req()

    const paramNames: Record<string, string> = {
      resolveReview: 'shopifyOrderId',
      reissueAfterVoid: 'shopifyOrderId',
      convertToShipping: 'shopifyOrderId',
      convertToPickup: 'shopifyOrderId',
      updateCustomerAndEmit: 'id',
      changeCustomerDocument: 'shopifyOrderId',
      updateCustomer: 'id',
    };
    for (const method of Object.keys(paramNames)) {
      const methodArgs = argsOf(method);
      expect(methodArgs).toHaveLength(4);
      expect(byIndex(methodArgs, 0)).toMatchObject({ index: 0, data: paramNames[method] });
      expect(byIndex(methodArgs, 1)).toMatchObject({ index: 1 }); // @Body()
      expect(typeof byIndex(methodArgs, 2).factory).toBe('function'); // @CurrentUser()
      expect(byIndex(methodArgs, 3)).toMatchObject({ index: 3 }); // @Req()
    }
  });

  it('delega cada ruta en su caso de uso con los argumentos crudos', async () => {
    const b = buildController();
    const payload = { ok: true };
    const user = { id: 'u-1', email: 'samir@fuseapprl.com', role: 'Ow' } as any;
    const req = { ip: '10.0.0.9' } as any;
    const body = { reason: 'Cambio' };

    for (const uc of [
      b.getOrders,
      b.getReviewQueue,
      b.getReviewQueueCount,
      b.getOrderDetail,
      b.resolveReview,
      b.reissue,
      b.convertToShipping,
      b.convertToPickup,
      b.updateCustomerAndEmit,
      b.changeCustomerDocument,
      b.updateCustomer,
      b.reconcile,
      b.emit,
    ]) {
      uc.execute.mockResolvedValue(payload);
    }
    b.bsaleReads.readDocument.mockResolvedValue(payload);
    b.bsaleReads.readClient.mockResolvedValue(payload);
    b.bsaleReads.readDispatchDocument.mockResolvedValue(payload);
    b.poller.pollRecentOrders.mockResolvedValue(payload);

    await expect(
      b.controller.getOrders('ALL', 'DC01', 'BSALE', 'WEB', '45,50', '2', '10', '2026-12-01', '2026-12-02'),
    ).resolves.toBe(payload);
    expect(b.getOrders.execute).toHaveBeenCalledWith({
      state: 'ALL',
      search: 'DC01',
      source: 'BSALE',
      channel: 'WEB',
      documentTypeId: '45,50',
      page: '2',
      limit: '10',
      dateFrom: '2026-12-01',
      dateTo: '2026-12-02',
    });

    await expect(b.controller.getReviewQueue()).resolves.toBe(payload);
    expect(b.getReviewQueue.execute).toHaveBeenCalledWith();

    await expect(b.controller.getReviewQueueCount()).resolves.toBe(payload);
    expect(b.getReviewQueueCount.execute).toHaveBeenCalledWith();

    await expect(b.controller.getOrderById('ord-1')).resolves.toBe(payload);
    expect(b.getOrderDetail.execute).toHaveBeenCalledWith('ord-1');

    await expect(b.controller.getBsaleDocument('65930')).resolves.toBe(payload);
    expect(b.bsaleReads.readDocument).toHaveBeenCalledWith('65930');

    await expect(b.controller.getDispatchDocument('ord-2')).resolves.toBe(payload);
    expect(b.bsaleReads.readDispatchDocument).toHaveBeenCalledWith('ord-2');

    await expect(b.controller.getBsaleClient('72188944')).resolves.toBe(payload);
    expect(b.bsaleReads.readClient).toHaveBeenCalledWith('72188944');

    await expect(b.controller.resolveReview('7001', body, user, req)).resolves.toBe(payload);
    expect(b.resolveReview.execute).toHaveBeenCalledWith({
      shopifyOrderId: '7001',
      body,
      user,
      ip: '10.0.0.9',
    });

    await expect(b.controller.reissueAfterVoid('7001', body, user, req)).resolves.toBe(payload);
    expect(b.reissue.execute).toHaveBeenCalledWith({
      identifier: '7001',
      body,
      user,
      ip: '10.0.0.9',
    });

    await expect(b.controller.convertToShipping('7001', body, user, req)).resolves.toBe(payload);
    expect(b.convertToShipping.execute).toHaveBeenCalledWith({
      identifier: '7001',
      body,
      user,
      ip: '10.0.0.9',
    });

    await expect(b.controller.convertToPickup('7001', body, user, req)).resolves.toBe(payload);
    expect(b.convertToPickup.execute).toHaveBeenCalledWith({
      identifier: '7001',
      body,
      user,
      ip: '10.0.0.9',
    });

    await expect(
      b.controller.updateCustomerAndEmit('ord-3', body, user, req),
    ).resolves.toBe(payload);
    expect(b.updateCustomerAndEmit.execute).toHaveBeenCalledWith({
      id: 'ord-3',
      body,
      user,
      ip: '10.0.0.9',
    });

    await expect(
      b.controller.changeCustomerDocument('7001', body, user, req),
    ).resolves.toBe(payload);
    expect(b.changeCustomerDocument.execute).toHaveBeenCalledWith({
      identifier: '7001',
      body,
      user,
      ip: '10.0.0.9',
    });

    await expect(b.controller.updateCustomer('ord-4', body, user, req)).resolves.toBe(payload);
    expect(b.updateCustomer.execute).toHaveBeenCalledWith({
      id: 'ord-4',
      body,
      user,
      ip: '10.0.0.9',
    });

    await expect(b.controller.reconcileOrder('7001')).resolves.toBe(payload);
    expect(b.reconcile.execute).toHaveBeenCalledWith('7001');

    await expect(b.controller.emitPending(user, req)).resolves.toBe(payload);
    expect(b.emit.execute).toHaveBeenCalledWith({
      userId: 'u-1',
      actorRole: 'Ow',
      ipAddress: '10.0.0.9',
      manual: true,
    });

    await expect(b.controller.pollNow()).resolves.toBe(payload);
    expect(b.poller.pollRecentOrders).toHaveBeenCalledTimes(1);

    const schedulerStatus = {
      cronExpression: '*/5 * * * *',
      intervalMs: 300_000,
      lastRunAt: '2026-12-05T14:00:00.000Z',
      nextRunAt: '2026-12-05T14:05:00.000Z',
      serverTime: '2026-12-05T14:02:30.000Z',
    };
    b.bsalePolling.getCronStatus.mockReturnValue(schedulerStatus);
    expect(b.controller.getCronStatus()).toEqual({
      bsaleSync: {
        cronExpression: '*/5 * * * *',
        intervalMs: 300_000,
        lastRunAt: '2026-12-05T14:00:00.000Z',
        nextRunAt: '2026-12-05T14:05:00.000Z',
      },
      serverTime: '2026-12-05T14:02:30.000Z',
    });
    expect(b.bsalePolling.getCronStatus).toHaveBeenCalledTimes(1);
  });
});

describe('SalesController — restricciones arquitectónicas (G-04/G-05)', () => {
  const source = readFileSync(join(__dirname, 'sales.controller.ts'), 'utf8');

  it('no importa PrismaService ni @prisma/client (G-04)', () => {
    expect(source).not.toMatch(/from\s+'@prisma\//);
    expect(source).not.toContain('PrismaService');
    expect(source).not.toMatch(/require\(['"]@prisma\//);
  });

  it('no referencia al ORM en el cuerpo del controlador (G-04)', () => {
    expect(source).not.toMatch(/\bprisma\./);
    expect(source).not.toMatch(/\bthis\.prisma\b/);
  });

  it('el controlador queda por debajo de 400 líneas (G-05)', () => {
    const lines = source.split('\n').length;
    expect(lines).toBeLessThan(400);
  });
});

describe('RBAC A1 — roles en ventas y observaciones (metadata + RolesGuard)', () => {
  const guard = new RolesGuard(new Reflector());
  const ctx = (fn: unknown, role: string) =>
    ({
      getHandler: () => fn,
      getClass: () => ({}),
      switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
    }) as any;

  it('resolve-review exige roles Ventas: RolesGuard deniega a CATALOG y pasa OWNER/OPERATOR/SUPER_ADMIN', () => {
    const fn = (SalesController.prototype as any).resolveReview;
    expect(Reflect.getMetadata(ROLES_KEY, fn)).toEqual(VENTAS_ROLES);

    expect(() => guard.canActivate(ctx(fn, UserRole.CATALOG))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(ctx(fn, 'SinRol'))).toThrow(ForbiddenException);
    expect(guard.canActivate(ctx(fn, UserRole.OPERATOR))).toBe(true);
    expect(guard.canActivate(ctx(fn, UserRole.OWNER))).toBe(true);
    expect(guard.canActivate(ctx(fn, UserRole.SUPER_ADMIN))).toBe(true);
  });

  it('observaciones: clase con RolesGuard y GET/POST/DELETE con roles Ventas (sin CATALOG)', () => {
    expect(Reflect.getMetadata('path', ObservationsController)).toBe('sales');
    const guards = Reflect.getMetadata('__guards__', ObservationsController) || [];
    expect(guards).toEqual([JwtAuthGuard, RolesGuard]);

    const proto = ObservationsController.prototype as any;
    const matrix: Array<[string, string, number]> = [
      ['list', 'orders/:orderId/observations', RequestMethod.GET],
      ['create', 'orders/:orderId/observations', RequestMethod.POST],
      ['importFromBsale', 'orders/:orderId/observations/from-bsale', RequestMethod.POST],
      ['remove', 'orders/:orderId/observations/:obsId', RequestMethod.DELETE],
      ['history', 'orders/:orderId/history', RequestMethod.GET],
    ];
    for (const [handler, path, method] of matrix) {
      expect(Reflect.getMetadata('method', proto[handler])).toBe(method);
      expect(Reflect.getMetadata('path', proto[handler])).toBe(path);
      expect(Reflect.getMetadata(ROLES_KEY, proto[handler])).toEqual(VENTAS_ROLES);
      expect(Reflect.getMetadata(ROLES_KEY, proto[handler])).not.toContain(UserRole.CATALOG);
    }
  });

  it('RolesGuard deniega a CATALOG el DELETE de observaciones y permite OWNER/OPERATOR/SUPER_ADMIN', () => {
    const fn = (ObservationsController.prototype as any).remove;

    expect(() => guard.canActivate(ctx(fn, UserRole.CATALOG))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(ctx(fn, 'SinRol'))).toThrow(ForbiddenException);
    expect(guard.canActivate(ctx(fn, UserRole.OPERATOR))).toBe(true);
    expect(guard.canActivate(ctx(fn, UserRole.OWNER))).toBe(true);
    expect(guard.canActivate(ctx(fn, UserRole.SUPER_ADMIN))).toBe(true);
  });
});
