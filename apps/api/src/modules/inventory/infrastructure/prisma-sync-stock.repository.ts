import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { COMMERCIAL_STOCK_CAP } from '../domain/effective-stock-policy';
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
            totalPhysicalAvailable: 0,
            totalSharedMembers: r.sharedGroup.memberCount,
            allocatedCap: COMMERCIAL_STOCK_CAP,
          }
        : null,
    }));
  }

  async getUnfulfilledPaidReservations(): Promise<Map<number, number>> {
    // Paid orders not yet emitted in BSale (once COMPLETED, BSale already deducts
    // stock on emission). Includes REVIEW_REQUIRED paused due to INSUFFICIENT_BSALE_STOCK
    // so provisional/simulated launch stock still decrements accurately.
    const activeOrders = await this.prisma.orderJournal.findMany({
      where: {
        createdAt: { gte: new Date(Date.now() - 48 * 60 * 60 * 1000) },
        OR: [
          { state: { in: ['RECEIVED', 'VALIDATED', 'MAY_WRITE'] } },
          { state: 'REVIEW_REQUIRED', errorCode: 'INSUFFICIENT_BSALE_STOCK' },
        ],
      },
      include: {
        lines: true,
      },
    });

    // Shopify order lines often persist bsaleVariantId = 0 until emission; resolve
    // via variantMapping using shopifyVariantId so paid reservations are never dropped.
    const unresolvedShopifyIds = new Set<string>();
    for (const order of activeOrders) {
      for (const line of order.lines) {
        if (line.isShippingService) continue;
        if ((!Number.isFinite(line.bsaleVariantId) || line.bsaleVariantId <= 0) && line.shopifyVariantId) {
          unresolvedShopifyIds.add(line.shopifyVariantId);
        }
      }
    }

    const bsaleIdByShopifyVariant = new Map<string, number>();
    if (unresolvedShopifyIds.size > 0) {
      const mappings = await this.prisma.variantMapping.findMany({
        where: { shopifyVariantId: { in: Array.from(unresolvedShopifyIds) } },
        select: { shopifyVariantId: true, bsaleVariantId: true },
      });
      for (const m of mappings) {
        if (Number.isFinite(m.bsaleVariantId) && m.bsaleVariantId > 0) {
          bsaleIdByShopifyVariant.set(m.shopifyVariantId, m.bsaleVariantId);
        }
      }
    }

    const reservations = new Map<number, number>();
    for (const order of activeOrders) {
      for (const line of order.lines) {
        if (line.isShippingService) continue;
        const resolvedBsaleId =
          Number.isFinite(line.bsaleVariantId) && line.bsaleVariantId > 0
            ? line.bsaleVariantId
            : (line.shopifyVariantId ? (bsaleIdByShopifyVariant.get(line.shopifyVariantId) ?? 0) : 0);
        // bsaleVariantId <= 0 is the sentinel for unmapped variants; never aggregate under 0.
        if (!Number.isFinite(resolvedBsaleId) || resolvedBsaleId <= 0) continue;
        const current = reservations.get(resolvedBsaleId) || 0;
        reservations.set(resolvedBsaleId, current + line.quantity);
      }
    }

    return reservations;
  }

  async getLaunchSalesSince(since: Date, bsaleVariantIds: number[]): Promise<Map<number, number>> {
    const targetSet = new Set(bsaleVariantIds.filter((id) => Number.isFinite(id) && id > 0));
    const totals = new Map<number, number>();
    if (targetSet.size === 0) return totals;

    const mappings = await this.prisma.variantMapping.findMany({
      where: { bsaleVariantId: { in: Array.from(targetSet) } },
      select: { shopifyVariantId: true, bsaleVariantId: true },
    });
    const bsaleByShopify = new Map<string, number>();
    for (const m of mappings) {
      bsaleByShopify.set(m.shopifyVariantId, m.bsaleVariantId);
    }

    const orders = await this.prisma.orderJournal.findMany({
      where: {
        createdAt: { gte: since },
        state: { not: 'FAILED' },
      },
      include: { lines: true },
    });

    for (const order of orders) {
      for (const line of order.lines) {
        if (line.isShippingService) continue;
        const resolvedBsaleId =
          Number.isFinite(line.bsaleVariantId) && line.bsaleVariantId > 0
            ? line.bsaleVariantId
            : (line.shopifyVariantId ? (bsaleByShopify.get(line.shopifyVariantId) ?? 0) : 0);
        if (!targetSet.has(resolvedBsaleId)) continue;
        totals.set(resolvedBsaleId, (totals.get(resolvedBsaleId) ?? 0) + line.quantity);
      }
    }

    return totals;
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
