import { InventoryController } from './inventory.controller';
import { StockCronScheduler } from './stock-cron.scheduler';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { IErpPort } from '../../../shared/ports/erp.port';
import { IShopifyPort } from '../../../shared/ports/shopify.port';
import { EffectiveStockPolicy } from '../domain/effective-stock-policy';
import {
  InventoryMappingReadPort,
  InventorySnapshotWritePort,
  ShopInventoryWritePort,
  StockAuditPort,
} from '../application/inventory.ports';
import { GetInventorySnapshotsUseCase } from '../application/get-inventory-snapshots.use-case';
import { GetInventoryPricesUseCase } from '../application/get-inventory-prices.use-case';
import { GetStockHistoryUseCase } from '../application/get-stock-history.use-case';
import { CreateStockAdjustmentUseCase } from '../application/create-stock-adjustment.use-case';
import { PublishStockVariantUseCase } from '../application/publish-stock-variant.use-case';
import { PrismaInventoryMappingRepository } from './prisma-inventory-mapping.repository';
import { PrismaInventorySnapshotWriter } from './prisma-inventory-snapshot.writer';
import { ShopifyInventoryWriteAdapter } from './shopify-inventory-write.adapter';
import { InventoryAuditLogWriter } from './inventory-audit-log.writer';

export const MAPPINGS_FIXTURE = [
  {
    id: 'map-1',
    shopifyVariantId: '454102231',
    shopifyProductId: '8552196931684',
    shopifyInventoryItemId: '51228954722401',
    shopifySku: 'BCK-BURG-S',
    bsaleProductId: 200,
    bsaleVariantId: 146417,
    bsaleSku: 'BCK-BURG-S',
    productName: 'Hoodie Blackroot Burgundy',
    size: 'S',
  },
  {
    id: 'map-2',
    shopifyVariantId: '454102232',
    shopifyProductId: '8552196931684',
    shopifyInventoryItemId: '51228954722402',
    shopifySku: 'BCK-BURG-M',
    bsaleProductId: 200,
    bsaleVariantId: 146418,
    bsaleSku: 'BCK-BURG-M',
    productName: 'Hoodie Blackroot Burgundy',
    size: 'M',
  },
  {
    id: 'map-3',
    shopifyVariantId: '454102233',
    shopifyProductId: '8552196931684',
    shopifyInventoryItemId: '51228954722403',
    shopifySku: 'BCK-BURG-L',
    bsaleProductId: 200,
    bsaleVariantId: 146419,
    bsaleSku: 'BCK-BURG-L',
    productName: 'Hoodie Blackroot Burgundy',
    size: 'L',
  },
];

export interface InventoryMockPrisma {
  variantMapping: { findMany: jest.Mock };
}

export interface InventoryHarness {
  controller: InventoryController;
  mockScheduler: jest.Mocked<StockCronScheduler>;
  mockPrisma: InventoryMockPrisma;
  mockErpPort: jest.Mocked<IErpPort>;
  mockShopifyPort: jest.Mocked<IShopifyPort>;
  mockAuditCreate?: jest.Mock;
  mockExecuteRaw?: jest.Mock;
  mockSnapshotUpsert?: jest.Mock;
  mappingPort: InventoryMappingReadPort;
  snapshotWritePort: InventorySnapshotWritePort;
  shopWritePort: ShopInventoryWritePort;
  auditPort: StockAuditPort;
}

/**
 * Harness compartido por los specs split de inventory.controller (G-06):
 * mocks frescos por test + controlador armado con los casos de uso reales
 * detrás de los adaptadores, de modo que los cuerpos de test originales
 * assertan sobre los mismos mocks de Prisma/ERP/Shopify de siempre.
 */
