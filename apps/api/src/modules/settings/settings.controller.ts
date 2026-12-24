import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/infrastructure/guards/roles.guard';
import { Roles } from '../auth/infrastructure/decorators/roles.decorator';
import { UserRole } from '@fuse/shared-types';
import {
  ListAuditLogResponse,
  ListAuditLogUseCase,
} from './application/list-audit-log.use-case';

/**
 * G-04 — Controlador delgado: resuelve los crudos de la query y delega en el
 * caso de uso; ya no toca Prisma ni calcula la paginación.
 *
 * `GET settings/audit?page=&pageSize=` — contrato idéntico al original:
 * ruta, guards, roles (SUPER_ADMIN/OWNER), parámetros y JSON de respuesta.
 */
@Controller('settings')
@UseGuards(JwtAuthGuard, RolesGuard)
export class SettingsController {
  constructor(private readonly listAuditLog: ListAuditLogUseCase) {}

  /** Registro de auditoría visible para SUPER_ADMIN (Sa) y OWNER (Ow). */
  @Get('audit')
  @Roles(UserRole.SUPER_ADMIN, UserRole.OWNER)
  getAudit(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ): Promise<ListAuditLogResponse> {
    return this.listAuditLog.execute(page, pageSize);
  }
}
