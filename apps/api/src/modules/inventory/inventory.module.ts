import { Module } from '@nestjs/common';
import { EffectiveStockPolicy } from './domain/effective-stock-policy';
import { DeltaCalculator } from './domain/delta-calculator';
import {
  SyncOfficeStockUseCase,
  SYNC_STOCK_REPOSITORIES,
} from './application/sync-office-stock.use-case';
import { StockCronScheduler } from './infrastructure/stock-cron.scheduler';
import { PrismaSyncStockRepository } from './infrastructure/prisma-sync-stock.repository';
import { InventoryController } from './infrastructure/inventory.controller';
import { ERP_PORT } from '../../shared/ports/erp.port';
import { BsaleErpAdapter } from '../../shared/adapters/bsale/bsale-erp.adapter';
import { DefaultBsaleHttpClient } from '../../shared/adapters/bsale/bsale-http.client';
import { BsaleInstanceMetadataService } from '../../shared/adapters/bsale/bsale-instance-metadata.service';
import { SHOPIFY_PORT } from '../../shared/ports/shopify.port';
import { STOCK_SYNC_CONFIG_PORT } from '../../shared/ports/stock-sync-config.port';
import { EnvStockSyncConfig } from './infrastructure/env-stock-sync-config';
import {
  ShopifyGraphqlAdapter,
} from '../../shared/adapters/shopify/shopify-graphql.adapter';
import { DefaultShopifyGraphqlClient } from '../../shared/adapters/shopify/shopify-oauth-graphql.client';
import { PrismaService } from '../../shared/infrastructure/prisma.service';
import { AuditLogWriter } from '../../shared/infrastructure/audit-log.writer';
import { AuthModule } from '../auth/auth.module';

@Module({
  imports: [AuthModule],
  controllers: [InventoryController],
  providers: [
    PrismaService,
    AuditLogWriter,
    EffectiveStockPolicy,
    DeltaCalculator,
    SyncOfficeStockUseCase,
    StockCronScheduler,
    BsaleInstanceMetadataService,
    {
      provide: SYNC_STOCK_REPOSITORIES,
      useClass: PrismaSyncStockRepository,
    },
    {
      // G-07 — BSALE_OFFICE_ID se resuelve en infraestructura, no en la
      // capa de aplicación del caso de uso de sync de stock.
      provide: STOCK_SYNC_CONFIG_PORT,
      useClass: EnvStockSyncConfig,
    },
    {
      provide: ERP_PORT,
      useFactory: (metadata: BsaleInstanceMetadataService) =>
        new BsaleErpAdapter(new DefaultBsaleHttpClient(), metadata),
      inject: [BsaleInstanceMetadataService],
    },
    {
      provide: SHOPIFY_PORT,
      useFactory: () =>
        new ShopifyGraphqlAdapter(
          // 2026-10: changeFromQuantity obligatorio en inventorySetQuantities
          // (compareQuantity/ignoreCompareQuantity eliminados desde 2026-04).
          new DefaultShopifyGraphqlClient({ apiVersion: '2026-10' }),
          process.env.SHOPIFY_LOCATION_ID || 'gid://shopify/Location/86252781668',
        ),
    },
  ],
  exports: [SyncOfficeStockUseCase, StockCronScheduler],
})
export class InventoryModule {}
