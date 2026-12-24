import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { CurrentUser } from '../../auth/infrastructure/decorators/current-user.decorator';
import { AuthUser } from '@fuse/shared-types';
import { ReconcileAmbiguousOrderUseCase } from '../application/use-cases/reconcile-ambiguous-order.use-case';
import { EmitPendingOrdersUseCase } from '../application/use-cases/emit-pending-orders.use-case';
import { SalesPollingScheduler } from './sales-polling.scheduler';
import {
  SalesBsalePollingScheduler,
  computeNextCronRun,
  resolveBsaleCronExpressionFromEnv,
} from './bsale-polling.scheduler';
import {
  GetSalesOrdersUseCase,
  SalesOrdersQuery,
} from '../application/use-cases/sales-queries/get-orders.query';
import { GetSalesReviewQueueUseCase } from '../application/use-cases/sales-queries/get-review-queue.query';
import { GetSalesOrderDetailUseCase } from '../application/use-cases/sales-queries/get-order-detail.query';
import { BsaleDocumentReadsUseCase } from '../application/use-cases/sales-queries/bsale-document-queries.use-case';
import {
  ResolveSalesReviewBody,
  ResolveSalesReviewUseCase,
} from '../application/use-cases/sales-queries/resolve-review.use-case';
import {
  ReissueAfterVoidBody,
  ReissueSalesOrderUseCase,
} from '../application/use-cases/sales-queries/reissue-after-void.use-case';
import {
  ConvertToShippingBody,
  ConvertSalesOrderToShippingUseCase,
} from '../application/use-cases/sales-queries/convert-to-shipping.use-case';
import {
  ConvertToPickupBody,
  ConvertSalesOrderToPickupUseCase,
} from '../application/use-cases/sales-queries/convert-to-pickup.use-case';
import {
  UpdateCustomerAndEmitBody,
  UpdateSalesCustomerAndEmitUseCase,
} from '../application/use-cases/sales-queries/update-customer-and-emit.use-case';
import {
  ChangeCustomerDocumentBody,
  ChangeSalesCustomerDocumentUseCase,
} from '../application/use-cases/sales-queries/change-customer-document.use-case';
import {
  UpdateCustomerBody,
  UpdateSalesCustomerUseCase,
} from '../application/use-cases/sales-queries/update-customer.use-case';

/**
 * G-04/G-05 — Controlador delgado: resuelve guards, rutas, query params,
 * body y usuario, y delega cada endpoint en su caso de uso; ya no toca el
 * ORM ni contiene lógica de negocio (los filtros, las conversiones de
 * modalidad, el ciclo de vida del comprobante y las validaciones viven en
 * `domain/` y `application/use-cases/sales-queries/`).
 *
 * `sales/...` — contrato idéntico al original: ruta raíz, JwtAuthGuard, 17
 * endpoints, mismos `@HttpCode(200)`, parámetros y JSON de respuesta.
 */
@Controller('sales')
@UseGuards(JwtAuthGuard)
export class SalesController {
  constructor(
    private readonly getOrdersUseCase: GetSalesOrdersUseCase,
    private readonly getReviewQueueUseCase: GetSalesReviewQueueUseCase,
    private readonly getOrderDetailUseCase: GetSalesOrderDetailUseCase,
    private readonly bsaleReadsUseCase: BsaleDocumentReadsUseCase,
    private readonly resolveReviewUseCase: ResolveSalesReviewUseCase,
    private readonly reissueUseCase: ReissueSalesOrderUseCase,
    private readonly convertToShippingUseCase: ConvertSalesOrderToShippingUseCase,
    private readonly convertToPickupUseCase: ConvertSalesOrderToPickupUseCase,
    private readonly updateCustomerAndEmitUseCase: UpdateSalesCustomerAndEmitUseCase,
    private readonly changeCustomerDocumentUseCase: ChangeSalesCustomerDocumentUseCase,
    private readonly updateCustomerUseCase: UpdateSalesCustomerUseCase,
    private readonly reconcileUseCase: ReconcileAmbiguousOrderUseCase,
    private readonly poller: SalesPollingScheduler,
    private readonly emitUseCase: EmitPendingOrdersUseCase,
    @Optional() private readonly bsalePolling?: SalesBsalePollingScheduler,
  ) {}

  @Post('poll-now')
  @HttpCode(HttpStatus.OK)
  async pollNow() {
    return this.poller.pollRecentOrders();
  }

  @Get('cron-status')
  getCronStatus() {
    const now = new Date();
    if (this.bsalePolling && typeof this.bsalePolling.getCronStatus === 'function') {
      const status = this.bsalePolling.getCronStatus(now);
      return {
        bsaleSync: {
          cronExpression: status.cronExpression,
          intervalMs: status.intervalMs,
          lastRunAt: status.lastRunAt,
          nextRunAt: status.nextRunAt,
        },
        serverTime: status.serverTime,
      };
    }
    const cronExpression = resolveBsaleCronExpressionFromEnv();
    const { intervalMs, nextRunAt } = computeNextCronRun(cronExpression, now);
    return {
      bsaleSync: {
        cronExpression,
        intervalMs,
        lastRunAt: null,
        nextRunAt,
      },
      serverTime: now.toISOString(),
    };
  }

  @Get('orders')
  async getOrders(
    @Query('state') state?: string,
    @Query('search') search?: string,
    @Query('source') source?: string,
    @Query('channel') channel?: string,
    @Query('documentTypeId') documentTypeId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    const query: SalesOrdersQuery = {
      state,
      search,
      source,
      channel,
      documentTypeId,
      page,
      limit,
      dateFrom,
      dateTo,
    };
    return this.getOrdersUseCase.execute(query);
  }

