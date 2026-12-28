import { Inject, Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import { StockAuditEntry, StockAuditPort } from '../application/inventory.ports';

/**
 * Adaptador del puerto de auditoría de acciones de stock (G-04): prefiere el
 * `AuditLogWriter` compartido y, si no está inyectado, cae al create directo
 * sobre `audit_logs` con ipAddress default — el mismo fallback best-effort
 * del controlador original. Un fallo de auditoría nunca tumbe la operación.
 */
@Injectable()
export class InventoryAuditLogWriter implements StockAuditPort {
  constructor(
    @Optional()
    private readonly auditLogWriter: AuditLogWriter | null,
    private readonly prisma: PrismaService,
  ) {}

  async write(entry: StockAuditEntry): Promise<void> {
    if (this.auditLogWriter && typeof this.auditLogWriter.write === 'function') {
      await this.auditLogWriter.write(entry);
      return;
    }
    const auditCreate = (this.prisma as any)?.auditLog?.create;
    if (typeof auditCreate === 'function') {
      try {
        await auditCreate.call((this.prisma as any).auditLog, {
          data: {
            userId: entry.userId ?? null,
            actorRole: entry.actorRole,
            actionCode: entry.actionCode,
            targetRef: entry.targetRef,
            payloadDiff: entry.payloadDiff,
            ipAddress: '127.0.0.1',
          },
        });
      } catch {
        // Audit never breaks primary operation
      }
    }
  }
}
