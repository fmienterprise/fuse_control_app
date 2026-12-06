import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { CurrentUser } from '../../auth/infrastructure/decorators/current-user.decorator';
import { AuthUser } from '@fuse/shared-types';
import { OrderObservationsService } from '../application/order-observations.service';

@Controller('sales')
@UseGuards(JwtAuthGuard)
export class ObservationsController {
  constructor(private readonly observations: OrderObservationsService) {}

  @Get('orders/:orderId/observations')
  async list(@Param('orderId') orderId: string) {
    return this.observations.list(orderId);
  }

  @Post('orders/:orderId/observations')
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Param('orderId') orderId: string,
    @Body() body: { text?: string },
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.observations.create(orderId, body?.text ?? '', user, req.ip);
  }

  /**
   * HU-009 CA-1 — LECTURA desde BSale (dirección contraria al espejo):
   * importa los comentarios/notas escritos en BSale (documento + cliente) y
   * los registra como «Nota en BSale», auditando quién y cuándo los leyó.
   * Si BSale no responde → 502 «No se pudo leer BSale ahora» sin importar nada.
   */
  @Post('orders/:orderId/observations/from-bsale')
  @HttpCode(HttpStatus.OK)
  async importFromBsale(
    @Param('orderId') orderId: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.observations.importFromBsale(orderId, user, req.ip);
  }

  /** HU-004 — Borrado duro de observación (la traza queda en audit_logs). */
  @Delete('orders/:orderId/observations/:obsId')
  @HttpCode(HttpStatus.OK)
  async remove(
    @Param('orderId') orderId: string,
    @Param('obsId') obsId: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.observations.remove(orderId, obsId, user, req.ip);
  }

  @Get('orders/:orderId/history')
  async history(@Param('orderId') orderId: string) {
    return this.observations.history(orderId);
  }
}