export function createInventoryHarness(): InventoryHarness {
  const mockScheduler = {
    triggerManualSync: jest.fn(),
  } as unknown as jest.Mocked<StockCronScheduler>;

  const mockPrisma: InventoryMockPrisma = {
    variantMapping: {
      findMany: jest.fn().mockResolvedValue(MAPPINGS_FIXTURE),
    },
  };

  const mockErpPort = {
    fetchOfficeStocks: jest.fn(),
    fetchVariantPrices: jest.fn(),
    fetchStockHistory: jest.fn(),
    emitSalesDocument: jest.fn(),
    resolveOrCreateClient: jest.fn(),
    addDocumentComment: jest.fn(),
    addClientNote: jest.fn(),
    readDocumentObservations: jest.fn(),
    readClientNote: jest.fn(),
  } as unknown as jest.Mocked<IErpPort>;

  const mockShopifyPort = {
    setInventoryQuantities: jest.fn(),
    fetchVariantPrices: jest.fn(),
    fetchInventoryQuantities: jest.fn(),
  } as unknown as jest.Mocked<IShopifyPort>;

  const mappingPort = new PrismaInventoryMappingRepository(
    mockPrisma as unknown as PrismaService,
  );
  const snapshotWritePort = new PrismaInventorySnapshotWriter(
    mockPrisma as unknown as PrismaService,
  );
  const shopWritePort = new ShopifyInventoryWriteAdapter(mockShopifyPort);
  const auditPort = new InventoryAuditLogWriter(null, mockPrisma as unknown as PrismaService);

  const controller = new InventoryController(
    mockScheduler,
    new GetInventorySnapshotsUseCase(mappingPort),
    new GetInventoryPricesUseCase(mappingPort, mockErpPort, mockShopifyPort),
    new GetStockHistoryUseCase(mappingPort, mockErpPort),
    new CreateStockAdjustmentUseCase(mappingPort, snapshotWritePort, shopWritePort, auditPort),
    new PublishStockVariantUseCase(
      mappingPort,
      snapshotWritePort,
      shopWritePort,
      auditPort,
      new EffectiveStockPolicy(),
    ),
  );

  return {
    controller,
    mockScheduler,
    mockPrisma,
    mockErpPort,
    mockShopifyPort,
    mappingPort,
    snapshotWritePort,
    shopWritePort,
    auditPort,
  };
}

/**
 * Mocks de la suite «Ajustes end-to-end» (Unidad 3b): auditoría, SQL crudo,
 * columnas fuse_* y fixture de mappings con snapshot (idx 2 = -2/0/0/3/0).
 */
export function applyMutationMocks(h: InventoryHarness): void {
  h.mockAuditCreate = jest.fn().mockResolvedValue({ id: 'audit-1' });
  h.mockExecuteRaw = jest.fn().mockResolvedValue(1);
  h.mockSnapshotUpsert = jest.fn().mockResolvedValue({});

  (h.mockPrisma as any).auditLog = { create: h.mockAuditCreate };
  (h.mockPrisma as any).$executeRaw = h.mockExecuteRaw;
  (h.mockPrisma as any).$executeRawUnsafe = jest.fn().mockResolvedValue(0);
  (h.mockPrisma as any).inventorySnapshot = {
    upsert: h.mockSnapshotUpsert,
  };

  h.mockPrisma.variantMapping.findMany.mockResolvedValue(
    MAPPINGS_FIXTURE.map((m, idx) => ({
      ...m,
      snapshot: {
        shopifyVariantId: m.shopifyVariantId,
        bsaleOfficeAvailable: idx === 2 ? -2 : 4,
        reservedUnfulfilledQty: 0,
        effectiveTargetQty: idx === 2 ? 0 : 3,
        shopifyPublishedQty: idx === 2 ? 0 : 3,
      },
    })),
  );
}

/** Estado de SHOPIFY_INVENTORY_WRITES_ENABLED al cargar el spec. */
export const ORIGINAL_WRITES_ENV = process.env.SHOPIFY_INVENTORY_WRITES_ENABLED;

/** Restaura el entorno de escrituras en tienda (afterEach de los specs). */
export function restoreWritesEnv(): void {
  if (ORIGINAL_WRITES_ENV === undefined) {
    delete process.env.SHOPIFY_INVENTORY_WRITES_ENABLED;
  } else {
    process.env.SHOPIFY_INVENTORY_WRITES_ENABLED = ORIGINAL_WRITES_ENV;
  }
}
