import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { PromotionCampaignEngine } from '../domain/promotions-engine';
import { CampaignStatus } from '@fuse/shared-types';

export interface CampaignTransitionResult {
  campaignId: string;
  status: CampaignStatus;
  variantsCount: number;
  appliedInStore: false;
  storeSyncStatus: 'PAUSED_NOT_APPLIED';
  reason: string;
}

@Injectable()
export class PromotionScheduler {
  private readonly logger = new Logger(PromotionScheduler.name);
  private readonly engine = new PromotionCampaignEngine();

  constructor(private readonly prisma: PrismaService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async handleMinuteTick() {
    const now = new Date();

    // 1. Activar campañas cuya hora de inicio haya llegado (solo registro local; módulo en pausa)
    const campaignsToActivate = await this.prisma.campaign.findMany({
      where: {
        status: CampaignStatus.SCHEDULED,
        startAt: { lte: now },
        endAt: { gt: now },
      },
      include: {
        items: {
          include: { variantMapping: true },
        },
      },
    });

    for (const c of campaignsToActivate) {
      await this.activateCampaign(c);
    }

    // 2. Ejecutar rollback automático de campañas vencidas (solo registro local; módulo en pausa)
    const campaignsToClose = await this.prisma.campaign.findMany({
      where: {
        status: CampaignStatus.ACTIVE,
        endAt: { lte: now },
      },
      include: {
        items: {
          include: { variantMapping: true },
        },
      },
    });

    for (const c of campaignsToClose) {
      await this.rollbackCampaign(c, 'AUTO_EXPIRED_ROLLBACK');
    }
  }

  async activateCampaign(campaign: any): Promise<CampaignTransitionResult> {
    this.logger.log(
      `[CAMPAIGN] Registrando activación local de campaña "${campaign.name}" (ID: ${campaign.id})...`,
    );

    const items = (campaign.items || []).map((i: any) => ({
      shopifyVariantId: i.variantMapping.shopifyVariantId,
      sku: i.variantMapping.bsaleSku,
      originalPrice: Number(i.originalPricePen),
      salePrice: Number(i.salePricePen),
    }));

    const payload = this.engine.buildActivationPayload(items);
    const reason =
      'Módulo de promociones en pausa: estado registrado en PostgreSQL sin ejecutar mutación de precios en Shopify.';

    await this.prisma.campaign.update({
      where: { id: campaign.id },
      data: { status: CampaignStatus.ACTIVE },
    });
    this.logger.warn(
      `[CAMPAIGN] Campaña "${campaign.name}" marcada como ACTIVE solo en PostgreSQL (${payload.length} variantes preparadas, appliedInStore=false). ${reason}`,
    );

    return {
      campaignId: campaign.id,
      status: CampaignStatus.ACTIVE,
      variantsCount: payload.length,
      appliedInStore: false,
      storeSyncStatus: 'PAUSED_NOT_APPLIED',
      reason,
    };
  }

  async rollbackCampaign(
    campaign: any,
    triggerReason = 'MANUAL_EMERGENCY_ROLLBACK',
  ): Promise<CampaignTransitionResult> {
    this.logger.log(
      `[CAMPAIGN] Registrando rollback local de "${campaign.name}" (Motivo: ${triggerReason})...`,
    );

    const items = (campaign.items || []).map((i: any) => ({
      shopifyVariantId: i.variantMapping.shopifyVariantId,
      sku: i.variantMapping.bsaleSku,
      originalPrice: Number(i.originalPricePen),
      salePrice: Number(i.salePricePen),
    }));

    const rollbackPayload = this.engine.buildRollbackPayload(items);
    const reason = `Módulo de promociones en pausa (${triggerReason}): estado registrado en PostgreSQL sin restaurar precios en Shopify.`;

    await this.prisma.campaign.update({
      where: { id: campaign.id },
      data: { status: CampaignStatus.ROLLED_BACK },
    });
    this.logger.warn(
      `[CAMPAIGN] Campaña "${campaign.name}" marcada como ROLLED_BACK solo en PostgreSQL (${rollbackPayload.length} variantes preparadas, appliedInStore=false). ${reason}`,
    );

    return {
      campaignId: campaign.id,
      status: CampaignStatus.ROLLED_BACK,
      variantsCount: rollbackPayload.length,
      appliedInStore: false,
      storeSyncStatus: 'PAUSED_NOT_APPLIED',
      reason,
    };
  }
}
