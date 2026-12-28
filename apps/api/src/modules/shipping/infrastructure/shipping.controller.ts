import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Logger,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { IsBoolean, IsInt, IsOptional, IsString, Min } from 'class-validator';
import { AuthUser, UserRole } from '@fuse/shared-types';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/infrastructure/guards/roles.guard';
import { Roles } from '../../auth/infrastructure/decorators/roles.decorator';
import { CurrentUser } from '../../auth/infrastructure/decorators/current-user.decorator';
import { EmitGuideFlowAction } from '../flow-actions/emit-guide.flow-action';
import { RegisterGuideFlowAction } from '../flow-actions/register-guide.flow-action';
import { RegisterGuideDto } from '../flow-actions/register-guide.dto';
import { EmitGuideDto } from '../flow-actions/emit-guide.dto';
import {
  SHIPPING_USE_CASES,
  ShippingUseCases,
} from '../application/shipping.use-cases';
import type { QuoteRequestBody } from '../application/quote-shipment.use-case';
import type { AttachOlvaGuideBody, OlvaTrackingSnapshotBody } from '../application/olva-extension.use-case';
import type { EvidenceUploadFile } from '../application/delivery-evidence.use-case';
import { parseMultipartFiles } from './evidence-storage';

// Contrato público histórico del controlador (lo consumen los specs):
export type { ShipmentTrackingResponse } from '../application/track-shipment.use-case';
export type {
  CourierDocumentFailureReason,
  CourierDocumentStatusResponse,
} from '../domain/courier-document';
export type { OlvaTrackingPort } from '../application/ports/courier-clients.port';

class EmitGuideRequestDto extends EmitGuideDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  originAgencyId?: number;
  @IsOptional()
  @IsString()
  declare shalomClave?: string;
  @IsOptional()
  @IsBoolean()
  payAtDestination?: boolean;
}

/** Roles que la V1 permite en las rutas de envíos (sales/view + extensión). */
const SHIPPING_ROLES = [UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR];

/**
 * G-04 — Controlador delgado: resuelve guards, roles, parámetros, body y
 * `@Res`, y delega en los casos de uso por grupo cohesivo de rutas
 * (`SHIPPING_USE_CASES`); el SQL vive detrás de los puertos de datos
 * (adaptadores Prisma en infraestructura). Contrato HTTP idéntico: rutas,
 * guards (JwtAuthGuard + RolesGuard de clase, A1), roles, params, JSON,
 * headers y mensajes de error.
 */
