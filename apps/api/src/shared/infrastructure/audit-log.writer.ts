import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from './prisma.service';

export interface AuditEntry {
  /** id del usuario de sesión cuando está disponible */
  userId?: string | null;
  actorRole: string;
  actionCode: string;
  /** ref objetivo — por convención: id del pedido */
  targetRef: string;
  payloadDiff?: Record<string, unknown>;
  ipAddress?: string;
}

/**
 * Escritor compartido de auditoría (audit_logs).
 * Slice 2 — HU-009: toda acción relevante queda registrada con actor,
 * acción, objetivo y un payload JSON pequeño.
 */
@Injectable()
export class AuditLogWriter {
  private readonly logger = new Logger(AuditLogWriter.name);

  constructor(private readonly prisma: PrismaService) {}

  async write(entry: AuditEntry) {
    try {
      return await this.prisma.auditLog.create({
        data: {
          userId: entry.userId ?? null,
          actorRole: entry.actorRole,
          actionCode: entry.actionCode,
          targetRef: entry.targetRef,
          payloadDiff: (entry.payloadDiff ?? undefined) as Prisma.InputJsonValue | undefined,
          // ipAddress es NOT NULL en audit_logs
          ipAddress: entry.ipAddress || '127.0.0.1',
        },
      });
    } catch (err) {
      // La auditoría nunca debe tumbar la operación principal.
      this.logger.error(
        `No se pudo persistir audit_logs (${entry.actionCode} → ${entry.targetRef}): ${err}`,
      );
      return null;
    }
  }
}
