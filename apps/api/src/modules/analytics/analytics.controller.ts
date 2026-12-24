import { Controller, Get, UseGuards, Query } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/infrastructure/guards/jwt-auth.guard';
import { GetAnalyticsSummaryUseCase } from './application/get-analytics-summary.use-case';

/**
 * G-04 — Controlador delgado de analítica: resuelve el query param,
 * delega en el caso de uso y devuelve su payload tal cual. Todas las
 * lecturas SQL y las reglas de negocio (KPIs, clasificación de tallas)
 * viven en `application/` y `domain/`. Contrato HTTP intacto:
 * `GET analytics/summary?period=` bajo JwtAuthGuard.
 */
@Controller('analytics')
@UseGuards(JwtAuthGuard)
export class AnalyticsController {
  constructor(
    private readonly getAnalyticsSummary: GetAnalyticsSummaryUseCase,
  ) {}

  @Get('summary')
  async getSummary(@Query('period') period?: string) {
    return this.getAnalyticsSummary.execute(period);
  }
}
