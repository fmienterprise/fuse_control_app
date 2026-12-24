import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import {
  CampaignRecord,
  CampaignsRepositoryPort,
  CreateCampaignInput,
  CreatedCampaignRecord,
  VariantMappingRecord,
} from '../application/promotions.ports';

/**
 * Adaptador Prisma del puerto de campañas: conserva exactamente las consultas
 * que antes vivían en `promotions.controller.ts` (include de
 * items/variantMapping, orden por fecha, lookup de SKUs por bsale/shopify y
 * creación con snapshot de items) para que el JSON de la API no cambie (G-04).
 */
@Injectable()
export class PrismaCampaignsRepository implements CampaignsRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  findManyWithItems(): Promise<CampaignRecord[]> {
    return this.prisma.campaign.findMany({
      include: {
        items: {
          include: { variantMapping: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  findByIdWithItems(id: string): Promise<CampaignRecord | null> {
    return this.prisma.campaign.findUnique({
      where: { id },
      include: {
        items: {
          include: { variantMapping: true },
        },
      },
    });
  }

  findVariantMappingsBySkus(skus: string[]): Promise<VariantMappingRecord[]> {
    return this.prisma.variantMapping.findMany({
      where: {
        OR: [{ bsaleSku: { in: skus } }, { shopifySku: { in: skus } }],
      },
    });
  }

  createCampaignWithItems(
    input: CreateCampaignInput,
  ): Promise<CreatedCampaignRecord> {
    return this.prisma.campaign.create({
      data: {
        name: input.name,
        startAt: input.startAt,
        endAt: input.endAt,
        status: input.status,
        createdBy: input.createdBy,
        items: {
          create: input.items,
        },
      },
      include: { items: true },
    });
  }
}
