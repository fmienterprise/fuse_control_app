import { Module } from '@nestjs/common';
import { SettingsController } from './settings.controller';
import { PrismaService } from '../../shared/infrastructure/prisma.service';
import { AuthModule } from '../auth/auth.module';
import {
  AUDIT_LOG_READ_PORT,
  ListAuditLogUseCase,
} from './application/list-audit-log.use-case';
import { PrismaAuditLogRepository } from './infrastructure/prisma-audit-log.repository';

/**
 * Registro de auditoría de administración. La lectura de `audit_logs` entra
 * por el puerto `AUDIT_LOG_READ_PORT` (adaptador Prisma) que consume
 * `ListAuditLogUseCase`; el controlador solo enruta.
 */
@Module({
  imports: [AuthModule],
  controllers: [SettingsController],
  providers: [
    PrismaService,
    ListAuditLogUseCase,
    {
      provide: AUDIT_LOG_READ_PORT,
      useClass: PrismaAuditLogRepository,
    },
  ],
})
export class SettingsModule {}
