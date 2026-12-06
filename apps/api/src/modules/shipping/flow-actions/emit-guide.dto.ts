import { IsIn, IsInt, IsOptional, IsString, Min } from 'class-validator';

/**
 * Cuerpo de POST /api/shipping/shipments/:orderNumber/emit-guide.
 * `carrier` es el courier que el panel afirma tener elegido (fase 1): sirve
 * como segunda señal de la resolución T19b y como red de seguridad — si
 * contradice al courier ya cotizado en el pedido, el backend responde 400 en
 * vez de emitir con la courier equivocada.
 * `ubigeoId` (opcional, solo Olva) permite al operador confirmar o corregir
 * manualmente el distrito/ubigeo del catálogo oficial de Olva antes de emitir.
 * `destinationAgencyId` (opcional, solo Shalom) permite al operador confirmar
 * o cambiar manualmente la sucursal destino de Shalom antes de emitir.
 */
export class EmitGuideDto {
  @IsOptional()
  @IsIn(['shalom', 'olva'])
  carrier?: 'shalom' | 'olva';

  @IsOptional()
  @IsString()
  ubigeoId?: string;

  @IsOptional()
  @IsString()
  cargoFlag?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  destinationAgencyId?: number;

  @IsOptional()
  @IsString()
  destinationAddress?: string;

  /** Clave manual de 4 dígitos exigida por Shalom al emitir la guía. Para
   * Olva se ignora (entrega a domicilio). El operador debe teclearla en el
   * panel; si no se provee, el backend responde 400. */
  shalomClave?: string;
}
