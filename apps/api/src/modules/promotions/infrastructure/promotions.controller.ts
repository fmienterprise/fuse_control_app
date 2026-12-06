import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  UseGuards,
  HttpCode,
  HttpStatus,
  BadRequestException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/infrastructure/guards/roles.guard';
import { Roles } from '../../auth/infrastructure/decorators/roles.decorator';
import { CurrentUser } from '../../auth/infrastructure/decorators/current-user.decorator';
import { AuthUser, UserRole, CampaignStatus } from '@fuse/shared-types';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { ExcelCampaignParser } from '../domain/promotions-engine';
import { PromotionScheduler } from './promotion-scheduler';

const STORE_SYNC_PAUSED_REASON =
  'Módulo de promociones en pausa: cambio registrado en PostgreSQL sin mutar precios en Shopify.';

@Controller('promotions')
@UseGuards(JwtAuthGuard, RolesGuard)
export class PromotionsController {
  private readonly parser = new ExcelCampaignParser();

  constructor(
    private readonly prisma: PrismaService,
    private readonly scheduler: PromotionScheduler,
  ) {}

  @Get('campaigns')
  async getCampaigns() {
    const campaigns = await this.prisma.campaign.findMany({
      include: {
        items: {
          include: { variantMapping: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return campaigns.map((campaign) => ({
      ...campaign,
      appliedInStore: false,
      storeSyncStatus: 'PAUSED_NOT_APPLIED',
      storeSyncReason: STORE_SYNC_PAUSED_REASON,
    }));
  }

  @Post('campaigns/upload')
  @Roles(UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.CATALOG)
  async uploadCampaign(
    @Body()
    body: {
      name: string;
      startAt: string;
      endAt: string;
      rows: Array<{ sku: string; salePrice: number; originalPrice: number }>;
    },
    @CurrentUser() user?: AuthUser,
  ) {
    const createdBy = user?.fullName?.trim() || user?.email?.trim() || user?.id?.trim();
    if (!createdBy) {
      throw new UnauthorizedException('Usuario autenticado requerido para registrar una campaña.');
    }

    if (!body.name || !body.startAt || !body.endAt || !body.rows || body.rows.length === 0) {
      throw new BadRequestException('Datos incompletos de campaña o filas de Excel vacías.');
    }

    // 1. Validar filas con el parser de dominio
    const parsed = this.parser.parseRows(body.rows);
    if (parsed.valid.length === 0) {
      throw new BadRequestException('Ninguna fila del archivo contiene precios de oferta válidos.');
    }

    // 2. Mapear SKUs con variantMappings en PostgreSQL
    const skus = parsed.valid.map((v) => v.sku);
    const mappings = await this.prisma.variantMapping.findMany({
      where: {
        OR: [{ bsaleSku: { in: skus } }, { shopifySku: { in: skus } }],
      },
    });

    const mappingBySku = new Map<string, any>();
    for (const m of mappings) {
      mappingBySku.set(m.bsaleSku, m);
      if (m.shopifySku) mappingBySku.set(m.shopifySku, m);
    }

    const itemsToCreate = [];
    for (const item of parsed.valid) {
      const mapping = mappingBySku.get(item.sku);
      if (mapping) {
        itemsToCreate.push({
          variantMappingId: mapping.id,
          originalPricePen: item.originalPrice,
          salePricePen: item.salePrice,
          originalCompareAtPen: item.originalPrice,
        });
      }
    }

    if (itemsToCreate.length === 0) {
      throw new BadRequestException(
        'Los SKUs del archivo no coinciden con ninguna prenda homologada en el catálogo.',
      );
    }

    // 3. Crear campaña y snapshot en PostgreSQL
    const campaign = await this.prisma.campaign.create({
      data: {
        name: body.name,
        startAt: new Date(body.startAt),
        endAt: new Date(body.endAt),
        status: CampaignStatus.SCHEDULED,
        createdBy,
        items: {
          create: itemsToCreate,
        },
      },
      include: { items: true },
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

  @Post('campaigns/:id/rollback')
  @Roles(UserRole.SUPER_ADMIN, UserRole.OWNER)
  @HttpCode(HttpStatus.OK)
  async emergencyRollback(@Param('id') campaignId: string) {
    const campaign = await this.prisma.campaign.findUnique({
      where: { id: campaignId },
      include: {
        items: {
          include: { variantMapping: true },
        },
      },
    });

    if (!campaign) {
      throw new BadRequestException('Campaña no encontrada.');
    }

    const transition = await this.scheduler.rollbackCampaign(campaign, 'MANUAL_EMERGENCY_ROLLBACK');

    return {
      ...transition,
      message: `Rollback de "${campaign.name}" registrado en PostgreSQL (módulo en pausa: no se modificaron precios en Shopify).`,
    };
  }

  @Post('campaigns/:id/activate')
  @Roles(UserRole.SUPER_ADMIN, UserRole.OWNER)
  @HttpCode(HttpStatus.OK)
  async manualActivate(@Param('id') campaignId: string) {
    const campaign = await this.prisma.campaign.findUnique({
      where: { id: campaignId },
      include: {
        items: {
          include: { variantMapping: true },
        },
      },
    });

    if (!campaign) {
      throw new BadRequestException('Campaña no encontrada.');
    }

    const transition = await this.scheduler.activateCampaign(campaign);

    return {
      ...transition,
      message: `Activación de "${campaign.name}" registrada en PostgreSQL (módulo en pausa: no se modificaron precios en Shopify).`,
    };
  }
}
