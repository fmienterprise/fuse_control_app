import { Module } from '@nestjs/common';
import { PromotionsController } from './infrastructure/promotions.controller';
import { PromotionScheduler } from './infrastructure/promotion-scheduler';
import { PrismaCampaignsRepository } from './infrastructure/prisma-campaigns.repository';
import {
  CAMPAIGN_TRANSITION_PORT,
  CAMPAIGNS_REPOSITORY_PORT,
} from './application/promotions.ports';
import { ListCampaignsUseCase } from './application/list-campaigns.use-case';
import { UploadCampaignUseCase } from './application/upload-campaign.use-case';
import { RollbackCampaignUseCase } from './application/rollback-campaign.use-case';
import { ActivateCampaignUseCase } from './application/activate-campaign.use-case';
import { PrismaService } from '../../shared/infrastructure/prisma.service';
import { AuthModule } from '../auth/auth.module';

@Module({
  imports: [AuthModule],
  controllers: [PromotionsController],
  providers: [
    PrismaService,
    // El scheduler sigue siendo el único dueño de las transiciones de
    // estado (cron + registro en PostgreSQL); el puerto apunta a la MISMA
    // instancia para no duplicar el cron.
    PromotionScheduler,
    {
      provide: CAMPAIGN_TRANSITION_PORT,
      useExisting: PromotionScheduler,
    },
    PrismaCampaignsRepository,
    {
      provide: CAMPAIGNS_REPOSITORY_PORT,
      useExisting: PrismaCampaignsRepository,
    },
    ListCampaignsUseCase,
    UploadCampaignUseCase,
    RollbackCampaignUseCase,
    ActivateCampaignUseCase,
  ],
  exports: [PromotionScheduler],
})
export class PromotionsModule {}
