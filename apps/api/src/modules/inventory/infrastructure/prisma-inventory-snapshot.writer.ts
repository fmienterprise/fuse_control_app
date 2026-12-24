import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import {
  AdjustmentRecordInput,
  InventorySnapshotWritePort,
  PublishRecordInput,
} from '../application/inventory.ports';

/**
 * Adaptador Prisma del puerto de escritura en `inventory_snapshots` (G-04):
 * conserva el SQL exacto (UPDATE de columnas fuse_adjusted_* y fuse_publish_*)
 * y el guard ADD-ONLY best-effort de columnas que ejecutaba el controlador.
 */
@Injectable()
export class PrismaInventorySnapshotWriter implements InventorySnapshotWritePort {
  private fuseColumnsEnsured = false;

  constructor(private readonly prisma: PrismaService) {}

  async ensureFuseColumns(): Promise<void> {
    if (this.fuseColumnsEnsured) return;
    this.fuseColumnsEnsured = true;
    const rawUnsafe = (this.prisma as any)?.$executeRawUnsafe;
    if (typeof rawUnsafe !== 'function') return;
    try {
      await rawUnsafe.call(
        this.prisma,
        `ALTER TABLE inventory_snapshots ` +
          `ADD COLUMN IF NOT EXISTS fuse_adjusted_qty INTEGER, ` +
          `ADD COLUMN IF NOT EXISTS fuse_previous_qty INTEGER, ` +
          `ADD COLUMN IF NOT EXISTS fuse_adjustment_reason TEXT, ` +
          `ADD COLUMN IF NOT EXISTS fuse_adjusted_by TEXT, ` +
          `ADD COLUMN IF NOT EXISTS fuse_adjusted_at TIMESTAMP(3), ` +
          `ADD COLUMN IF NOT EXISTS fuse_publish_action TEXT, ` +
          `ADD COLUMN IF NOT EXISTS fuse_publish_target_qty INTEGER, ` +
          `ADD COLUMN IF NOT EXISTS fuse_published_by TEXT, ` +
          `ADD COLUMN IF NOT EXISTS fuse_published_at TIMESTAMP(3)`,
      );
    } catch {
      // Best-effort ADD-ONLY column guard
    }
  }

  async recordAdjustment(input: AdjustmentRecordInput): Promise<void> {
    if (typeof (this.prisma as any).$executeRaw !== 'function') return;
    await (this.prisma as any).$executeRaw`
        UPDATE inventory_snapshots
           SET fuse_adjusted_qty = ${input.quantity},
               fuse_previous_qty = ${input.previousQuantity},
               fuse_adjustment_reason = ${input.reason},
               fuse_adjusted_by = ${input.by},
               fuse_adjusted_at = ${input.at}
         WHERE "shopifyVariantId" = ${input.shopifyVariantId}
      `;
  }

  async recordPublish(input: PublishRecordInput): Promise<void> {
    if (typeof (this.prisma as any).$executeRaw !== 'function') return;
    await (this.prisma as any).$executeRaw`
        UPDATE inventory_snapshots
           SET fuse_publish_action = ${input.action},
               fuse_publish_target_qty = ${input.targetQuantity},
               fuse_published_by = ${input.by},
               fuse_published_at = ${input.at}
         WHERE "shopifyVariantId" = ${input.shopifyVariantId}
      `;
  }
}
