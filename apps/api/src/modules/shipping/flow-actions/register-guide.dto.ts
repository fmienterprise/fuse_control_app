import { IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';

/**
 * Cuerpo de POST /api/shipping/shipments/:orderNumber/register-guide.
 * Fallback honesto cuando la courier no permite emitir por API (p. ej.
 * desafío de CAPTCHA en Shalom): el operador pega la guía y — SOLO para
 * Shalom — el PIN que le devolvió el portal (obligatorio, alfanumérico de 4).
 * Olva es envío a domicilio: NO EXISTE PIN, `securityCode` se ignora.
 * `carrier` es el courier que el panel
 * afirma tener elegido: si contradice al courier ya cotizado en el pedido,
 * el backend responde 400 en vez de registrar con la courier equivocada.
 */
export class RegisterGuideDto {
  @IsString()
  @IsNotEmpty()
  guideNumber: string;

  @IsString()
  @IsOptional()
  securityCode?: string;

  @IsString()
  @IsOptional()
  documentUrl?: string;

  @IsOptional()
  @IsIn(['shalom', 'olva'])
  carrier?: 'shalom' | 'olva';

  /** Clave manual de 4 dígitos exigida por Shalom al registrar la guía.
   * Para Olva no existe (entrega a domicilio): siempre null. El operador debe
   * teclearla; si no se provee, el backend responde 400. */
  shalomClave?: string;
}
