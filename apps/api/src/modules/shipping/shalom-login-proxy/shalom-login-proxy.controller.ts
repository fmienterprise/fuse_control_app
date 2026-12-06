import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { AuthUser } from '@fuse/shared-types';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { CurrentUser } from '../../auth/infrastructure/decorators/current-user.decorator';
import {
  ShalomLoginProxyService,
  renderStatusPage,
  resolveAllowedTarget,
  resolveTargetFromPath,
} from './shalom-login-proxy.service';

/** Nada de esta ventana puede quedar en caché (contiene credenciales en juego). */
const NO_STORE = 'no-store, no-cache, must-revalidate, max-age=0';
const FORBIDDEN_TEXT = 'Dirección no permitida: solo pro.shalom.pe.';

/**
 * T18 — Ventana embebida de inicio de sesión de Shalom (proxy bajo el origen
 * de FUSE): la persona escribe su correo y clave DENTRO de FUSE (cero
 * DevTools, cero pegar cookies) y el servidor captura la sesión.
 *
 *  GET  …/shalom-login/page    → página del portal reescrita (+ interceptor)
 *  POST …/shalom-login/submit  → reenvío real con la galleta del intento
 *  GET  …/shalom-login/proxy   → activos del portal (lista blanca SSRF estricta)
 *
 * Todas las rutas exigen la sesión de FUSE (JwtAuthGuard): la ventana vive
 * dentro del panel autenticado.
 */
@Controller('shipping/couriers/shalom-login')
@UseGuards(JwtAuthGuard)
export class ShalomLoginProxyController {
  constructor(private readonly proxy: ShalomLoginProxyService) {}

  /** Página de login del portal, servida bajo el origen de FUSE. */
  @Get('page')
  async page(@CurrentUser() user: AuthUser, @Res() res: Response): Promise<void> {
    const { html, attemptId } = await this.proxy.buildLoginPage(user);
    this.hold(res);
    res.status(attemptId ? HttpStatus.OK : HttpStatus.BAD_GATEWAY);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  }

  /**
   * Envío del inicio de sesión: reenvía al portal con la galleta del intento,
   * captura los Set-Cookie y los guarda (ShalomSessionService). Devuelve el
   * motivo honesto en cabeceras (para el interceptor) y negocia HTML/JSON.
   */
  @Post('submit')
  @HttpCode(HttpStatus.OK)
  async submit(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Res() res: Response,
    @Body() body: Record<string, any>,
  ): Promise<void> {
    const attemptId = String(
      req.headers['x-fuse-shalom-attempt'] || (body && body.attemptId) || '',
    ).trim();
    const outcome = await this.proxy.submitLogin(user, attemptId, body ?? {});

    this.hold(res);
    res.setHeader('X-Fuse-Shalom-Result', outcome.result);
    res.setHeader('X-Fuse-Shalom-Message', encodeURIComponent(outcome.message));
    if (outcome.importedAt) res.setHeader('X-Fuse-Shalom-Imported-At', outcome.importedAt);

    const wantsHtml = String(req.headers.accept || '').includes('text/html');
    if (wantsHtml) {
      res
        .status(outcome.status)
        .setHeader('Content-Type', 'text/html; charset=utf-8')
        .send(renderStatusPage(outcome.ok ? 'success' : 'failure', outcome.message, outcome.importedAt));
      return;
    }
    res.status(outcome.status).json(outcome.body ?? {});
  }

  /** Activos por query `?u=` (contrato del proxy) — solo pro.shalom.pe. */
  @Get('proxy')
  async proxyByQuery(
    @Query('u') u: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    await this.serveProxy(u, undefined, req, res);
  }

  /**
   * Activos por camino espejo: los imports dinámicos del SPA se resuelven
   * contra la URL del módulo, así que `/proxy/assets/x.js` → pro.shalom.pe/assets/x.js.
   */
  @Get('proxy/*rest')
  async proxyByPath(
    @Param('rest') rest: string[],
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    await this.serveProxy(undefined, rest, req, res);
  }

  private async serveProxy(
    u: string | undefined,
    rest: string[] | undefined,
    req: Request,
    res: Response,
  ): Promise<void> {
    this.hold(res);
    const target = u ? resolveAllowedTarget(u) : resolveTargetFromPath(rest);
    if (!target) {
      res.status(400).setHeader('Content-Type', 'text/plain; charset=utf-8').send(FORBIDDEN_TEXT);
      return;
    }
    try {
      const attemptId = String(req.headers['x-fuse-shalom-attempt'] || '').trim() || undefined;
      const asset = await this.proxy.fetchProxied(target, attemptId);
      res.status(asset.status);
      res.setHeader('Content-Type', asset.contentType);
      res.send(asset.body);
    } catch (err: unknown) {
      const forbidden = err instanceof BadRequestException;
      res
        .status(forbidden ? 400 : 502)
        .setHeader('Content-Type', 'text/plain; charset=utf-8')
        .send(
          forbidden
            ? FORBIDDEN_TEXT
            : 'No se pudo cargar el recurso de pro.shalom.pe. Inténtalo de nuevo.',
        );
    }
  }

  private hold(res: Response): void {
    res.setHeader('Cache-Control', NO_STORE);
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
  }
}