@Controller('shipping')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ShippingController {
  private readonly logger = new Logger(ShippingController.name);

  constructor(
    @Inject(SHIPPING_USE_CASES) private readonly uc: ShippingUseCases,
    private readonly emitGuide: EmitGuideFlowAction,
    private readonly registerGuide: RegisterGuideFlowAction,
  ) {}

  @Get('shipments')
  @Roles(...SHIPPING_ROLES)
  async listShipments(@Query('orderNumber') orderNumber?: string) {
    return this.uc.listShipments.execute(orderNumber);
  }

  /**
   * T28 — cotizador REAL de Olva (`shippingApi.quoteTariff` →
   * POST /api/shipping/quote): destino resuelto desde ubigeos REALES,
   * precio del cotizador OFICIAL; courier no alcanzable → 502 VERBATIM.
   */
  @Post('quote')
  @Roles(...SHIPPING_ROLES)
  async quote(@Body() body: QuoteRequestBody) {
    return this.uc.quoteOlva.execute(body);
  }

  /**
   * Seguimiento REAL de la courier para UN pedido (solo con guía emitida):
   * la tarjeta solo se muestra con datos reales (nunca un placeholder ni un
   * evento inventado).
   */
  @Get('shipments/:orderNumber/tracking')
  @Roles(...SHIPPING_ROLES)
  async trackingForOrder(
    @Param('orderNumber') orderNumber: string,
  ): Promise<import('../application/track-shipment.use-case').ShipmentTrackingResponse> {
    return this.uc.trackShipment.execute(orderNumber);
  }

  /**
   * T26 — catálogo REAL de categorías Shalom + restricciones POR AGENCIA con
   * la selección del bulto sobre una ruta concreta (solo lectura).
   */
  @Get('couriers/shalom-products')
  @Roles(...SHIPPING_ROLES)
  async shalomProducts(
    @Query('origin') origin?: string,
    @Query('destiny') destiny?: string,
    @Query('show') show?: string,
    @Query('bulto') bulto?: string,
  ) {
    return this.uc.shalomProducts.execute(origin, destiny, show, bulto);
  }

  /** F4 — documento REAL de la courier (PDF) de la guía del pedido. */
  @Get('shipments/:orderNumber/courier-document')
  @Roles(...SHIPPING_ROLES)
  async courierDocument(
    @Param('orderNumber') orderNumber: string,
    @Res() res: Response,
  ): Promise<void> {
    const doc = await this.uc.courierDocument.getDocument(orderNumber);
    this.serveDocument(res, doc.body, doc.contentType, doc.filename);
  }

  /** S11 — estado del documento de courier (sin descargar bytes). */
  @Get('shipments/:orderNumber/courier-document/status')
  @Roles(...SHIPPING_ROLES)
  async courierDocumentStatus(
    @Param('orderNumber') orderNumber: string,
  ): Promise<import('../domain/courier-document').CourierDocumentStatusResponse> {
    return this.uc.courierDocument.getStatus(orderNumber);
  }

  /**
   * HU-007 CA-5 — RETENCIÓN POR CONTRACARGO persistida: OWNER/SUPER_ADMIN/
   * OPERATOR, auditada con quién y cuándo. Retenido → no se emite guía ni se
   * despacha. Devuelve lo PERSISTIDO (nunca el eco).
   */
  @Post('shipments/:id/hold-fraud')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR)
  async holdFraud(
    @Param('id') id: string,
    @Body() body: { reason?: string },
    @CurrentUser() user?: AuthUser,
  ) {
    return this.uc.fraudHold.execute(id, true, body?.reason, user);
  }

  /** HU-007 CA-5 — liberación de la retención (OWNER/SUPER_ADMIN/OPERATOR, auditada). */
  @Post('shipments/:id/release-fraud')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR)
  async releaseFraud(@Param('id') id: string, @CurrentUser() user?: AuthUser) {
    return this.uc.fraudHold.execute(id, false, undefined, user);
  }

  /**
   * T28 — cambio de courier ANTES de emitir la guía (solo envíos
   * pendientes); con guía emitida / recojo / courier inválido → 400 honesto.
   */
  @Post('shipments/:id/switch-carrier')
  @Roles(...SHIPPING_ROLES)
  async switchCarrier(
    @Param('id') id: string,
    @Body() body: { carrier?: 'shalom' | 'olva' },
    @CurrentUser() user?: AuthUser,
  ) {
    return this.uc.switchCarrier.execute(id, body?.carrier, user);
  }

  /** Catálogo oficial de distritos/ubigeos de Olva (cacheado 12h) + sugerencia. */
  @Get('couriers/olva-ubigeos')
  @Roles(...SHIPPING_ROLES)
  async getOlvaUbigeos(
    @Query('city') city?: string,
    @Query('province') province?: string,
    @Query('addressCard') addressCard?: string,
  ) {
    return this.uc.olvaCatalogs.getUbigeos(city, province, addressCard);
  }

  /** Catálogo oficial de tiendas/agentes Olva (cacheado 12h) para Tienda/Agente. */
  @Get('couriers/olva-offices')
  @Roles(...SHIPPING_ROLES)
  async getOlvaOffices(@Query('query') query?: string, @Query('ubigeoCode') ubigeoCode?: string) {
    return this.uc.olvaCatalogs.getOffices(query, ubigeoCode);
  }

  /** Emisión REAL de guía contra la courier resuelta por la regla T19b. */
  @Post('shipments/:orderNumber/emit-guide')
  @Roles(...SHIPPING_ROLES)
  async emitGuideForOrder(
    @Param('orderNumber') orderNumber: string,
    @CurrentUser() user: AuthUser,
    @Body() body?: EmitGuideRequestDto,
  ) {
    return this.emitGuide.execute(orderNumber, user, body?.carrier, {
      ubigeoId: body?.ubigeoId,
      cargoFlag: body?.cargoFlag,
      originAgencyId: body?.originAgencyId,
      destinationAgencyId: body?.destinationAgencyId,
      destinationAddress: body?.destinationAddress,
      shalomClave: body?.shalomClave,
      payAtDestination: body?.payAtDestination,
    });
  }

  /** T29 (S25) — cambiar la clave manual de 4 dígitos en Shalom Y en FUSE. */
  @Post('shipments/:orderNumber/update-shalom-clave')
  @Roles(...SHIPPING_ROLES)
  async updateShalomClave(
    @Param('orderNumber') orderNumber: string,
    @CurrentUser() user: AuthUser,
    @Body() body: { shalomClave?: string },
  ) {
    return this.uc.updateShalomClave.execute(orderNumber, body?.shalomClave, user);
  }

  /** Fallback honesto: el operador registra la guía y el PIN a mano. */
  @Post('shipments/:orderNumber/register-guide')
  @Roles(...SHIPPING_ROLES)
  async registerGuideForOrder(
    @Param('orderNumber') orderNumber: string,
    @Body() body: RegisterGuideDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.registerGuide.execute(orderNumber, body, user);
  }

  /** S8 (T8a) — datos saneados para autocompletar la extensión fuse-x-olva. */
  @Get('shipments/:orderNumber/olva-prefill')
  @Roles(...SHIPPING_ROLES)
  async getOlvaPrefill(@Param('orderNumber') orderNumber: string) {
    return this.uc.olvaPrefill.execute(orderNumber);
  }

  /** S8 (T8a) — adjunta guía Olva y rótulo PDF capturados post-pago. */
  @Post('shipments/:orderNumber/attach-olva-guide')
  @HttpCode(HttpStatus.OK)
  @Roles(...SHIPPING_ROLES)
  async attachOlvaGuideFromExtension(
    @Param('orderNumber') orderNumber: string,
    @Body() body: AttachOlvaGuideBody,
    @CurrentUser() user?: AuthUser,
  ) {
    return this.uc.olvaExtension.attachGuide(orderNumber, body, user);
  }

  /** S35-API — snapshot real de seguimiento Olva (bloqueo WAF 202 sgcaptcha). */
  @Post('shipments/:orderNumber/olva-tracking-snapshot')
  @HttpCode(HttpStatus.OK)
  @Roles(...SHIPPING_ROLES)
  async saveOlvaTrackingSnapshot(
    @Param('orderNumber') orderNumber: string,
    @Body() body: OlvaTrackingSnapshotBody,
    @CurrentUser() user?: AuthUser,
  ) {
    return this.uc.olvaExtension.saveTrackingSnapshot(orderNumber, body, user);
  }

  /** T8 (S13) — carga de evidencia de entrega (multipart `files`, máx 3 × 5 MB). */
  @Post('shipments/:orderNumber/evidence')
  @Roles(...SHIPPING_ROLES)
  async uploadEvidence(
    @Param('orderNumber') orderNumber: string,
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
  ) {
    return this.uc.deliveryEvidence.upload(
      orderNumber,
      () => parseMultipartFiles(req as any) as Promise<EvidenceUploadFile[]>,
      user,
    );
  }

  /** T8 (S13) — lista evidencias de entrega persistidas para un pedido. */
  @Get('shipments/:orderNumber/evidence')
  @Roles(...SHIPPING_ROLES)
  async listEvidence(@Param('orderNumber') orderNumber: string) {
    return this.uc.deliveryEvidence.list(orderNumber);
  }

  /** T8 (S13) — descarga autenticada validando pertenencia al pedido. */
  @Get('shipments/:orderNumber/evidence/:fileId')
  @Roles(...SHIPPING_ROLES)
  async downloadEvidence(
    @Param('orderNumber') orderNumber: string,
    @Param('fileId') fileId: string,
    @Res() res: Response,
  ): Promise<void> {
    const doc = await this.uc.deliveryEvidence.download(orderNumber, fileId);
    this.serveDocument(res, doc.body, doc.contentType, doc.filename);
  }

  /**
   * Importación manual de la sesión Shalom (ruta «SI»): el operador pega el
   * encabezado Cookie de pro.shalom.pe. El valor NUNCA se registra en logs
   * ni en la auditoría.
   */
  @Post('couriers/shalom-session')
  @HttpCode(HttpStatus.OK)
  @Roles(...SHIPPING_ROLES)
  async importShalomSession(
    @Body() body: { cookie?: string },
    @CurrentUser() user: AuthUser,
  ) {
    return this.uc.courierSession.importSession(body?.cookie, user);
  }

  /** Verificación de credenciales con una llamada inocua por courier. */
  @Get('couriers/session')
  @Roles(...SHIPPING_ROLES)
  async couriersSession() {
    return this.uc.courierSession.status();
  }

  /** Sirve bytes como documento (usa los magic bytes %PDF si el tipo duda). */
  private serveDocument(
    res: Response,
    body: Buffer,
    contentType: string,
    filename: string,
  ): void {
    const isPdfMagic = body.length > 4 && body.subarray(0, 5).toString('latin1') === '%PDF-';
    const type =
      isPdfMagic && !/pdf/i.test(contentType)
        ? 'application/pdf'
        : contentType || 'application/octet-stream';
    res.status(200);
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(body);
  }
}
