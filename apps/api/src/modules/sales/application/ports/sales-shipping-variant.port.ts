/**
 * G-07 — Puerto de configuración de la variante de servicio de envío que
 * usa la conversión RT → Envío (`BSALE_SHIPPING_VARIANT_LIMA` /
 * `BSALE_SHIPPING_VARIANT_PROV`).
 *
 * La aplicación NO lee el entorno (G-07): resuelve el id a través de este
 * puerto y el adaptador de infraestructura (`sales-queries.providers.ts`)
 * lee la variable en cada invocación, conservando la semántica por
 * petición del controlador original.
 */

/** Zona del flete usada por la conversión de recojo a envío. */
export type SalesShippingZone = 'lima' | 'provincia';

export interface SalesShippingVariantConfigPort {
  /** id de variante BSale del flete para la zona (default 453/454). */
  resolveShippingVariantId(zone: SalesShippingZone): number;
}

export const SALES_SHIPPING_VARIANT_CONFIG_PORT = Symbol(
  'SalesShippingVariantConfigPort',
);
