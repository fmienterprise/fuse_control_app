import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import {
  AdjustmentRecordInput,
  InventorySnapshotWritePort,
  PublishRecordInput,
} from '../application/inventory.ports';

/**
 * Adaptador Prisma del puerto de escritura en `inventory_snapshots` (G-04):
 * las columnas fuse_adjusted_* y fuse_publish_* están declaradas con su @map
 * exacto en `prisma/schema.prisma`, así que las escrituras son TIPADAS
 * (`inventorySnapshot.updateMany`) y el adaptador no contiene SQL crudo ni DDL
 * en runtime (DB-01/DB-08: el guard ADD-ONLY que creaba las columnas fuse_*
 * en tiempo de ejecución era redundante con el esquema y fue retirado).
 *
 * `updateMany` (y no `update`) conserva la semántica byte a byte del antiguo
 * `UPDATE inventory_snapshots SET … WHERE "shopifyVariantId" = …`: si no hay
 * fila que coincida actualiza 0 filas sin lanzar P2025.
 */
@Injectable()
export class PrismaInventorySnapshotWriter implements InventorySnapshotWritePort {
  constructor(private readonly prisma: PrismaService) {}

  async recordAdjustment(input: AdjustmentRecordInput): Promise<void> {
    await this.prisma.inventorySnapshot.updateMany({
      where: { shopifyVariantId: input.shopifyVariantId },
      data: {
        fuseAdjustedQty: input.quantity,
        fusePreviousQty: input.previousQuantity,
        fuseAdjustmentReason: input.reason,
        fuseAdjustedBy: input.by,
        fuseAdjustedAt: input.at,
      },
    });
  }

  async recordPublish(input: PublishRecordInput): Promise<void> {
    await this.prisma.inventorySnapshot.updateMany({
      where: { shopifyVariantId: input.shopifyVariantId },
      data: {
        fusePublishAction: input.action,
        fusePublishTargetQty: input.targetQuantity,
        fusePublishedBy: input.by,
        fusePublishedAt: input.at,
      },
    });
  }
}
