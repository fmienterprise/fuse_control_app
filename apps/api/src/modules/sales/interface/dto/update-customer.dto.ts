import { IsOptional, IsString } from 'class-validator';

/**
 * R2.1 — DTO REAL de `POST /sales/orders/:id/update-customer`.
 *
 * Reemplaza a la `interface UpdateCustomerBody` (update-customer.use-case.ts)
 * como metatype de `@Body()` en `sales.controller.ts`: la interface se borra
 * en runtime y el ValidationPipe global no validaba nada en esta ruta (mass
 * assignment solo mitigado a mano en el caso de uso).
 *
 * SPLIT DTO: la clase vive en la API (`interface/dto/`), el caso de uso la
 * re-exporta para no romper el import del controlador, y ninguna interface de
 * este contrato se mueve de su módulo — el FRONT no importa este tipo.
 *
 * Campos 1:1 con la interface anterior + `customerDocumentType`, que el panel
 * SIEMPRE envía (`validateCustomerEditForm().normalized`, sales/view/page.tsx)
 * y que el caso de uso ya consumía vía `(body as any)?.customerDocumentType`
 * (update-customer.use-case.ts:91). Sin él en el DTO, `forbidNonWhitelisted`
 * habría rechazado el body real del panel.
 *
 * Todos opcionales: el caso de uso mantiene su mensaje de contrato
 * `NO_UPDATABLE_FIELDS` cuando no llega ningún campo.
 */
export class UpdateCustomerBody {
  @IsOptional()
  @IsString()
  customerName?: string;

  @IsOptional()
  @IsString()
  customerDniRuc?: string;

  @IsOptional()
  @IsString()
  customerDocument?: string;

  @IsOptional()
  @IsString()
  customerDocumentType?: string;

  @IsOptional()
  @IsString()
  customerPhone?: string;

  @IsOptional()
  @IsString()
  customerAddress?: string;

  @IsOptional()
  @IsString()
  customerDistrict?: string;

  @IsOptional()
  @IsString()
  customerProvince?: string;

  @IsOptional()
  @IsString()
  salesChannel?: string;

  @IsOptional()
  @IsString()
  sellerName?: string;
}
