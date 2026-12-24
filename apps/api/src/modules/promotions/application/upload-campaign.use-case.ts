import {
  BadRequestException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthUser, CampaignStatus } from '@fuse/shared-types';
import { ExcelCampaignParser, matchCampaignItems } from '../domain/promotions-engine';
import { STORE_SYNC_PAUSED_REASON } from './promotions.constants';
import {
  CAMPAIGNS_REPOSITORY_PORT,
  CampaignsRepositoryPort,
} from './promotions.ports';

/** Body JSON de `POST promotions/campaigns/upload` (contrato sin cambios). */
export interface UploadCampaignBody {
  name: string;
  startAt: string;
  endAt: string;
  rows: Array<{ sku: string; salePrice: number; originalPrice: number }>;
}

/** Payload JSON público de `POST promotions/campaigns/upload` (sin cambios). */
export interface UploadCampaignResponse {
  campaignId: string;
  name: string;
  createdBy: string;
  validItemsCount: number;
  rejectedCount: number;
  appliedInStore: false;
  storeSyncStatus: 'PAUSED_NOT_APPLIED';
  reason: string;
  message: string;
}

/**
 * G-04 — Caso de uso de alta de campaña: valida el body, aplica el parser de
 * dominio (RN-301), homologa los SKUs con el catálogo (regla de dominio
 * `matchCampaignItems`), persiste la campaña SCHEDULED con su snapshot de
 * items y responde con el estado honesto del módulo en pausa. Los mensajes de
 * error son idénticos a los del contrato HTTP original.
 */
@Injectable()
export class UploadCampaignUseCase {
  private readonly parser = new ExcelCampaignParser();

  constructor(
    @Inject(CAMPAIGNS_REPOSITORY_PORT)
    private readonly campaigns: CampaignsRepositoryPort,
  ) {}

  async execute(
    body: UploadCampaignBody,
    user?: AuthUser,
  ): Promise<UploadCampaignResponse> {
    const createdBy =
      user?.fullName?.trim() || user?.email?.trim() || user?.id?.trim();
    if (!createdBy) {
      throw new UnauthorizedException(
        'Usuario autenticado requerido para registrar una campaña.',
      );
    }

    if (!body.name || !body.startAt || !body.endAt || !body.rows || body.rows.length === 0) {
      throw new BadRequestException(
        'Datos incompletos de campaña o filas de Excel vacías.',
      );
    }

    // 1. Validar filas con el parser de dominio (RN-301)
    const parsed = this.parser.parseRows(body.rows);
    if (parsed.valid.length === 0) {
      throw new BadRequestException(
        'Ninguna fila del archivo contiene precios de oferta válidos.',
      );
    }

    // 2. Mapear SKUs con variantMappings en PostgreSQL (regla de dominio)
    const mappings = await this.campaigns.findVariantMappingsBySkus(
      parsed.valid.map((v) => v.sku),
    );
    const itemsToCreate = matchCampaignItems(parsed.valid, mappings);

    if (itemsToCreate.length === 0) {
      throw new BadRequestException(
        'Los SKUs del archivo no coinciden con ninguna prenda homologada en el catálogo.',
      );
    }

    // 3. Crear campaña y snapshot en PostgreSQL
    const campaign = await this.campaigns.createCampaignWithItems({
      name: body.name,
      startAt: new Date(body.startAt),
      endAt: new Date(body.endAt),
      status: CampaignStatus.SCHEDULED,
      createdBy,
      items: itemsToCreate,
    });

    return {
      campaignId: campaign.id,
      name: campaign.name,
      createdBy: campaign.createdBy,
      validItemsCount: itemsToCreate.length,
      rejectedCount: parsed.rejected.length,
      appliedInStore: false,
      storeSyncStatus: 'PAUSED_NOT_APPLIED',
      reason: STORE_SYNC_PAUSED_REASON,
      message: `Campaña "${campaign.name}" registrada en PostgreSQL (módulo en pausa: no se aplican cambios en Shopify).`,
    };
  }
}
