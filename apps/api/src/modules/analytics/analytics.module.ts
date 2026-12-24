import { Module } from '@nestjs/common';
import { AnalyticsController } from './analytics.controller';
import { PrismaService } from '../../shared/infrastructure/prisma.service';
import { AuthModule } from '../auth/auth.module';
import { GetAnalyticsSummaryUseCase } from './application/get-analytics-summary.use-case';
import { ANALYTICS_QUERY_PORT } from './application/analytics-query.port';
import { PrismaAnalyticsQuery } from './infrastructure/prisma-analytics-query';

/**
 * G-04/G-03 — Composición hexagonal de analítica: el caso de uso sólo
 * conoce `ANALYTICS_QUERY_PORT`, implementado por el adaptador Prisma.
 */
@Module({
  imports: [AuthModule],
  controllers: [AnalyticsController],
  providers: [
    PrismaService,
    GetAnalyticsSummaryUseCase,
    {
      provide: ANALYTICS_QUERY_PORT,
      useClass: PrismaAnalyticsQuery,
    },
  ],
  exports: [],
})
export class AnalyticsModule {}
