import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { CurrentUser } from '../../auth/infrastructure/decorators/current-user.decorator';
import { ShalomSessionCaptureService } from './shalom-session-capture.service';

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
 * del navegador automático). Solo un admin operativo del panel autenticado
 * por JWT puede invocarla (JwtAuthGuard).
 */
@Controller('shipping/couriers')
@UseGuards(JwtAuthGuard)
export class ShalomSessionCaptureController {
  constructor(private readonly captureService: ShalomSessionCaptureService) {}

  @Post('shalom-session/capture')
  @HttpCode(HttpStatus.OK)
  async captureShalomSession(
    @Body() body: { headed?: boolean },
    @CurrentUser() user: AuthUser,
  ) {
    return this.captureService.capture(body?.headed === true, user);
  }
}
