import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import {
  AuditLogPageQuery,
  AuditLogReadPort,
  AuditLogRow,
} from '../application/list-audit-log.use-case';

/**
 * Adaptador Prisma del puerto de lectura de `audit_logs`: conserva el query
 * original del controlador (orden por fecha descendente, offset/limit y
 * `include` del usuario con `fullName`/`email`) para que el JSON de
 * `GET settings/audit` no cambie.
 */
@Injectable()
export class PrismaAuditLogRepository implements AuditLogReadPort {
  constructor(private readonly prisma: PrismaService) {}

  findPage({ skip, take }: AuditLogPageQuery): Promise<AuditLogRow[]> {
    return this.prisma.auditLog.findMany({
      orderBy: { createdAt: 'desc' },
      skip,
      take,
      include: { user: { select: { fullName: true, email: true } } },
    });
  }

  count(): Promise<number> {
    return this.prisma.auditLog.count();
  }
}
