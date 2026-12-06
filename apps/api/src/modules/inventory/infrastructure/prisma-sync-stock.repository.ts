import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import {
  SyncStockRepositories,
  MappingItem,
} from '../application/sync-office-stock.use-case';

@Injectable()
export class PrismaSyncStockRepository implements SyncStockRepositories {
  constructor(private readonly prisma: PrismaService) {}

  async getMappingsWithGroups(): Promise<MappingItem[]> {
    const records = await this.prisma.variantMapping.findMany({
      include: {
        sharedGroup: true,
      },
    });

    return records.map((r) => ({
      shopifyVariantId: r.shopifyVariantId,
      shopifyInventoryItemId: r.shopifyInventoryItemId,
      bsaleVariantId: r.bsaleVariantId,
      sharedGroup: r.sharedGroup
        ? {
            groupId: r.sharedGroup.id,
            totalPhysicalAvailable: 0, // Se calcula dinámicamente con el stock de BSale
            totalSharedMembers: r.sharedGroup.memberCount,
            allocatedCap: 1, // Estrategia por defecto de reparto equitativo
          }
        : null,
    }));
  }

  async getUnfulfilledPaidReservations(): Promise<Map<number, number>> {
    // Consulta órdenes en curso que aún no tienen dispatch físico en almacén
    const activeOrders = await this.prisma.orderJournal.findMany({
      where: {
        state: { in: ['RECEIVED', 'VALIDATED', 'MAY_WRITE', 'COMPLETED'] },
        createdAt: { gte: new Date(Date.now() - 48 * 60 * 60 * 1000) }, // Últimas 48 horas
      },
      include: {
        lines: true,
      },
    });

    const reservations = new Map<number, number>();
    for (const order of activeOrders) {
      for (const line of order.lines) {
        if (line.isShippingService) continue;
        // bsaleVariantId <= 0 es centinela "sin mapear a BSale"; agrupar por 0
        // multiplicaría esas unidades sobre todas las variantes sin homologar.
        if (!Number.isFinite(line.bsaleVariantId) || line.bsaleVariantId <= 0) continue;
        const current = reservations.get(line.bsaleVariantId) || 0;
        reservations.set(line.bsaleVariantId, current + line.quantity);
      }
    }

    return reservations;
  }

  async saveSnapshots(
    snapshots: Array<{
      shopifyVariantId: string;
      bsaleAvailable: number;
      reservedPending: number;
      effectiveTarget: number;
      shopifyPublished: number;
    }>,
  ): Promise<void> {
    for (const s of snapshots) {
      await this.prisma.inventorySnapshot.upsert({
        where: { shopifyVariantId: s.shopifyVariantId },
        update: {
          bsaleOfficeAvailable: s.bsaleAvailable,
          reservedUnfulfilledQty: s.reservedPending,
          effectiveTargetQty: s.effectiveTarget,
          shopifyPublishedQty: s.shopifyPublished,
          lastSyncedAt: new Date(),
        },
        create: {
          shopifyVariantId: s.shopifyVariantId,
          bsaleOfficeAvailable: s.bsaleAvailable,
          reservedUnfulfilledQty: s.reservedPending,
          effectiveTargetQty: s.effectiveTarget,
          shopifyPublishedQty: s.shopifyPublished,
          lastSyncedAt: new Date(),
        },
      });
    }
  }
}
