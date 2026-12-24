import { Test } from '@nestjs/testing';
import { InventoryModule } from './inventory.module';
import { InventoryController } from './infrastructure/inventory.controller';
import { StockCronScheduler } from './infrastructure/stock-cron.scheduler';
import { GetInventorySnapshotsUseCase } from './application/get-inventory-snapshots.use-case';
import { GetInventoryPricesUseCase } from './application/get-inventory-prices.use-case';
import { GetStockHistoryUseCase } from './application/get-stock-history.use-case';
import { CreateStockAdjustmentUseCase } from './application/create-stock-adjustment.use-case';
import { PublishStockVariantUseCase } from './application/publish-stock-variant.use-case';
import {
  INVENTORY_MAPPING_READ_PORT,
  INVENTORY_SNAPSHOT_WRITE_PORT,
  InventoryMappingReadPort,
  InventorySnapshotWritePort,
  SHOP_INVENTORY_WRITE_PORT,
  ShopInventoryWritePort,
  STOCK_AUDIT_PORT,
  StockAuditPort,
} from './application/inventory.ports';
import { PrismaInventoryMappingRepository } from './infrastructure/prisma-inventory-mapping.repository';
import { PrismaInventorySnapshotWriter } from './infrastructure/prisma-inventory-snapshot.writer';
import { ShopifyInventoryWriteAdapter } from './infrastructure/shopify-inventory-write.adapter';
import { InventoryAuditLogWriter } from './infrastructure/inventory-audit-log.writer';

/**
 * La compilación del grafo incluye AuthModule, cuyo JwtModule exige
 * JWT_SECRET; el spec pone un valor ficticio y lo restaura para no depender
 * del entorno de quien corre la suite.
 */
describe('InventoryModule — composición hexagonal del módulo de inventario', () => {
  const previousSecret = process.env.JWT_SECRET;

  beforeAll(() => {
    process.env.JWT_SECRET = 'inventory-module-spec-fake-secret';
  });

  afterAll(() => {
    if (previousSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = previousSecret;
    }
  });

  it('compone el controlador con los 5 casos de uso y resuelve los 4 puertos sobre sus adaptadores', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [InventoryModule],
    }).compile();

    expect(moduleRef.get(InventoryController)).toBeInstanceOf(InventoryController);
    expect(moduleRef.get(StockCronScheduler)).toBeInstanceOf(StockCronScheduler);
    expect(moduleRef.get(GetInventorySnapshotsUseCase)).toBeInstanceOf(
      GetInventorySnapshotsUseCase,
    );
    expect(moduleRef.get(GetInventoryPricesUseCase)).toBeInstanceOf(
      GetInventoryPricesUseCase,
    );
    expect(moduleRef.get(GetStockHistoryUseCase)).toBeInstanceOf(GetStockHistoryUseCase);
    expect(moduleRef.get(CreateStockAdjustmentUseCase)).toBeInstanceOf(
      CreateStockAdjustmentUseCase,
    );
    expect(moduleRef.get(PublishStockVariantUseCase)).toBeInstanceOf(
      PublishStockVariantUseCase,
    );

    // Resuelve cada token de puerto: un provider ausente o con token distinto
    // revierte aquí antes de tocar la ruta.
    expect(
      moduleRef.get<InventoryMappingReadPort>(INVENTORY_MAPPING_READ_PORT),
    ).toBeInstanceOf(PrismaInventoryMappingRepository);
    expect(
      moduleRef.get<InventorySnapshotWritePort>(INVENTORY_SNAPSHOT_WRITE_PORT),
    ).toBeInstanceOf(PrismaInventorySnapshotWriter);
    expect(moduleRef.get<ShopInventoryWritePort>(SHOP_INVENTORY_WRITE_PORT)).toBeInstanceOf(
      ShopifyInventoryWriteAdapter,
    );
    expect(moduleRef.get<StockAuditPort>(STOCK_AUDIT_PORT)).toBeInstanceOf(
      InventoryAuditLogWriter,
    );

    await moduleRef.close();
  });
});
