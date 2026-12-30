import { IsNumber, IsOptional, IsString } from 'class-validator';

/**
 * R2.1 — DTO REAL de `POST /inventory/adjustments`.
 *
 * El contrato vivía como `interface CreateInventoryAdjustmentInput`
 * (create-stock-adjustment.use-case.ts:20): al ser interface, se borraba en
 * runtime y el ValidationPipe global no validaba esta ruta.
 *
 * SPLIT DTO: la CLASE vive en la API (`interface/dto/`) y es la que
 * `inventory.controller.ts` declara en `@Body()`; la interface del caso de uso
 * se conserva intacta (forma 1:1, los objetos literales de los specs siguen
 * siendo asignables) y el FRONT no importa este tipo.
 *
 * Campos 1:1 con la interface anterior. `newQuantity` sigue siendo opcional
 * para que el caso de uso conserve sus mensajes de contrato exactos
 * (`INVALID_QUANTITY` / `MISSING_IDENTIFIER`); el pipe solo añade el rechazo
 * de tipos incorrectos y de campos desconocidos. El panel envía
 * `newQuantity` como número (ManagePanel.tsx:321 → `Number(newQty)`).
 */
export class CreateInventoryAdjustmentInput {
  @IsOptional()
  @IsString()
  sku?: string;

  @IsOptional()
  @IsString()
  variantId?: string;

  @IsOptional()
  @IsString()
  sizeLabel?: string;

  @IsOptional()
  @IsNumber()
  newQuantity?: number;

  @IsOptional()
  @IsString()
  reason?: string;
}
