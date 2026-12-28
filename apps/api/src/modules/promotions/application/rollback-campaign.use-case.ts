import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
  CAMPAIGN_TRANSITION_PORT,
  CAMPAIGNS_REPOSITORY_PORT,
  CampaignsRepositoryPort,
  CampaignTransitionPort,
  CampaignTransitionResult,
} from './promotions.ports';

/** Payload JSON público de `POST promotions/campaigns/:id/rollback` (sin cambios). */
export type CampaignRollbackResponse = CampaignTransitionResult & {
  message: string;
};

/**
 * G-04 — Caso de uso de rollback de emergencia: carga la campaña con sus
 * items, delega la transición de estado en el puerto de transiciones (el
 * módulo sigue en pausa: solo registro en PostgreSQL) y arma la respuesta
 * con el mensaje exacto del contrato HTTP original.
 */
@Injectable()
export class RollbackCampaignUseCase {
  constructor(
    @Inject(CAMPAIGNS_REPOSITORY_PORT)
    private readonly campaigns: CampaignsRepositoryPort,
    @Inject(CAMPAIGN_TRANSITION_PORT)
    private readonly transitions: CampaignTransitionPort,
  ) {}

  async execute(campaignId: string): Promise<CampaignRollbackResponse> {
    const campaign = await this.campaigns.findByIdWithItems(campaignId);
    if (!campaign) {
      throw new BadRequestException('Campaña no encontrada.');
    }

    const transition = await this.transitions.rollbackCampaign(
      campaign,
      'MANUAL_EMERGENCY_ROLLBACK',
    );

    return {
      ...transition,
      message: `Rollback de "${campaign.name}" registrado en PostgreSQL (módulo en pausa: no se modificaron precios en Shopify).`,
    };
  }
}
