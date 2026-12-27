import { Controller, Get, Post, UseGuards, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { UserRole } from '@fuse/shared-types';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/infrastructure/guards/roles.guard';
import { Roles } from '../../auth/infrastructure/decorators/roles.decorator';
import { ListMappingsUseCase } from '../application/list-mappings.use-case';
import { GetMappingReportUseCase } from '../application/get-mapping-report.use-case';
import { SyncCatalogUseCase } from '../application/sync-catalog.use-case';

/** Los 4 roles: /mappings (lista) se lee desde overview para todos. */
const ALL_ROLES = [UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR, UserRole.CATALOG];
/** La página de homologación de la V1 no muestra el reporte a OPERATOR. */
const CATALOG_READ_ROLES = [UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.CATALOG];
/** sync-catalog es mutación de catálogo: solo ADMIN (A1, sin CATALOG). */
const ADMIN_ROLES = [UserRole.SUPER_ADMIN, UserRole.OWNER];

/**
 * Controlador fino de homologación de SKUs (G-04): solo traduce HTTP ⇄ caso
 * de uso. La consulta, el reporte CSV y la sincronización viven en la capa de
 * aplicación; el contrato REST (rutas, guard, params, payloads y cabeceras)
 * es idéntico al original. A1: RolesGuard + @Roles por endpoint.
 */
@Controller('catalog-mappings')
@UseGuards(JwtAuthGuard, RolesGuard)
export class CatalogMappingController {
  constructor(
    private readonly listMappings: ListMappingsUseCase,
    private readonly getMappingReport: GetMappingReportUseCase,
    private readonly syncCatalogUseCase: SyncCatalogUseCase,
  ) {}

  @Get()
  @Roles(...ALL_ROLES)
  async getMappings(@Query('status') status?: string, @Query('search') search?: string) {
    return this.listMappings.execute({ status, search });
  }

  @Get('report')
  @Roles(...CATALOG_READ_ROLES)
  async getReport(@Res({ passthrough: true }) res?: Response): Promise<string> {
    const { csv, filename } = await this.getMappingReport.execute();

    if (res && typeof res.setHeader === 'function') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    }

    return csv;
  }

  @Post('sync-catalog')
  @Roles(...ADMIN_ROLES)
  async syncCatalog() {
    return this.syncCatalogUseCase.execute();
  }
}
