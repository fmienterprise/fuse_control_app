import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthUser, UserRole } from '@fuse/shared-types';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/infrastructure/guards/roles.guard';
import { Roles } from '../../auth/infrastructure/decorators/roles.decorator';
import { CurrentUser } from '../../auth/infrastructure/decorators/current-user.decorator';
import { ShalomSessionCaptureService } from './shalom-session-capture.service';

/** Roles que la V1 permite en las rutas de envíos (sales/view + extensión). */
const SHIPPING_ROLES = [UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR];

/**
 * T18c — POST /api/shipping/couriers/shalom-session/capture
 *
 * Captura AUTOMÁTICA de la sesión Shalom con Playwright (ruta elegida por el
 * usuario: «proceso automático… lo más simple para el usuario común»).
 * Lanza el script con las credenciales del runtime (SHALOM_EMAIL /
 * SHALOM_PASSWORD, jamás impresas) y guarda la sesión vía
 * ShalomSessionService (store + probe + auditoría quién/cuándo).
 *
 * body { headed: true } → el navegador se abre en ESTE equipo y una persona
 * completa el login (fallback honesto cuando reCAPTCHA v3 rechaza el score
 * del navegador automático). Solo un operador de envíos del panel (Ow/Sa/Op,
 * SHIPPING_ROLES) autenticado por JWT puede invocarla: JwtAuthGuard +
 * RolesGuard (R2.2 — sin roles, cualquier rol incl. CATALOG podría lanzar
 * el login con la SHALOM_PASSWORD almacenada).
 */
@Controller('shipping/couriers')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ShalomSessionCaptureController {
  constructor(private readonly captureService: ShalomSessionCaptureService) {}

  @Post('shalom-session/capture')
  @Roles(...SHIPPING_ROLES)
  @HttpCode(HttpStatus.OK)
  async captureShalomSession(
    @Body() body: { headed?: boolean },
    @CurrentUser() user: AuthUser,
  ) {
    return this.captureService.capture(body?.headed === true, user);
  }
}
