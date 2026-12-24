import { Test } from '@nestjs/testing';
import { PromotionsModule } from './promotions.module';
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

/**
 * La compilación del grafo incluye AuthModule, cuyo JwtModule exige
 * JWT_SECRET; el spec pone un valor ficticio y lo restaura para no depender
 * del entorno de quien corre la suite.
 */
describe('PromotionsModule — composición hexagonal del módulo de promociones', () => {
  const previousSecret = process.env.JWT_SECRET;

  beforeAll(() => {
    process.env.JWT_SECRET = 'promotions-module-spec-fake-secret';
  });

  afterAll(() => {
    if (previousSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = previousSecret;
    }
  });

  it('compone el controlador con los 4 casos de uso y resuelve los puertos sobre sus adaptadores', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [PromotionsModule],
    }).compile();

    const controller = moduleRef.get(PromotionsController);
    expect(controller).toBeInstanceOf(PromotionsController);
    expect(moduleRef.get(ListCampaignsUseCase)).toBeInstanceOf(
      ListCampaignsUseCase,
    );
    expect(moduleRef.get(UploadCampaignUseCase)).toBeInstanceOf(
      UploadCampaignUseCase,
    );
    expect(moduleRef.get(RollbackCampaignUseCase)).toBeInstanceOf(
      RollbackCampaignUseCase,
    );
    expect(moduleRef.get(ActivateCampaignUseCase)).toBeInstanceOf(
      ActivateCampaignUseCase,
    );

    // Resuelve cada token de puerto: un provider ausente o con token distinto
    // revierte aquí antes de tocar la ruta.
    expect(moduleRef.get(CAMPAIGNS_REPOSITORY_PORT)).toBeInstanceOf(
      PrismaCampaignsRepository,
    );
    // El scheduler es el único dueño de las transiciones: el puerto y el
    // provider exportado deben ser la misma instancia (un solo cron).
    expect(moduleRef.get(CAMPAIGN_TRANSITION_PORT)).toBe(
      moduleRef.get(PromotionScheduler),
    );

    await moduleRef.close();
  });
});
