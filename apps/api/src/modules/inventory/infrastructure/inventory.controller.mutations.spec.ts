import { InventoryController } from './inventory.controller';
import { IErpPort } from '../../../shared/ports/erp.port';
import { IShopifyPort } from '../../../shared/ports/shopify.port';
import {
  applyMutationMocks,
  createInventoryHarness,
  InventoryHarness,
  MAPPINGS_FIXTURE,
  restoreWritesEnv,
} from './inventory.controller.harness';

describe('POST /api/inventory/adjustments & POST /api/inventory/publish (Unidad 3b — Ajustes end-to-end)', () => {
  let controller: InventoryController;
  let mockPrisma: InventoryHarness['mockPrisma'];
  let mockErpPort: jest.Mocked<IErpPort>;
  let mockShopifyPort: jest.Mocked<IShopifyPort>;
  let mockAuditCreate: jest.Mock;
  let mockSnapshotUpdateMany: jest.Mock;
  let mockSnapshotUpsert: jest.Mock;

  const actor = {
    id: '11111111-2222-3333-4444-555555555555',
    email: 'samir@fuseapprl.com',
    fullName: 'Samir (Dirección FUSE)',
    role: 'Ow' as any,
  };

  beforeEach(() => {
    const h = createInventoryHarness();
    controller = h.controller;
    mockPrisma = h.mockPrisma;
    mockErpPort = h.mockErpPort;
    mockShopifyPort = h.mockShopifyPort;
    applyMutationMocks(h);
    mockAuditCreate = h.mockAuditCreate as jest.Mock;
    mockSnapshotUpdateMany = h.mockSnapshotUpdateMany as jest.Mock;
    mockSnapshotUpsert = h.mockSnapshotUpsert as jest.Mock;
  });

  afterEach(() => {
    restoreWritesEnv();
  });

  it('POST /api/inventory/adjustments: rechaza con 400 si falta reason o si newQuantity < 0', async () => {
    await expect(
      controller.createAdjustment(
        {
          sku: 'BCK-BURG-L',
          sizeLabel: 'L',
          newQuantity: 0,
          reason: '   ',
        },
        actor,
      ),
    ).rejects.toThrow(/reason|motivo/i);

    await expect(
      controller.createAdjustment(
        {
          sku: 'BCK-BURG-L',
          sizeLabel: 'L',
          newQuantity: -1,
          reason: 'Conteo físico',
        },
        actor,
      ),
    ).rejects.toThrow(/newQuantity|cantidad/i);

    expect(mockShopifyPort.setInventoryQuantities).not.toHaveBeenCalled();
    expect(mockAuditCreate).not.toHaveBeenCalled();
  });

  it('POST /api/inventory/adjustments: cuando la escritura en tienda está deshabilitada, persiste en FUSE + audita STOCK_ADJUSTED y devuelve appliedToShop:false honesto (NUNCA éxito falso)', async () => {
    process.env.SHOPIFY_INVENTORY_WRITES_ENABLED = 'false';

    const result = await controller.createAdjustment(
      {
        sku: 'BCK-BURG-L',
        sizeLabel: 'L',
        newQuantity: 2,
        reason: 'Conteo físico de almacén — diferencia detectada 24/11',
      },
      actor,
    );

    expect(result.persisted).toBe(true);
    expect(result.appliedToShop).toBe(false);
    expect(result.message).toBe(
      'Ajuste registrado en FUSE; la escritura en la tienda está deshabilitada',
    );
    expect(mockShopifyPort.setInventoryQuantities).not.toHaveBeenCalled();
    // Escritura TIPADA (sin SQL crudo): mismos valores que el UPDATE anterior.
    expect(mockSnapshotUpdateMany).toHaveBeenCalledTimes(1);
    expect(mockSnapshotUpdateMany).toHaveBeenCalledWith({
      where: { shopifyVariantId: '454102233' },
      data: {
        fuseAdjustedQty: 2,
        fusePreviousQty: -2,
        fuseAdjustmentReason: 'Conteo físico de almacén — diferencia detectada 24/11',
        fuseAdjustedBy: 'Samir (Dirección FUSE)',
        fuseAdjustedAt: expect.any(Date),
      },
    });
    expect(mockAuditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          actionCode: 'STOCK_ADJUSTED',
          targetRef: '454102233',
          payloadDiff: expect.objectContaining({
            sku: 'BCK-BURG-L',
            sizeLabel: 'L',
            oldQuantity: -2,
            newQuantity: 2,
            reason: 'Conteo físico de almacén — diferencia detectada 24/11',
            by: 'Samir (Dirección FUSE)',
            appliedToShop: false,
          }),
        }),
      }),
    );
  });

  it('POST /api/inventory/adjustments: cuando la escritura está habilitada, persiste, audita STOCK_ADJUSTED y llama exactamente a setInventoryQuantities con los valores reales', async () => {
    process.env.SHOPIFY_INVENTORY_WRITES_ENABLED = 'true';
    mockShopifyPort.setInventoryQuantities.mockResolvedValueOnce({
      success: true,
      updatedCount: 1,
      adjustmentGroupId: 'gid://shopify/InventoryAdjustmentGroup/999',
    });

    const result = await controller.createAdjustment(
      {
        variantId: '454102233',
        sizeLabel: 'L',
        newQuantity: 2,
        reason: 'Conteo físico validado en Lima Norte',
      },
      actor,
    );

    expect(result.persisted).toBe(true);
    expect(result.appliedToShop).toBe(true);
    expect(mockShopifyPort.setInventoryQuantities).toHaveBeenCalledTimes(1);
    expect(mockShopifyPort.setInventoryQuantities).toHaveBeenCalledWith([
      {
        inventoryItemId: '51228954722403',
        quantity: 2,
      },
    ]);
    expect(mockAuditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          actionCode: 'STOCK_ADJUSTED',
          targetRef: '454102233',
          payloadDiff: expect.objectContaining({
            oldQuantity: -2,
            newQuantity: 2,
            reason: 'Conteo físico validado en Lima Norte',
            by: 'Samir (Dirección FUSE)',
            appliedToShop: true,
          }),
        }),
      }),
    );
  });

  it('POST /api/inventory/publish: con escritura deshabilitada registra y audita STOCK_PUBLISHED / STOCK_UNPUBLISHED con appliedToShop:false honesto', async () => {
    process.env.SHOPIFY_INVENTORY_WRITES_ENABLED = 'false';

    const pubRes = await controller.publishVariant(
      {
        sku: 'BCK-BURG-S',
        sizeLabel: 'S',
        action: 'publish',
      },
      actor,
    );

    expect(pubRes.persisted).toBe(true);
    expect(pubRes.appliedToShop).toBe(false);
    expect(pubRes.message).toBe(
      'Ajuste registrado en FUSE; la escritura en la tienda está deshabilitada',
    );
    expect(mockShopifyPort.setInventoryQuantities).not.toHaveBeenCalled();
    expect(mockAuditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          actionCode: 'STOCK_PUBLISHED',
          targetRef: '454102231',
        }),
      }),
    );

    const unpubRes = await controller.publishVariant(
      {
        sku: 'BCK-BURG-S',
        sizeLabel: 'S',
        action: 'unpublish',
      },
      actor,
    );

    expect(unpubRes.persisted).toBe(true);
    expect(unpubRes.appliedToShop).toBe(false);
    expect(unpubRes.targetQuantity).toBe(0);
    expect(mockShopifyPort.setInventoryQuantities).not.toHaveBeenCalled();
    expect(mockAuditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          actionCode: 'STOCK_UNPUBLISHED',
          targetRef: '454102231',
        }),
      }),
    );
  });

  it('POST /api/inventory/publish: con escritura habilitada llama a setInventoryQuantities con disponibilidad calculada (publish) y 0 (unpublish)', async () => {
    process.env.SHOPIFY_INVENTORY_WRITES_ENABLED = 'true';
    mockShopifyPort.setInventoryQuantities.mockResolvedValue({
      success: true,
      updatedCount: 1,
    });

    const pubRes = await controller.publishVariant(
      {
        sku: 'BCK-BURG-S',
        sizeLabel: 'S',
        action: 'publish',
      },
      actor,
    );

    expect(pubRes.persisted).toBe(true);
    expect(pubRes.appliedToShop).toBe(true);
    expect(pubRes.targetQuantity).toBe(3);
    expect(mockShopifyPort.setInventoryQuantities).toHaveBeenCalledWith([
      {
        inventoryItemId: '51228954722401',
        quantity: 3,
      },
    ]);

    mockShopifyPort.setInventoryQuantities.mockClear();

    const unpubRes = await controller.publishVariant(
      {
        variantId: '454102231',
        sizeLabel: 'S',
        action: 'unpublish',
      },
      actor,
    );

    expect(unpubRes.persisted).toBe(true);
    expect(unpubRes.appliedToShop).toBe(true);
    expect(unpubRes.targetQuantity).toBe(0);
    expect(mockShopifyPort.setInventoryQuantities).toHaveBeenCalledWith([
      {
        inventoryItemId: '51228954722401',
        quantity: 0,
      },
    ]);
  });

  it('no incluye bsaleVariantId en el WHERE de Prisma cuando variantId es un ID Shopify de 64 bits (> INT4)', async () => {
    process.env.SHOPIFY_INVENTORY_WRITES_ENABLED = 'false';
    const bigShopifyId = '67917270876260';
    mockPrisma.variantMapping.findMany.mockResolvedValue([
      {
        ...MAPPINGS_FIXTURE[0],
        shopifyVariantId: bigShopifyId,
        snapshot: {
          bsaleOfficeAvailable: 10,
          reservedUnfulfilledQty: 0,
          effectiveTargetQty: 3,
          shopifyPublishedQty: 3,
          lastSyncedAt: new Date(),
        },
        sharedGroup: null,
      },
    ]);
    mockErpPort.fetchStockHistory.mockResolvedValue([]);

    await controller.getHistory(undefined, bigShopifyId);
    await controller.createAdjustment(
      { variantId: bigShopifyId, sizeLabel: 'S', newQuantity: 2, reason: 'Conteo físico' },
      actor,
    );
    await controller.publishVariant(
      { variantId: bigShopifyId, sizeLabel: 'S', action: 'publish' },
      actor,
    );

    for (const call of mockPrisma.variantMapping.findMany.mock.calls) {
      const orClauses = call[0]?.where?.OR ?? [];
      const hasBsaleFilter = orClauses.some((c: Record<string, unknown>) => 'bsaleVariantId' in c);
      expect(hasBsaleFilter).toBe(false);
    }
  });
});
