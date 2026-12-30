-- Remediación guardian-remediation-v1 (hallazgo 4) — DB-09: índices para las
-- 4 FOREIGN KEYs sin índice reportadas por guardian_db:
--   AuditLog.userId, VariantMapping.sharedGroupId,
--   CampaignItem.campaignId, CampaignItem.variantMappingId.
--
-- CLASE: ADDITIVE-SAFE — sólo `CREATE INDEX IF NOT EXISTS`; no crea ni altera
-- tablas, no toca datos, no es destructivo. Idempotente.
--
-- ESTADO: LISTA PARA APLICAR — se aplica en el próximo deploy con backup
-- previo (`pnpm db:deploy` / `prisma migrate deploy`, con un `backup.sh
-- --label <tag>` antes). Todavía NO está aplicada a ninguna base de datos;
-- el padre la aplica en producción en el momento del deploy (esta tarea no
-- toca ninguna base). Idempotente: repetir `CREATE INDEX IF NOT EXISTS` sobre
-- un índice ya existente es un no-op, así que re-ejecutarla es seguro.
-- Rollback: DROP INDEX de cada índice creado por este archivo.
--
-- Nombres al estilo Prisma (convención `Model_campo_idx`, igual que la
-- migración Fase 4 `20261224000001_orders_journal_contract`).

CREATE INDEX IF NOT EXISTS "AuditLog_userId_idx" ON "audit_logs"("userId");
CREATE INDEX IF NOT EXISTS "VariantMapping_sharedGroupId_idx" ON "variant_mappings"("sharedGroupId");
CREATE INDEX IF NOT EXISTS "CampaignItem_campaignId_idx" ON "campaign_items"("campaignId");
CREATE INDEX IF NOT EXISTS "CampaignItem_variantMappingId_idx" ON "campaign_items"("variantMappingId");
