import { Controller, Get, Post, UseGuards, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { ListMappingsUseCase } from '../application/list-mappings.use-case';
import { GetMappingReportUseCase } from '../application/get-mapping-report.use-case';
import { SyncCatalogUseCase } from '../application/sync-catalog.use-case';

/**
 * Controlador fino de homologación de SKUs (G-04): solo traduce HTTP ⇄ caso
 * de uso. La consulta, el reporte CSV y la sincronización viven en la capa de
 * aplicación; el contrato REST (rutas, guard, params, payloads y cabeceras)
 * es idéntico al original.
 */
@Controller('catalog-mappings')
@UseGuards(JwtAuthGuard)
export class CatalogMappingController {
  constructor(
    private readonly listMappings: ListMappingsUseCase,
    private readonly getMappingReport: GetMappingReportUseCase,
    private readonly syncCatalogUseCase: SyncCatalogUseCase,
  ) {}

  @Get()
  async getMappings(@Query('status') status?: string, @Query('search') search?: string) {
    return this.listMappings.execute({ status, search });
  }

  @Get('report')
  async getReport(@Res({ passthrough: true }) res?: Response): Promise<string> {
    const { csv, filename } = await this.getMappingReport.execute();

    if (res && typeof res.setHeader === 'function') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    }

    return csv;
  }

  @Post('sync-catalog')
  async syncCatalog() {
    return this.syncCatalogUseCase.execute();
  }
}
