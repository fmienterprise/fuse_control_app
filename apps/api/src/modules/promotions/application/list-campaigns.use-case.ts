import { Inject, Injectable } from '@nestjs/common';
import { STORE_SYNC_PAUSED_REASON } from './promotions.constants';
import {
  CAMPAIGNS_REPOSITORY_PORT,
  CampaignRecord,
  CampaignsRepositoryPort,
} from './promotions.ports';

/** Item del JSON de `GET promotions/campaigns` (contrato sin cambios). */
export interface CampaignListItem extends CampaignRecord {
  appliedInStore: false;
  storeSyncStatus: 'PAUSED_NOT_APPLIED';
  storeSyncReason: string;
}

/** Payload JSON público de `GET promotions/campaigns` (contrato sin cambios). */
export type ListCampaignsResponse = CampaignListItem[];

/**
 * G-04 — Caso de uso de listado de campañas: consulta el puerto con el
 * `include` de items/variantMapping y el orden por fecha descendente que
 * tenía el controlador, y marca cada campaña con el estado honesto del
 * módulo en pausa (sin tocar Shopify).
 */
@Injectable()
export class ListCampaignsUseCase {
  constructor(
    @Inject(CAMPAIGNS_REPOSITORY_PORT)
    private readonly campaigns: CampaignsRepositoryPort,
  ) {}

  async execute(): Promise<ListCampaignsResponse> {
    const campaigns = await this.campaigns.findManyWithItems();

    return campaigns.map((campaign) => ({
      ...campaign,
      appliedInStore: false,
      storeSyncStatus: 'PAUSED_NOT_APPLIED' as const,
      storeSyncReason: STORE_SYNC_PAUSED_REASON,
    }));
  }
}
