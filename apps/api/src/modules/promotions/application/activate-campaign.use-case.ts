import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
  CAMPAIGN_TRANSITION_PORT,
  CAMPAIGNS_REPOSITORY_PORT,
  CampaignsRepositoryPort,
  CampaignTransitionPort,
  CampaignTransitionResult,
} from './promotions.ports';

/** Payload JSON público de `POST promotions/campaigns/:id/activate` (sin cambios). */
export type CampaignActivateResponse = CampaignTransitionResult & {
  message: string;
};

/**
 * G-04 — Caso de uso de activación manual: carga la campaña con sus items,
 * delega la transición de estado en el puerto de transiciones (el módulo
 * sigue en pausa: solo registro en PostgreSQL) y arma la respuesta con el
 * mensaje exacto del contrato HTTP original.
 */
@Injectable()
export class ActivateCampaignUseCase {
  constructor(
    @Inject(CAMPAIGNS_REPOSITORY_PORT)
    private readonly campaigns: CampaignsRepositoryPort,
    @Inject(CAMPAIGN_TRANSITION_PORT)
    private readonly transitions: CampaignTransitionPort,
  ) {}

  async execute(campaignId: string): Promise<CampaignActivateResponse> {
    const campaign = await this.campaigns.findByIdWithItems(campaignId);
    if (!campaign) {
      throw new BadRequestException('Campaña no encontrada.');
    }

    // A6 — respeta las fechas: una campaña vencida no se puede activar.
    const endAt = new Date(campaign.endAt);
    if (!Number.isNaN(endAt.getTime()) && endAt.getTime() <= Date.now()) {
      throw new BadRequestException(
        `CAMPAIGN_EXPIRED: la campaña "${campaign.name}" venció el ${endAt.toISOString()}; no se puede activar.`,
      );
    }

    const transition = await this.transitions.activateCampaign(campaign);

    return {
      ...transition,
      message: `Activación de "${campaign.name}" registrada en PostgreSQL (módulo en pausa: no se modificaron precios en Shopify).`,
    };
  }
}
