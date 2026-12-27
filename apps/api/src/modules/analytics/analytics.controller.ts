import { Controller, Get, UseGuards, Query } from '@nestjs/common';
import { UserRole } from '@fuse/shared-types';
import { JwtAuthGuard } from '../auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/infrastructure/guards/roles.guard';
import { Roles } from '../auth/infrastructure/decorators/roles.decorator';
import { GetAnalyticsSummaryUseCase } from './application/get-analytics-summary.use-case';

/** Roles que la V1 muestra en /analytics (navigation.config: sin CATALOG). */
const VENTAS_ROLES = [UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR];

/**
 * G-04 — Controlador delgado de analítica: resuelve el query param,
 * delega en el caso de uso y devuelve su payload tal cual. Todas las
 * lecturas SQL y las reglas de negocio (KPIs, clasificación de tallas)
 * viven en `application/` y `domain/`. Contrato HTTP intacto:
 * `GET analytics/summary?period=` bajo JwtAuthGuard + RolesGuard (A1).
 */
@Controller('analytics')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AnalyticsController {
  constructor(
    private readonly getAnalyticsSummary: GetAnalyticsSummaryUseCase,
  ) {}

  @Get('summary')
  @Roles(...VENTAS_ROLES)
  async getSummary(@Query('period') period?: string) {
    return this.getAnalyticsSummary.execute(period);
  }
}