  @Get('review-queue')
  async getReviewQueue() {
    return this.getReviewQueueUseCase.execute();
  }

  @Post('orders/:shopifyOrderId/reconcile')
  @HttpCode(HttpStatus.OK)
  async reconcileOrder(@Param('shopifyOrderId') shopifyOrderId: string) {
    return this.reconcileUseCase.execute(shopifyOrderId);
  }

  /**
   * HU-004 — Disparo manual de la emisión automática de documentos BSale.
   * Mismo caso de uso que el cron cada 5 minutos (mutex compartido: si ya hay
   * una corrida en vuelo responde EMISSION_RUN_ALREADY_IN_PROGRESS).
   * `manual: true` habilita la recuperación acotada de REVIEW_REQUIRED aunque
   * EMISSION_AUTO_RETRY esté pausado (el cron queda bloqueado como hasta ahora).
   */
  @Post('emit-pending')
  @HttpCode(HttpStatus.OK)
  async emitPending(@CurrentUser() user: AuthUser, @Req() req: Request) {
    return this.emitUseCase.execute({
      userId: user?.id,
      actorRole: user?.role || 'Op',
      ipAddress: req.ip,
      manual: true,
    });
  }

  @Get('orders/:bsaleDocumentId/document')
  async getBsaleDocument(@Param('bsaleDocumentId') bsaleDocumentId: string) {
    return this.bsaleReadsUseCase.readDocument(bsaleDocumentId);
  }

  /** PDF/enlace real del despacho BSale (DC01) relacionado con el pedido. */
  @Get('orders/:orderId/dispatch-document')
  async getDispatchDocument(@Param('orderId') orderId: string) {
    return this.bsaleReadsUseCase.readDispatchDocument(orderId);
  }

  @Get('clients/:code')
  async getBsaleClient(@Param('code') code: string) {
    return this.bsaleReadsUseCase.readClient(code);
  }

  @Get('orders/:id')
  async getOrderById(@Param('id') id: string) {
    return this.getOrderDetailUseCase.execute(id);
  }

  @Post('orders/:shopifyOrderId/resolve-review')
  @HttpCode(HttpStatus.OK)
  async resolveReview(
    @Param('shopifyOrderId') shopifyOrderId: string,
    @Body() body: ResolveSalesReviewBody,
    @CurrentUser() user?: AuthUser,
    @Req() req?: Request,
  ) {
    return this.resolveReviewUseCase.execute({
      shopifyOrderId,
      body,
      user,
      ip: req?.ip,
    });
  }

  @Post('orders/:shopifyOrderId/reissue-after-void')
  @HttpCode(HttpStatus.OK)
  async reissueAfterVoid(
    @Param('shopifyOrderId') shopifyOrderId: string,
    @Body() body: ReissueAfterVoidBody,
    @CurrentUser() user?: AuthUser,
    @Req() req?: Request,
  ) {
    return this.reissueUseCase.execute({
      identifier: shopifyOrderId,
      body,
      user,
      ip: req?.ip,
    });
  }

  @Post('orders/:shopifyOrderId/convert-to-shipping')
  @HttpCode(HttpStatus.OK)
  async convertToShipping(
    @Param('shopifyOrderId') shopifyOrderId: string,
    @Body() body: ConvertToShippingBody,
    @CurrentUser() user?: AuthUser,
    @Req() req?: Request,
  ) {
    return this.convertToShippingUseCase.execute({
      identifier: shopifyOrderId,
      body,
      user,
      ip: req?.ip,
    });
  }

  @Post('orders/:shopifyOrderId/convert-to-pickup')
  @HttpCode(HttpStatus.OK)
  async convertToPickup(
    @Param('shopifyOrderId') shopifyOrderId: string,
    @Body() body: ConvertToPickupBody,
    @CurrentUser() user?: AuthUser,
    @Req() req?: Request,
  ) {
    return this.convertToPickupUseCase.execute({
      identifier: shopifyOrderId,
      body,
      user,
      ip: req?.ip,
    });
  }

  @Post('orders/:id/update-customer-and-emit')
  @HttpCode(HttpStatus.OK)
  async updateCustomerAndEmit(
    @Param('id') id: string,
    @Body() body: UpdateCustomerAndEmitBody,
    @CurrentUser() user?: AuthUser,
    @Req() req?: Request,
  ) {
    return this.updateCustomerAndEmitUseCase.execute({
      id,
      body,
      user,
      ip: req?.ip,
    });
  }

  @Post('orders/:shopifyOrderId/change-customer-document')
  @HttpCode(HttpStatus.OK)
  async changeCustomerDocument(
    @Param('shopifyOrderId') shopifyOrderId: string,
    @Body() body: ChangeCustomerDocumentBody,
    @CurrentUser() user?: AuthUser,
    @Req() req?: Request,
  ) {
    return this.changeCustomerDocumentUseCase.execute({
      identifier: shopifyOrderId,
      body,
      user,
      ip: req?.ip,
    });
  }

  @Post('orders/:id/update-customer')
  @HttpCode(HttpStatus.OK)
  async updateCustomer(
    @Param('id') id: string,
    @Body() body: UpdateCustomerBody,
    @CurrentUser() user?: AuthUser,
    @Req() req?: Request,
  ) {
    return this.updateCustomerUseCase.execute({
      id,
      body,
      user,
      ip: req?.ip,
    });
  }
}
