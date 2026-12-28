import { RequestMethod } from '@nestjs/common';
import { UserRole } from '@fuse/shared-types';
import { JwtAuthGuard } from '../auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/infrastructure/guards/roles.guard';
import { ROLES_KEY } from '../auth/infrastructure/decorators/roles.decorator';
import {
  AuditLogReadPort,
  ListAuditLogUseCase,
} from './application/list-audit-log.use-case';
import { SettingsController } from './settings.controller';

function fakePort(rows: any[], total: number): AuditLogReadPort {
  return {
    findPage: jest.fn().mockResolvedValue(rows),
    count: jest.fn().mockResolvedValue(total),
  };
}

describe('SettingsController — contrato HTTP de GET settings/audit', () => {
  it('conserva ruta, método, guards y roles del contrato original', () => {
    const path = Reflect.getMetadata('path', SettingsController);
    expect(path).toBe('settings');

    const method = Reflect.getMetadata(
      'method',
      SettingsController.prototype.getAudit,
    );
    const handlerPath = Reflect.getMetadata(
      'path',
      SettingsController.prototype.getAudit,
    );
    expect(method).toBe(RequestMethod.GET);
    expect(handlerPath).toBe('audit');

    const guards = Reflect.getMetadata('__guards__', SettingsController) || [];
    expect(guards).toEqual([JwtAuthGuard, RolesGuard]);

    const roles = Reflect.getMetadata(
      ROLES_KEY,
      SettingsController.prototype.getAudit,
    );
    expect(roles).toEqual([UserRole.SUPER_ADMIN, UserRole.OWNER]);
  });

  it('delega los crudos de la query en el caso de uso y devuelve su respuesta tal cual', async () => {
    const execute = jest.fn().mockResolvedValue({ items: [], total: 0 });
    const controller = new SettingsController({ execute } as any);

    await expect(controller.getAudit('3', '50')).resolves.toEqual({
      items: [],
      total: 0,
    });
    expect(execute).toHaveBeenCalledWith('3', '50');

    await controller.getAudit(undefined, undefined);
    expect(execute).toHaveBeenLastCalledWith(undefined, undefined);
  });

  it('responde el JSON exacto del contrato con los defaults de paginación', async () => {
    const port = fakePort(
      [
        {
          id: 'a1',
          createdAt: new Date('2026-01-05T10:00:00.000Z'),
          actorRole: 'Sa',
          actionCode: 'ORDER_CONFIRMED',
          targetRef: 'order-1',
          payloadDiff: { total: 12 },
          user: { fullName: 'Ada Lovelace', email: 'ada@example.com' },
        },
      ],
      1,
    );
    const controller = new SettingsController(new ListAuditLogUseCase(port));

    const response = await controller.getAudit();

    expect(Object.keys(response)).toEqual([
      'items',
      'total',
      'page',
      'pageSize',
      'totalPages',
    ]);
    expect(Object.keys(response.items[0])).toEqual([
      'id',
      'createdAt',
      'actorRole',
      'actionCode',
      'targetRef',
      'payloadDiff',
      'actorName',
      'actorEmail',
    ]);
    expect(response).toEqual({
      items: [
        {
          id: 'a1',
          createdAt: new Date('2026-01-05T10:00:00.000Z'),
          actorRole: 'Sa',
          actionCode: 'ORDER_CONFIRMED',
          targetRef: 'order-1',
          payloadDiff: { total: 12 },
          actorName: 'Ada Lovelace',
          actorEmail: 'ada@example.com',
        },
      ],
      total: 1,
      page: 1,
      pageSize: 25,
      totalPages: 1,
    });
    expect(port.findPage).toHaveBeenCalledWith({ skip: 0, take: 25 });
  });

  it('aplica los mismos límites de paginación que el controlador original', async () => {
    const port = fakePort([], 0);
    const controller = new SettingsController(new ListAuditLogUseCase(port));

    const clamped = await controller.getAudit('0', '1000');
    expect(port.findPage).toHaveBeenCalledWith({ skip: 0, take: 100 });
    expect(clamped.page).toBe(1);
    expect(clamped.pageSize).toBe(100);
    expect(clamped.totalPages).toBe(1);

    await controller.getAudit('abc', 'abc');
    expect(port.findPage).toHaveBeenLastCalledWith({ skip: 0, take: 25 });
  });
});
