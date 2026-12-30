import { ForbiddenException, RequestMethod, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthUser, UserRole } from '@fuse/shared-types';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/infrastructure/guards/roles.guard';
import { ROLES_KEY } from '../../auth/infrastructure/decorators/roles.decorator';
import { PromotionsController } from './promotions.controller';
import { ListCampaignsUseCase } from '../application/list-campaigns.use-case';
import { UploadCampaignBody, UploadCampaignUseCase } from '../application/upload-campaign.use-case';
import { RollbackCampaignUseCase } from '../application/rollback-campaign.use-case';
import { ActivateCampaignUseCase } from '../application/activate-campaign.use-case';

function mockUseCase() {
  return { execute: jest.fn() };
}

function buildController() {
  const list = mockUseCase();
  const upload = mockUseCase();
  const rollback = mockUseCase();
  const activate = mockUseCase();
  const controller = new PromotionsController(
    list as unknown as ListCampaignsUseCase,
    upload as unknown as UploadCampaignUseCase,
    rollback as unknown as RollbackCampaignUseCase,
    activate as unknown as ActivateCampaignUseCase,
  );
  return { controller, list, upload, rollback, activate };
}

const BODY: UploadCampaignBody = {
  name: 'CYBER 1',
  startAt: '2026-11-26T00:00:00.000Z',
  endAt: '2026-11-27T00:00:00.000Z',
  rows: [{ sku: '787879156301', salePrice: 119, originalPrice: 159 }],
};

const USER: AuthUser = {
  id: 'u-1',
  email: 'samir@fuse.pe',
  fullName: 'Samir FUSE',
  role: UserRole.OWNER,
};

