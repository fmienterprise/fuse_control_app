import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { CurrentUser } from '../../auth/infrastructure/decorators/current-user.decorator';
import { StockCronScheduler } from './stock-cron.scheduler';
import {
  CreateInventoryAdjustmentInput,
  CreateStockAdjustmentUseCase,
  InventoryAdjustmentResponse,
} from '../application/create-stock-adjustment.use-case';
import {
  GetInventoryPricesUseCase,
  InventoryPricesResponse,
} from '../application/get-inventory-prices.use-case';
import {
  GetInventorySnapshotsUseCase,
  InventorySnapshotsResponse,
} from '../application/get-inventory-snapshots.use-case';
import {
  GetStockHistoryUseCase,
  InventoryStockHistoryResponse,
} from '../application/get-stock-history.use-case';
import {
  InventoryPublishResponse,
  PublishInventoryVariantInput,
  PublishStockVariantUseCase,
} from '../application/publish-stock-variant.use-case';

/**
 * G-04/G-05 — Controlador delgado: resuelve guards, query params, body y
 * usuario y delega cada ruta en su caso de uso; ya no toca Prisma ni contiene
 * lógica de negocio (la resolución de variantes, la paridad de precios y la
 * política de stock viven en dominio/aplicación).
 *
 * `inventory/...` — contrato idéntico al original: ruta raíz, JwtAuthGuard,
 * 6 endpoints, `@HttpCode(200)` solo en adjustments/publish (sync-now
 * conserva el default 201 de Nest), parámetros y JSON de respuesta.
 */
@Controller('inventory')
@UseGuards(JwtAuthGuard)
export class InventoryController {
  constructor(
    private readonly scheduler: StockCronScheduler,
    private readonly getSnapshotsUseCase: GetInventorySnapshotsUseCase,
    private readonly getPricesUseCase: GetInventoryPricesUseCase,
    private readonly getHistoryUseCase: GetStockHistoryUseCase,
    private readonly createAdjustmentUseCase: CreateStockAdjustmentUseCase,
    private readonly publishVariantUseCase: PublishStockVariantUseCase,
  ) {}

  @Get('snapshots')
  getSnapshots(@Query('search') search?: string): Promise<InventorySnapshotsResponse> {
    return this.getSnapshotsUseCase.execute(search);
  }

  @Get('prices')
  getPrices(@Query('search') search?: string): Promise<InventoryPricesResponse> {
    return this.getPricesUseCase.execute(search);
  }

  @Get('history')
  getHistory(
    @Query('sku') sku?: string,
    @Query('variantId') variantId?: string,
  ): Promise<InventoryStockHistoryResponse> {
    return this.getHistoryUseCase.execute(sku, variantId);
  }

  @Post('adjustments')
  @HttpCode(HttpStatus.OK)
  createAdjustment(
    @Body() body: CreateInventoryAdjustmentInput,
    @CurrentUser() user?: AuthUser,
  ): Promise<InventoryAdjustmentResponse> {
    return this.createAdjustmentUseCase.execute(body, user);
  }

  @Post('publish')
  @HttpCode(HttpStatus.OK)
  publishVariant(
    @Body() body: PublishInventoryVariantInput,
    @CurrentUser() user?: AuthUser,
  ): Promise<InventoryPublishResponse> {
    return this.publishVariantUseCase.execute(body, user);
  }

  @Post('sync-now')
  triggerManualSync() {
    return this.scheduler.triggerManualSync();
  }
}
