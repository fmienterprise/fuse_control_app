/**
 * Configuración de FUSE resuelta en INFRAESTRUCTURA (G-07): la aplicación y
 * el dominio jamás leen `process.env` directamente.
 */
export const SHIPPING_SETTINGS_PORT = Symbol('SHIPPING_SETTINGS_PORT');

export interface ShippingSettingsPort {
  /** SHALOM_PRODUCT_ID — producto fijo de la selección de catálogo. */
  shalomProductId(): string | null;
  /** SHALOM_ORIGIN_AGENCY_ID — agencia de origen por defecto (532). */
  shalomOriginAgencyId(): number;
  /** Identidad del remitente para el rótulo (FUSE_SENDER_DOCUMENT/PHONE). */
  senderDocument(): string | null;
  senderPhone(): string | null;
  /** ¿Shopify configurado para los detalles de entrega? */
  shopifyConfigured(): boolean;
}
