import { Type } from 'class-transformer';
import { IsArray, IsNumber, IsString, ValidateNested } from 'class-validator';

/**
 * R2.1 — DTO REAL de `POST /promotions/campaigns/upload`.
 *
 * El contrato vivía como `interface UploadCampaignBody`
 * (upload-campaign.use-case.ts:17): al ser interface, se borraba en runtime y
 * el ValidationPipe global no validaba esta ruta (aceptaba cualquier campo y
 * cualquier tipo dentro de `rows`).
 *
 * SPLIT DTO: la CLASE vive en la API (`interface/dto/`) y es la que
 * `promotions.controller.ts` declara en `@Body()`; la interface del caso de uso
 * se conserva intacta y el FRONT no importa este tipo (el panel V1 no tiene
 * uploader de campañas; los llamadores son la API/tests).
 *
 * Campos 1:1 con la interface anterior. `name`/`startAt`/`endAt` se validan
 * solo como string obligatorio para conservar los mensajes de contrato del
 * caso de uso (RN-301 / validación de fechas) cuando llegan vacíos.
 */
export class CampaignRowDto {
  @IsString()
  sku: string;

  @IsNumber()
  salePrice: number;

  @IsNumber()
  originalPrice: number;
}

export class UploadCampaignBody {
  @IsString()
  name: string;

  @IsString()
  startAt: string;

  @IsString()
  endAt: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CampaignRowDto)
  rows: CampaignRowDto[];
}