describe('PromotionsController — contrato HTTP del módulo de promociones', () => {
  it('conserva la ruta raíz y los guards de clase del contrato original', () => {
    expect(Reflect.getMetadata('path', PromotionsController)).toBe('promotions');

    const guards = Reflect.getMetadata('__guards__', PromotionsController) || [];
    expect(guards).toEqual([JwtAuthGuard, RolesGuard]);
  });

  it('conserva método, ruta, roles y HttpCode de los 4 endpoints', () => {
    const proto = PromotionsController.prototype;

    expect(Reflect.getMetadata('method', proto.getCampaigns)).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata('path', proto.getCampaigns)).toBe('campaigns');
    // R2.6 — ya no hay metadata ausente: GET campaigns exige roles explícitos
    // (mismo mínimo privilegio que rollback/activate: Sa/Ow).
    expect(Reflect.getMetadata(ROLES_KEY, proto.getCampaigns)).toEqual([
      UserRole.SUPER_ADMIN,
      UserRole.OWNER,
    ]);

    expect(Reflect.getMetadata('method', proto.uploadCampaign)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata('path', proto.uploadCampaign)).toBe(
      'campaigns/upload',
    );
    expect(Reflect.getMetadata(ROLES_KEY, proto.uploadCampaign)).toEqual([
      UserRole.SUPER_ADMIN,
      UserRole.OWNER,
      UserRole.CATALOG,
    ]);

    expect(Reflect.getMetadata('method', proto.emergencyRollback)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata('path', proto.emergencyRollback)).toBe(
      'campaigns/:id/rollback',
    );
    expect(Reflect.getMetadata(ROLES_KEY, proto.emergencyRollback)).toEqual([
      UserRole.SUPER_ADMIN,
      UserRole.OWNER,
    ]);
    expect(Reflect.getMetadata('__httpCode__', proto.emergencyRollback)).toBe(
      200,
    );

    expect(Reflect.getMetadata('method', proto.manualActivate)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata('path', proto.manualActivate)).toBe(
      'campaigns/:id/activate',
    );
    expect(Reflect.getMetadata(ROLES_KEY, proto.manualActivate)).toEqual([
      UserRole.SUPER_ADMIN,
      UserRole.OWNER,
    ]);
    expect(Reflect.getMetadata('__httpCode__', proto.manualActivate)).toBe(200);
  });

  it('lee el parámetro :id en rollback/activate y body+usuario en upload', () => {
    const rollbackArgs = Object.values(
      Reflect.getMetadata(
        '__routeArguments__',
        PromotionsController,
        'emergencyRollback',
      ),
    ) as any[];
    expect(rollbackArgs).toEqual([
      expect.objectContaining({ index: 0, data: 'id' }),
    ]);

    const activateArgs = Object.values(
      Reflect.getMetadata(
        '__routeArguments__',
        PromotionsController,
        'manualActivate',
      ),
    ) as any[];
    expect(activateArgs).toEqual([
      expect.objectContaining({ index: 0, data: 'id' }),
    ]);

    const uploadArgs = Object.values(
      Reflect.getMetadata('__routeArguments__', PromotionsController, 'uploadCampaign'),
    ) as any[];
    expect(uploadArgs).toHaveLength(2);
    // El orden de los decorators de parámetro es el de evaluación (de abajo
    // hacia arriba): se localiza cada argumento por su índice.
    expect(uploadArgs.find((arg) => arg.index === 0)).toMatchObject({ index: 0 }); // @Body()
    const userArg = uploadArgs.find((arg) => arg.index === 1);
    expect(userArg).toMatchObject({ index: 1 }); // @CurrentUser()
    expect(typeof userArg.factory).toBe('function');
  });

  it('delega GET campaigns en su caso de uso y devuelve la lista intacta', async () => {
    const { controller, list } = buildController();
    const payload = [{ id: 'camp-1', appliedInStore: false }];
    list.execute.mockResolvedValue(payload);

    await expect(controller.getCampaigns()).resolves.toEqual(payload);
    expect(list.execute).toHaveBeenCalledTimes(1);
    expect(list.execute).toHaveBeenCalledWith();
  });

  it('delega el upload con el body y el usuario autenticado tal cual', async () => {
    const { controller, upload } = buildController();
    const payload = { campaignId: 'camp-1' };
    upload.execute.mockResolvedValue(payload);

    await expect(controller.uploadCampaign(BODY, USER)).resolves.toEqual(payload);
    expect(upload.execute).toHaveBeenCalledWith(BODY, USER);
  });

  it('delega rollback y activate con el id de la ruta', async () => {
    const { controller, rollback, activate } = buildController();
    rollback.execute.mockResolvedValue({ campaignId: 'camp-1' });
    activate.execute.mockResolvedValue({ campaignId: 'camp-1' });

    await expect(controller.emergencyRollback('camp-1')).resolves.toEqual({
      campaignId: 'camp-1',
    });
    expect(rollback.execute).toHaveBeenCalledWith('camp-1');

    await expect(controller.manualActivate('camp-2')).resolves.toEqual({
      campaignId: 'camp-1',
    });
    expect(activate.execute).toHaveBeenCalledWith('camp-2');
  });

  it('R2.6 — RolesGuard exige roles explícitos en GET campaigns (la metadata ya no falta)', () => {
    const guard = new RolesGuard(new Reflector());
    const fn = (PromotionsController.prototype as any).getCampaigns;
    const ctx = (role: string) =>
      ({
        getHandler: () => fn,
        getClass: () => ({}),
        switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
      }) as any;

    // Antes del fix no había @Roles: el guard devolvía true para CUALQUIER
    // rol autenticado y cualquier rol leía el pricing de campañas.
    expect(() => guard.canActivate(ctx(UserRole.CATALOG))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(ctx(UserRole.OPERATOR))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(ctx('SinRol'))).toThrow(ForbiddenException);
    expect(guard.canActivate(ctx(UserRole.OWNER))).toBe(true);
    expect(guard.canActivate(ctx(UserRole.SUPER_ADMIN))).toBe(true);
  });

  it('propaga el error del caso de uso sin traducirlo', async () => {
    const { controller, upload } = buildController();
    const error = new UnauthorizedException(
      'Usuario autenticado requerido para registrar una campaña.',
    );
    upload.execute.mockRejectedValue(error);

    await expect(controller.uploadCampaign(BODY, undefined)).rejects.toBe(error);
  });
});
