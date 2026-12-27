import { Body, Controller, HttpCode, HttpStatus, Param, Post, UseGuards } from '@nestjs/common';
import { AuthUser, UserRole } from '@fuse/shared-types';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/infrastructure/guards/roles.guard';
import { Roles } from '../../auth/infrastructure/decorators/roles.decorator';
import { CurrentUser } from '../../auth/infrastructure/decorators/current-user.decorator';
import {
  ConfirmQuoteFlowAction,
  ConfirmQuoteInput,
} from '../../shipping/flow-actions/confirm-quote.flow-action';
import { PrepareFlowAction } from '../../shipping/flow-actions/prepare.flow-action';
import { DeliverStoreFlowAction } from '../../shipping/flow-actions/deliver-store.flow-action';
import { DispatchFlowAction } from '../../shipping/flow-actions/dispatch.flow-action';
import {
  RevertFlowAction,
  RevertFlowInput,
} from '../../shipping/flow-actions/revert-flow.flow-action';
import {
  SwitchToPickupFlowAction,
  SwitchToPickupInput,
} from '../../shipping/flow-actions/switch-to-pickup.flow-action';
import {
  SwitchToShippingFlowAction,
  SwitchToShippingInput,
} from '../../shipping/flow-actions/switch-to-shipping.flow-action';
import {
  VoidDispatchAndRevertFlowAction,
  VoidDispatchAndRevertInput,
} from '../../shipping/flow-actions/void-dispatch-and-revert.flow-action';

/** Roles que la V1 permite para el trabajo de Ventas (navigation.config: /sales). */
const VENTAS_ROLES = [UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR];

/**
 * T15 — Acciones REALES del flujo de envíos/recojos (Panel operativo).
 * Mismo patrón que las acciones de guía (flow-actions/*): validación honesta,
 * persistencia con SQL plano (solo columnas AÑADIDAS) y auditoría con el
 * usuario de la sesión. El estado fiscal (`state`) nunca se modifica.
 * A1: las 8 mutaciones exigen roles Ventas (RolesGuard); CATALOG queda fuera.
 */
@Controller('sales')
@UseGuards(JwtAuthGuard, RolesGuard)
export class SalesFlowActionsController {
  constructor(
    private readonly confirmQuoteAction: ConfirmQuoteFlowAction,
    private readonly prepareAction: PrepareFlowAction,
    private readonly deliverStoreAction: DeliverStoreFlowAction,
    private readonly dispatchAction: DispatchFlowAction,
    private readonly revertFlowAction: RevertFlowAction,
    private readonly switchToPickupAction: SwitchToPickupFlowAction,
    private readonly switchToShippingAction: SwitchToShippingFlowAction,
    private readonly voidDispatchAndRevertAction: VoidDispatchAndRevertFlowAction,
  ) {}

  /** Confirma la cotización acordada con el cliente (courier + bulto + zona + tarifa). */
  @Post('orders/:orderId/confirm-quote')
  @HttpCode(HttpStatus.OK)
  @Roles(...VENTAS_ROLES)
  async confirmQuote(
    @Param('orderId') orderId: string,
    @Body() body: ConfirmQuoteInput,
    @CurrentUser() user: AuthUser,
  ) {
    return this.confirmQuoteAction.execute(orderId, body, user);
  }

  /** HU-010 — Alistado: responsable + fecha/hora (obligatorio para avanzar). */
  @Post('orders/:orderId/prepare')
  @HttpCode(HttpStatus.OK)
  @Roles(...VENTAS_ROLES)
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
  @Roles(...VENTAS_ROLES)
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
  @Roles(...VENTAS_ROLES)
  async dispatch(
    @Param('orderId') orderId: string,
    @Body() body: { responsibleName?: string },
    @CurrentUser() user: AuthUser,
  ) {
    return this.dispatchAction.execute(orderId, body, user);
  }

  /** Retrocede un pedido pre-despacho a su fase inicial (sin cruce con BSale). */
  @Post('orders/:orderId/revert-flow')
  @HttpCode(HttpStatus.OK)
  @Roles(...VENTAS_ROLES)
  async revertFlow(
    @Param('orderId') orderId: string,
    @Body() body: RevertFlowInput,
    @CurrentUser() user: AuthUser,
  ) {
    return this.revertFlowAction.execute(orderId, body, user);
  }

  /** Cambia operativamente un envío pre-despacho (45/50) a Recojo en tienda sin anular BSale. */
  @Post('orders/:orderId/switch-to-pickup')
  @HttpCode(HttpStatus.OK)
  @Roles(...VENTAS_ROLES)
  async switchToPickup(
    @Param('orderId') orderId: string,
    @Body() body: SwitchToPickupInput,
    @CurrentUser() user: AuthUser,
  ) {
    return this.switchToPickupAction.execute(orderId, body, user);
  }

  /** Cambia operativamente cualquier recojo pre-entrega (49/51) a Envío sin anular BSale. */
  @Post('orders/:orderId/switch-to-shipping')
  @HttpCode(HttpStatus.OK)
  @Roles(...VENTAS_ROLES)
  async switchToShipping(
    @Param('orderId') orderId: string,
    @Body() body: SwitchToShippingInput,
    @CurrentUser() user: AuthUser,
  ) {
    return this.switchToShippingAction.execute(orderId, body, user);
  }

  /** Solo Dirección/Soporte TI: anula el despacho DC01 en BSale y retrocede el pedido a fase inicial. */
  @Post('orders/:orderId/void-dispatch-and-revert')
  @HttpCode(HttpStatus.OK)
  @Roles(...VENTAS_ROLES)
  async voidDispatchAndRevert(
    @Param('orderId') orderId: string,
    @Body() body: VoidDispatchAndRevertInput,
    @CurrentUser() user: AuthUser,
  ) {
    return this.voidDispatchAndRevertAction.execute(orderId, body, user);
  }
}
