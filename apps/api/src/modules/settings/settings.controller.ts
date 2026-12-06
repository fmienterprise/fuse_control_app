import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/infrastructure/guards/roles.guard';
import { Roles } from '../auth/infrastructure/decorators/roles.decorator';
import { UserRole } from '@fuse/shared-types';
import { PrismaService } from '../../shared/infrastructure/prisma.service';

const DEFAULT_PAGE_SIZE = 25;

@Controller('settings')
@UseGuards(JwtAuthGuard, RolesGuard)
export class SettingsController {
  constructor(private readonly prisma: PrismaService) {}

  /** Registro de auditoría visible para SUPER_ADMIN (Sa) y OWNER (Ow). */
  @Get('audit')
  @Roles(UserRole.SUPER_ADMIN, UserRole.OWNER)
  async getAudit(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const pageNum = Math.max(1, Number(page) || 1);
    const sizeNum = Math.min(100, Math.max(1, Number(pageSize) || DEFAULT_PAGE_SIZE));

    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        orderBy: { createdAt: 'desc' },
        skip: (pageNum - 1) * sizeNum,
        take: sizeNum,
        include: { user: { select: { fullName: true, email: true } } },
      }),
      this.prisma.auditLog.count(),
    ]);

    return {
      items: items.map((row) => ({
        id: row.id,
        createdAt: row.createdAt,
        actorRole: row.actorRole,
        actionCode: row.actionCode,
        targetRef: row.targetRef,
        payloadDiff: row.payloadDiff,
        actorName: row.user?.fullName ?? null,
        actorEmail: row.user?.email ?? null,
      })),
      total,
      page: pageNum,
      pageSize: sizeNum,
      totalPages: Math.max(1, Math.ceil(total / sizeNum)),
    };
  }
}
