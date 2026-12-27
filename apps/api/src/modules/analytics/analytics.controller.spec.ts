import { RequestMethod } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/infrastructure/guards/roles.guard';
import { ROLES_KEY } from '../auth/infrastructure/decorators/roles.decorator';
import { UserRole } from '@fuse/shared-types';
import { AnalyticsController } from './analytics.controller';
import { GetAnalyticsSummaryUseCase } from './application/get-analytics-summary.use-case';

const SUMMARY_PAYLOAD = {
  period: 'all',
  kpis: {
    totalGrossRevenuePen: 1180,
    netRevenuePen: 1000,
    totalOrders: 10,
    totalUnitsSold: 45,
    aovPen: 118,
    upt: 4.5,
    deadStockModelsCount: 3,
    deadStockUnits: 99,
  },
  sizeDistribution: {
    S: { count: 40, percentage: 40, status: 'CRITICAL' },
    M: { count: 30, percentage: 30, status: 'HEALTHY' },
    L: { count: 10, percentage: 29.9, status: 'SLOW' },
  },
  categories: [],
  deliveryModes: [],
  topModels: [],
};

function mockUseCase() {
  return {
    execute: jest.fn().mockResolvedValue(SUMMARY_PAYLOAD),
  };
}

describe('AnalyticsController — contrato GET analytics/summary', () => {
  it('conserva la ruta del controlador, el método y la ruta del endpoint', () => {
    expect(Reflect.getMetadata('path', AnalyticsController)).toBe('analytics');

    const method = Reflect.getMetadata(
      'method',
      AnalyticsController.prototype.getSummary,
    );
    const path = Reflect.getMetadata(
      'path',
      AnalyticsController.prototype.getSummary,
    );
    expect(method).toBe(RequestMethod.GET);
    expect(path).toBe('summary');
  });

  it('sigue protegido por JwtAuthGuard', () => {
    const guards = Reflect.getMetadata('__guards__', AnalyticsController) || [];
    expect(guards).toContain(JwtAuthGuard);
  });

  it('lee el query param "period" exactamente como antes', () => {
    const args =
      Reflect.getMetadata(
        '__routeArguments__',
        AnalyticsController,
        'getSummary',
      ) || {};
    const queryArgs = Object.values(args).filter(
      (arg: any) => arg?.data === 'period',
    );
    expect(queryArgs).toHaveLength(1);
    expect(queryArgs[0]).toMatchObject({ index: 0, data: 'period' });
  });

  it('delega el parámetro period en el caso de uso y devuelve su payload intacto', async () => {
    const useCase = mockUseCase();
    const controller = new AnalyticsController(
      useCase as unknown as GetAnalyticsSummaryUseCase,
    );

    const res = await controller.getSummary('month');

    expect(useCase.execute).toHaveBeenCalledWith('month');
    expect(res).toBe(SUMMARY_PAYLOAD);

    await controller.getSummary();
    expect(useCase.execute).toHaveBeenLastCalledWith(undefined);
  });

  it('propaga los errores del caso de uso sin traducirlos (contrato de error intacto)', async () => {
    const useCase = mockUseCase();
    useCase.execute.mockRejectedValue(new Error('DB_TIMEOUT: consulta lenta'));
    const controller = new AnalyticsController(
      useCase as unknown as GetAnalyticsSummaryUseCase,
    );

    await expect(controller.getSummary()).rejects.toThrow(
      'DB_TIMEOUT: consulta lenta',
    );
  });
});

describe('AnalyticsController — contrato RBAC (A1)', () => {
  it('clase con JwtAuthGuard + RolesGuard', () => {
    const guards = Reflect.getMetadata('__guards__', AnalyticsController) || [];
    expect(guards).toContain(JwtAuthGuard);
    expect(guards).toContain(RolesGuard);
  });

  it('GET summary exige OWNER/SUPER_ADMIN/OPERATOR y excluye CATALOG (metadata @Roles)', () => {
    const fn = (AnalyticsController.prototype as any).getSummary;
    const roles = Reflect.getMetadata(ROLES_KEY, fn);

    expect(roles).toEqual([
      UserRole.OWNER,
      UserRole.SUPER_ADMIN,
      UserRole.OPERATOR,
    ]);
    expect(roles).not.toContain(UserRole.CATALOG);
  });
});
