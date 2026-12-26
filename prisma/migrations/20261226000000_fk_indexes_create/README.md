# Remediación `fk_indexes_create` (DB-09)

> ## ⚠️ NOT YET APPLIED — NO EJECUTADA EN NINGUNA BASE DE DATOS
>
> Esta migración **no se ha corrido en `fuse-prod`, ni en dev, ni en ningún
> entorno** por la tarea de remediación. Se commitea como artefacto
> documentado; aplicarla (`pnpm db:deploy` / `prisma migrate deploy`) es una
> **decisión del usuario** sobre la base real.

## Qué hace

4 `CREATE INDEX IF NOT EXISTS` sobre las FOREIGN KEYs que `guardian_db.py`
reportaba sin índice (DB-09):

| FK | Índice creado | Tabla |
|---|---|---|
| `AuditLog.userId` | `AuditLog_userId_idx` | `audit_logs` |
| `VariantMapping.sharedGroupId` | `VariantMapping_sharedGroupId_idx` | `variant_mappings` |
| `CampaignItem.campaignId` | `CampaignItem_campaignId_idx` | `campaign_items` |
| `CampaignItem.variantMappingId` | `CampaignItem_variantMappingId_idx` | `campaign_items` |

Los 4 índices están declarados también en `prisma/schema.prisma`
(`@@index([...])` en cada modelo), así que `db push` los recrea desde el
esquema si hiciera falta.

## Clase de migración

- **ADDITIVE-SAFE**: sólo `CREATE INDEX IF NOT EXISTS`. No crea ni altera
  tablas, no toca datos, no hay `DROP`/`ALTER TYPE` (Expand → Contract no
  aplica). Idempotente: re-ejecutarla no cambia nada.
- **Rollback**: `DROP INDEX IF EXISTS` de cada índice de la tabla de arriba.

## Por qué

Los índices de FK evitan table scans en `users`/`shared_stock_groups`/
`campaigns`/`variant_mappings` al actualizar o borrar filas padre
(`ON DELETE SET NULL`/`CASCADE` en las 4 relaciones).
