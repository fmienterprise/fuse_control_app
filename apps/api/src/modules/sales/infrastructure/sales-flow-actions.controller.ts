import { Body, Controller, HttpCode, HttpStatus, Param, Post, UseGuards } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { CurrentUser } from '../../auth/infrastructure/decorators/current-user.decorator';
import { ConfirmQuoteFlowAction } from '../../shipping/flow-actions/confirm-quote.flow-action';
import { PrepareFlowAction } from '../../shipping/flow-actions/prepare.flow-action';
import { DeliverStoreFlowAction } from '../../shipping/flow-actions/deliver-store.flow-action';
import { DispatchFlowAction } from '../../shipping/flow-actions/dispatch.flow-action';

/**
 * T15 — Acciones REALES del flujo de envíos/recojos (Panel operativo).
 * Mismo patrón que las acciones de guía (flow-actions/*): validación honesta,
 * persistencia con SQL plano (solo columnas AÑADIDAS) y auditoría con el
 * usuario de la sesión. El estado fiscal (`state`) nunca se modifica.
 */
@Controller('sales')
@UseGuards(JwtAuthGuard)
export class SalesFlowActionsController {
  constructor(
    private readonly confirmQuoteAction: ConfirmQuoteFlowAction,
    private readonly prepareAction: PrepareFlowAction,
    private readonly deliverStoreAction: DeliverStoreFlowAction,
    private readonly dispatchAction: DispatchFlowAction,
  ) {}

  /** Confirma la cotización acordada con el cliente (courier + bulto + zona + tarifa). */
  @Post('orders/:orderId/confirm-quote')
  @HttpCode(HttpStatus.OK)
  async confirmQuote(
    @Param('orderId') orderId: string,
    @Body()
    body: {
      courier?: string;
      bulto?: string;
      zona?: string;
      tariffPen?: string | number;
      deliveryAddress?: string;
    },
    @CurrentUser() user: AuthUser,
  ) {
    return this.confirmQuoteAction.execute(orderId, body, user);
  }

  /** HU-010 — Alistado: responsable + fecha/hora (obligatorio para avanzar). */
  @Post('orders/:orderId/prepare')
  @HttpCode(HttpStatus.OK)
  async prepare(
    @Param('orderId') orderId: string,
    @Body() body: { preparedByName?: string },
    @CurrentUser() user: AuthUser,
  ) {
    return this.prepareAction.execute(orderId, body, user);
  }

  /** Entrega en mostrador (recojo, doc 49) + reflejo HU-011 en BSale. */
  @Post('orders/:orderId/deliver-store')
  @HttpCode(HttpStatus.OK)
  async deliverStore(
    @Param('orderId') orderId: string,
    @Body() body: { dniVerified?: boolean; confirmed?: boolean },
    @CurrentUser() user: AuthUser,
  ) {
    return this.deliverStoreAction.execute(orderId, body, user);
  }

  /** Despacho de envío (doc 50, guía obligatoria) + reflejo HU-011 en BSale. */
  @Post('orders/:orderId/dispatch')
  @HttpCode(HttpStatus.OK)
  async dispatch(
    @Param('orderId') orderId: string,
    @Body() body: { responsibleName?: string },
    @CurrentUser() user: AuthUser,
  ) {
    return this.dispatchAction.execute(orderId, body, user);
  }
}
