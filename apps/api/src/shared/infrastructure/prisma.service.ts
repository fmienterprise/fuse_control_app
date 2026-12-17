import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/**
 * Idempotent DDL statements for add-only operational columns/tables that live
 * outside schema.prisma (queried via $queryRaw / $executeRaw by emission,
 * shipping, fraud-hold, inventory adjustment, and Shalom session services).
 */
export const ADD_ONLY_SCHEMA_DDL: readonly string[] = [
  `ALTER TABLE orders_journal
     ADD COLUMN IF NOT EXISTS customer_phone TEXT,
     ADD COLUMN IF NOT EXISTS customer_address TEXT,
     ADD COLUMN IF NOT EXISTS customer_district TEXT,
     ADD COLUMN IF NOT EXISTS customer_province TEXT,
     ADD COLUMN IF NOT EXISTS customer_carrier_hint TEXT,
     ADD COLUMN IF NOT EXISTS sales_channel TEXT,
     ADD COLUMN IF NOT EXISTS seller_name TEXT,
     ADD COLUMN IF NOT EXISTS fraud_hold BOOLEAN NOT NULL DEFAULT FALSE,
     ADD COLUMN IF NOT EXISTS fraud_hold_reason TEXT,
     ADD COLUMN IF NOT EXISTS fraud_hold_by TEXT,
     ADD COLUMN IF NOT EXISTS fraud_hold_at TIMESTAMP(3),
     ADD COLUMN IF NOT EXISTS fraud_hold_released_by TEXT,
     ADD COLUMN IF NOT EXISTS fraud_hold_released_at TIMESTAMP(3),
     ADD COLUMN IF NOT EXISTS shipping_flow_state TEXT,
     ADD COLUMN IF NOT EXISTS shipping_tracking_snapshot JSONB,
     ADD COLUMN IF NOT EXISTS shipping_carrier TEXT,
     ADD COLUMN IF NOT EXISTS shipping_guide_number TEXT,
     ADD COLUMN IF NOT EXISTS shipping_dispatch_serial TEXT,
     ADD COLUMN IF NOT EXISTS shipping_dispatch_retry BOOLEAN NOT NULL DEFAULT FALSE,
     ADD COLUMN IF NOT EXISTS shipping_security_code TEXT,
     ADD COLUMN IF NOT EXISTS shipping_document_url TEXT,
     ADD COLUMN IF NOT EXISTS shipping_emitted_at TIMESTAMP(3),
     ADD COLUMN IF NOT EXISTS shipping_emission_source TEXT,
     ADD COLUMN IF NOT EXISTS shipping_ose_id TEXT,
     ADD COLUMN IF NOT EXISTS shipping_shalom_clave TEXT,
     ADD COLUMN IF NOT EXISTS quote_bulto TEXT,
     ADD COLUMN IF NOT EXISTS quote_zona TEXT,
     ADD COLUMN IF NOT EXISTS quote_tariff_pen TEXT,
     ADD COLUMN IF NOT EXISTS delivery_mode TEXT,
     ADD COLUMN IF NOT EXISTS delivery_courier TEXT,
     ADD COLUMN IF NOT EXISTS delivery_branch_id TEXT,
     ADD COLUMN IF NOT EXISTS delivery_branch_name TEXT,
     ADD COLUMN IF NOT EXISTS delivery_branch_address TEXT,
     ADD COLUMN IF NOT EXISTS delivery_branch_department TEXT,
     ADD COLUMN IF NOT EXISTS delivery_choice_source TEXT,
     ADD COLUMN IF NOT EXISTS delivery_choice_conflict BOOLEAN NOT NULL DEFAULT FALSE,
     ADD COLUMN IF NOT EXISTS delivery_branch_found BOOLEAN,
     ADD COLUMN IF NOT EXISTS delivery_address2_raw TEXT,
     ADD COLUMN IF NOT EXISTS delivery_latitude DOUBLE PRECISION,
     ADD COLUMN IF NOT EXISTS delivery_longitude DOUBLE PRECISION,
     ADD COLUMN IF NOT EXISTS customer_instagram TEXT,
     ADD COLUMN IF NOT EXISTS delivery_zip TEXT,
     ADD COLUMN IF NOT EXISTS delivery_region TEXT,
     ADD COLUMN IF NOT EXISTS "responsibleName" TEXT,
     ADD COLUMN IF NOT EXISTS "responsibleAt" TIMESTAMP(3)`,
  `ALTER TABLE inventory_snapshots
     ADD COLUMN IF NOT EXISTS fuse_adjusted_qty INTEGER,
     ADD COLUMN IF NOT EXISTS fuse_previous_qty INTEGER,
     ADD COLUMN IF NOT EXISTS fuse_adjustment_reason TEXT,
     ADD COLUMN IF NOT EXISTS fuse_adjusted_by TEXT,
     ADD COLUMN IF NOT EXISTS fuse_adjusted_at TIMESTAMP(3),
     ADD COLUMN IF NOT EXISTS fuse_publish_action TEXT,
     ADD COLUMN IF NOT EXISTS fuse_publish_target_qty INTEGER,
     ADD COLUMN IF NOT EXISTS fuse_published_by TEXT,
     ADD COLUMN IF NOT EXISTS fuse_published_at TIMESTAMP(3)`,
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
