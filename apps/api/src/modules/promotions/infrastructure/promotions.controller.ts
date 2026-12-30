import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/infrastructure/guards/roles.guard';
import { Roles } from '../../auth/infrastructure/decorators/roles.decorator';
import { CurrentUser } from '../../auth/infrastructure/decorators/current-user.decorator';
import { AuthUser, UserRole } from '@fuse/shared-types';
import { UploadCampaignBody } from '../interface/dto/campaign.dto';
import {
  ListCampaignsResponse,
  ListCampaignsUseCase,
} from '../application/list-campaigns.use-case';
import {
  UploadCampaignResponse,
  UploadCampaignUseCase,
} from '../application/upload-campaign.use-case';
import {
  CampaignRollbackResponse,
  RollbackCampaignUseCase,
} from '../application/rollback-campaign.use-case';
import {
  ActivateCampaignUseCase,
  CampaignActivateResponse,
} from '../application/activate-campaign.use-case';

/**
 * G-04 — Controlador delgado: resuelve guards, roles, parámetros y body y
 * delega en los casos de uso; ya no consulta Prisma ni orquesta la campaña.
 *
 * `GET/POST promotions/...` — contrato idéntico al original: rutas, guards,
 * roles (R2.6: `GET campaigns` acotado a Sa/Ow, el mínimo privilegiado del
 * módulo), `@HttpCode(200)` en rollback/activate, parámetros y JSON de
 * respuesta (los casos de uso devuelven el payload exacto).
 */
@Controller('promotions')
@UseGuards(JwtAuthGuard, RolesGuard)
export class PromotionsController {
  constructor(
    private readonly listCampaignsUseCase: ListCampaignsUseCase,
    private readonly uploadCampaignUseCase: UploadCampaignUseCase,
    private readonly rollbackCampaignUseCase: RollbackCampaignUseCase,
    private readonly activateCampaignUseCase: ActivateCampaignUseCase,
  ) {}

  /**
   * R2.6 — lectura con los roles de mínimo privilegio del módulo: igual que
   * rollback/activate (los explícitos más restrictivos). Sin @Roles el
   * RolesGuard devuelve true para cualquier rol autenticado y hasta CATALOG
   * leía el pricing de campañas.
   */
  @Get('campaigns')
  @Roles(UserRole.SUPER_ADMIN, UserRole.OWNER)
  getCampaigns(): Promise<ListCampaignsResponse> {
    return this.listCampaignsUseCase.execute();
  }

  @Post('campaigns/upload')
  @Roles(UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.CATALOG)
  uploadCampaign(
    @Body() body: UploadCampaignBody,
    @CurrentUser() user?: AuthUser,
  ): Promise<UploadCampaignResponse> {
    return this.uploadCampaignUseCase.execute(body, user);
  }

  @Post('campaigns/:id/rollback')
  @Roles(UserRole.SUPER_ADMIN, UserRole.OWNER)
  @HttpCode(HttpStatus.OK)
  emergencyRollback(@Param('id') campaignId: string): Promise<CampaignRollbackResponse> {
    return this.rollbackCampaignUseCase.execute(campaignId);
  }

  @Post('campaigns/:id/activate')
  @Roles(UserRole.SUPER_ADMIN, UserRole.OWNER)
  @HttpCode(HttpStatus.OK)
  manualActivate(@Param('id') campaignId: string): Promise<CampaignActivateResponse> {
    return this.activateCampaignUseCase.execute(campaignId);
  }
}
