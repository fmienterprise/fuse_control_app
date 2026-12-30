import {
  Body,
  CallHandler,
  Controller,
  ExecutionContext,
  Get,
  HttpCode,
  HttpStatus,
  Injectable,
  NestInterceptor,
  Optional,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { Observable, map } from 'rxjs';
import { Request } from 'express';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/infrastructure/guards/roles.guard';
import { Roles } from '../../auth/infrastructure/decorators/roles.decorator';
import { CurrentUser } from '../../auth/infrastructure/decorators/current-user.decorator';
import { AuthUser, UserRole } from '@fuse/shared-types';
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
import { GetSalesReviewQueueCountUseCase } from '../application/use-cases/sales-queries/get-review-queue-count.query';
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

/** Roles que la V1 permite para el trabajo de Ventas (navigation.config: /sales, /sales/review). */
const VENTAS_ROLES = [UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR];
/** Roles que la V1 muestra en páginas de TODOS los roles (overview + badge del sidebar). */
const ALL_ROLES = [UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR, UserRole.CATALOG];

/**
 * R2.7 — PII de cliente acotado por rol: `sales/orders` y `sales/review-queue`
 * son ALL_ROLES (el /overview de TODOS los roles los consume), así que no se
 * restringen: para CATALOG estos 6 campos jamás viajan; Sa/Ow/Op, idénticos.
 */
const CUSTOMER_PII_FIELDS = [
  'customerDniRuc', 'customerPhone', 'customerAddress',
  'customerDistrict', 'customerProvince', 'customerInstagram',
];

function stripCustomerPii(body: any): any {
  if (Array.isArray(body)) return body.map(stripCustomerPii);
  if (body && Array.isArray(body.items)) return { ...body, items: body.items.map(stripCustomerPii) };
  if (!body || typeof body !== 'object') return body;
  const copy = { ...body };
  for (const field of CUSTOMER_PII_FIELDS) delete copy[field];
  return copy;
}

/** R2.7 — corre DESPUÉS del RolesGuard en el pipeline HTTP (mismo request.user). */
@Injectable()
class StripCustomerPiiForCatalogInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    if (context.switchToHttp().getRequest()?.user?.role !== UserRole.CATALOG) return next.handle();
    return next.handle().pipe(map(stripCustomerPii));
  }
}

/**
 * G-04/G-05 — Controlador delgado: resuelve guards, rutas, query params,
 * body y usuario, y delega cada endpoint en su caso de uso; ya no toca el
 * ORM ni contiene lógica de negocio (los filtros, las conversiones de
 * modalidad, el ciclo de vida del comprobante y las validaciones viven en
 * `domain/` y `application/use-cases/sales-queries/`).
 *
 * `sales/...` — contrato idéntico al original: ruta raíz, JwtAuthGuard +
 * RolesGuard (A1: @Roles por endpoint), 18 endpoints (17 originales +
 * `GET review-queue/count` de T42), mismos `@HttpCode(200)`,
 * parámetros y JSON de respuesta.
 */
@Controller('sales')
@UseGuards(JwtAuthGuard, RolesGuard)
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
    /**
     * T42 — AÑADIDO AL FINAL para conservar la construcción posicional de los
     * specs históricos (el orden del contrato interno que el módulo inyecta).
     * Registrado en SALES_QUERIES_PROVIDERS: sin ese proveedor Nest falla al
     * arrancar (fail-fast, no se declara @Optional para no enmascararlo).
     */
    private readonly getReviewQueueCountUseCase?: GetSalesReviewQueueCountUseCase,
  ) {}

  @Post('poll-now')
  @HttpCode(HttpStatus.OK)
  @Roles(...VENTAS_ROLES)
  async pollNow() {
    return this.poller.pollRecentOrders();
  }

  @Get('cron-status')
  @Roles(...VENTAS_ROLES)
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
  @Roles(...ALL_ROLES)
  @UseInterceptors(StripCustomerPiiForCatalogInterceptor)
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
  @Roles(...ALL_ROLES)
  @UseInterceptors(StripCustomerPiiForCatalogInterceptor)
  async getReviewQueue() {
    return this.getReviewQueueUseCase.execute();
  }

  /**
   * T42 — badge del sidebar: solo el CONTEO de la cola (`{count}`), mismos
   * roles que `review-queue`. Declarada antes de cualquier ruta `:param` para
   * que nunca quede sombreada en el orden de rutas de Nest.
   */
  @Get('review-queue/count')
  @Roles(...ALL_ROLES)
  async getReviewQueueCount() {
    return this.getReviewQueueCountUseCase.execute();
  }

  @Post('orders/:shopifyOrderId/reconcile')
  @HttpCode(HttpStatus.OK)
  @Roles(...VENTAS_ROLES)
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
  @Roles(...VENTAS_ROLES)
  async emitPending(@CurrentUser() user: AuthUser, @Req() req: Request) {
    return this.emitUseCase.execute({
      userId: user?.id,
      actorRole: user?.role || 'Op',
      ipAddress: req.ip,
      manual: true,
    });
  }

  @Get('orders/:bsaleDocumentId/document')
  @Roles(...VENTAS_ROLES)
  async getBsaleDocument(@Param('bsaleDocumentId') bsaleDocumentId: string) {
    return this.bsaleReadsUseCase.readDocument(bsaleDocumentId);
  }

  /** PDF/enlace real del despacho BSale (DC01) relacionado con el pedido. */
  @Get('orders/:orderId/dispatch-document')
  @Roles(...VENTAS_ROLES)
  async getDispatchDocument(@Param('orderId') orderId: string) {
    return this.bsaleReadsUseCase.readDispatchDocument(orderId);
  }

  @Get('clients/:code')
  @Roles(...VENTAS_ROLES)
  async getBsaleClient(@Param('code') code: string) {
    return this.bsaleReadsUseCase.readClient(code);
  }

  @Get('orders/:id')
  @Roles(...VENTAS_ROLES)
  async getOrderById(@Param('id') id: string) {
    return this.getOrderDetailUseCase.execute(id);
  }

  @Post('orders/:shopifyOrderId/resolve-review')
  @HttpCode(HttpStatus.OK)
  @Roles(...VENTAS_ROLES)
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
  @Roles(...VENTAS_ROLES)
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
  @Roles(...VENTAS_ROLES)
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
  @Roles(...VENTAS_ROLES)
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
  @Roles(...VENTAS_ROLES)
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
  @Roles(...VENTAS_ROLES)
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
  @Roles(...VENTAS_ROLES)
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
