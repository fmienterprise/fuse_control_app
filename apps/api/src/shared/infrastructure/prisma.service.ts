import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/**
 * Idempotent CREATE TABLE guards for add-only operational tables that live
 * outside schema.prisma (queried via $queryRaw / $executeRaw by Shalom
 * session, DNI cache, and Olva label staging services).
 *
 * Fase 4 (T6) — DB-01 CERRADO: los `ALTER TABLE ADD COLUMN` en runtime que
 * este archivo ejecutaba (orders_journal ×45, inventory_snapshots ×9) fueron
 * eliminados. Sus columnas ya tienen hogar declarado:
 *  · `orders_journal.customer_phone` → `OrderJournal.customerPhone` (@map),
 *  · el resto de las add-only de orders_journal → sus 44 columnas viven en
 *    `orders`/`order_shipments` (§4.2) y el DROP de la migración Fase 4
 *    `20261224000001_orders_journal_contract` las retira del legado;
 *  · `inventory_snapshots.fuse_*` (9) → `InventorySnapshot` (@map).
 * Ningún DDL destructivo ni de columnas vive en código de aplicación.
 */
export const ADD_ONLY_SCHEMA_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS courier_sessions (
     id SERIAL PRIMARY KEY,
     courier TEXT NOT NULL,
     payload TEXT NOT NULL,
     imported_by TEXT,
     imported_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     last_used_at TIMESTAMP(3)
   )`,
  `CREATE TABLE IF NOT EXISTS dni_validation_cache (
     dni TEXT PRIMARY KEY,
     verdict TEXT NOT NULL,
     payload JSONB,
     source TEXT,
     checked_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
   )`,
  // Rótulos Olva capturados por la extensión que NO se pudieron asignar a un
  // pedido (destinatario distinto del pedido activo y sin coincidencia única).
  // El PDF vive aquí hasta que un operador lo asigne: jamás se descarta.
  `CREATE TABLE IF NOT EXISTS olva_label_staging (
     id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     guide_number TEXT NOT NULL,
     order_hint TEXT,
     receiver_document TEXT,
     receiver_phone TEXT,
     receiver_name TEXT,
     cost_pen NUMERIC(10,2),
     filename TEXT,
     document_url TEXT NOT NULL,
     created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     assigned_order_id UUID,
     assigned_at TIMESTAMP(3)
   )`,
];

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  async onModuleInit() {
    await this.$connect();
    await this.ensureAddOnlySchema();
  }

  async ensureAddOnlySchema(): Promise<void> {
    if (typeof this.$executeRawUnsafe !== 'function') return;
    for (const ddl of ADD_ONLY_SCHEMA_DDL) {
      try {
        await this.$executeRawUnsafe(ddl);
      } catch (err: any) {
        this.logger.error(
          `[DB SCHEMA] No se pudo asegurar esquema add-only: ${err?.message || err}`,
        );
      }
    }
    this.logger.log('[DB SCHEMA] Columnas y tablas add-only verificadas.');
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
