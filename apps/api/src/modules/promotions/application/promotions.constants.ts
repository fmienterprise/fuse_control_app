/**
 * Motivo compartido del estado "en pausa" del módulo de promociones: el
 * cambio queda registrado en PostgreSQL sin mutar precios en Shopify. Se
 * refleja en `storeSyncReason` (`GET promotions/campaigns`) y en `reason`
 * (`POST promotions/campaigns/upload`).
 */
export const STORE_SYNC_PAUSED_REASON =
  'Módulo de promociones en pausa: cambio registrado en PostgreSQL sin mutar precios en Shopify.';
