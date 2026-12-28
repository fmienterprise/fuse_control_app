import { Test } from '@nestjs/testing';
import { AnalyticsModule } from './analytics.module';
import { AnalyticsController } from './analytics.controller';
import { GetAnalyticsSummaryUseCase } from './application/get-analytics-summary.use-case';
import { ANALYTICS_QUERY_PORT } from './application/analytics-query.port';
import { PrismaAnalyticsQuery } from './infrastructure/prisma-analytics-query';

describe('AnalyticsModule — composición hexagonal (G-04/G-03)', () => {
  it('compone el controlador delgado con el caso de uso y su puerto de consultas', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AnalyticsModule],
    }).compile();

    // Resolver el controlador exige que el caso de uso esté provisto, y
    // resolver el caso de uso exige ANALYTICS_QUERY_PORT: un provider
    // ausente o con token distinto revienta aquí (sólo lectura de
    // composición, sin ejecutar consultas contra la base).
    const controller = moduleRef.get(AnalyticsController);
    const useCase = moduleRef.get(GetAnalyticsSummaryUseCase);
    const queryPort = moduleRef.get(ANALYTICS_QUERY_PORT);

    expect(controller).toBeInstanceOf(AnalyticsController);
    expect(useCase).toBeInstanceOf(GetAnalyticsSummaryUseCase);
    expect(queryPort).toBeInstanceOf(PrismaAnalyticsQuery);

    await moduleRef.close();
  });
});
