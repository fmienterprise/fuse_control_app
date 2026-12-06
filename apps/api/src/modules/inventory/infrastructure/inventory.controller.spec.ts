import { InventoryController } from './inventory.controller';
import { StockCronScheduler } from './stock-cron.scheduler';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { IErpPort } from '../../../shared/ports/erp.port';
import { IShopifyPort } from '../../../shared/ports/shopify.port';

describe('InventoryController — GET /api/inventory/prices (BSale vs Shopify)', () => {
  let controller: InventoryController;
  let mockScheduler: jest.Mocked<StockCronScheduler>;
  let mockPrisma: { variantMapping: { findMany: jest.Mock } };
  let mockErpPort: jest.Mocked<IErpPort>;
  let mockShopifyPort: jest.Mocked<IShopifyPort>;

  const MAPPINGS_FIXTURE = [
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

  beforeEach(() => {
    mockScheduler = {
      triggerManualSync: jest.fn(),
    } as unknown as jest.Mocked<StockCronScheduler>;

    mockPrisma = {
      variantMapping: {
        findMany: jest.fn().mockResolvedValue(MAPPINGS_FIXTURE),
      },
    };

    mockErpPort = {
      fetchOfficeStocks: jest.fn(),
      fetchVariantPrices: jest.fn(),
      fetchStockHistory: jest.fn(),
      emitSalesDocument: jest.fn(),
      resolveOrCreateClient: jest.fn(),
      addDocumentComment: jest.fn(),
      addClientNote: jest.fn(),
      readDocumentObservations: jest.fn(),
      readClientNote: jest.fn(),
    };

    mockShopifyPort = {
      setInventoryQuantities: jest.fn(),
      fetchVariantPrices: jest.fn(),
      fetchInventoryQuantities: jest.fn(),
    };

    controller = new InventoryController(
      mockScheduler,
      mockPrisma as unknown as PrismaService,
      mockErpPort,
      mockShopifyPort,
    );
  });

  it('calcula parity al centavo exacto cuando ambas plataformas responden (alineado y con diferencia)', async () => {
    mockErpPort.fetchVariantPrices.mockResolvedValueOnce([
      {
        variantId: 146417,
        productId: 200,
        productName: 'Hoodie Blackroot Burgundy',
        sku: 'BCK-BURG-S',
        description: 'S',
        price: 89.0,
        netPrice: 75.423729,
      },
      {
        variantId: 146418,
        productId: 200,
        productName: 'Hoodie Blackroot Burgundy',
        sku: 'BCK-BURG-M',
        description: 'M',
        price: 89.0,
        netPrice: 75.423729,
      },
      {
        variantId: 146419,
        productId: 200,
        productName: 'Hoodie Blackroot Burgundy',
        sku: 'BCK-BURG-L',
        description: 'L',
        price: 89.0,
        netPrice: 75.423729,
      },
    ]);

    mockShopifyPort.fetchVariantPrices.mockResolvedValueOnce([
      {
        variantId: '454102231',
        sku: 'BCK-BURG-S',
        price: 89.0,
        compareAtPrice: null,
      },
      {
        variantId: '454102232',
        sku: 'BCK-BURG-M',
        price: 99.5,
        compareAtPrice: 119.0,
      },
      {
        variantId: '454102233',
        sku: 'BCK-BURG-L',
        price: 88.99,
        compareAtPrice: null,
      },
    ]);

    const response = await controller.getPrices('Blackroot');

    expect(mockPrisma.variantMapping.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [
            { productName: { contains: 'Blackroot', mode: 'insensitive' } },
            { bsaleSku: { contains: 'Blackroot', mode: 'insensitive' } },
            { shopifySku: { contains: 'Blackroot', mode: 'insensitive' } },
          ],
        },
      }),
    );

    expect(response.ok).toBe(true);
    expect(response.available).toBe(true);
    expect(response.total).toBe(3);

    // Talla S: 89.00 vs 89.00 → alineado al centavo
    expect(response.items[0]).toMatchObject({
      sku: 'BCK-BURG-S',
      variantId: '454102231',
      sizeLabel: 'S',
      bsale: {
        price: 89.0,
        netPrice: 75.423729,
        ok: true,
        available: true,
      },
      shopify: {
        price: 89.0,
        compareAtPrice: null,
        ok: true,
        available: true,
      },
      parity: {
        aligned: true,
        difference: 0,
      },
    });

    // Talla M: 89.00 vs 99.50 (con compareAtPrice 119.00) → diferencia +10.50
    expect(response.items[1]).toMatchObject({
      sku: 'BCK-BURG-M',
      variantId: '454102232',
      sizeLabel: 'M',
      bsale: {
        price: 89.0,
        netPrice: 75.423729,
        ok: true,
      },
      shopify: {
        price: 99.5,
        compareAtPrice: 119.0,
        ok: true,
      },
      parity: {
        aligned: false,
        difference: 10.5,
      },
    });

    // Talla L: 89.00 vs 88.99 → diferencia de 1 centavo (-0.01) detectada con exactitud
    expect(response.items[2]).toMatchObject({
      sku: 'BCK-BURG-L',
      variantId: '454102233',
      sizeLabel: 'L',
      parity: {
        aligned: false,
        difference: -0.01,
      },
    });
  });

  it('marca BSALE_PRICE_MISSING y parity=null SOLO cuando la variante existe en BSale pero no tiene precio en la lista activa', async () => {
    mockErpPort.fetchVariantPrices.mockResolvedValueOnce([
      {
        variantId: 146417,
        productId: 200,
        productName: 'Hoodie Blackroot Burgundy',
        sku: 'BCK-BURG-S',
        description: 'S',
        price: 139.0,
        netPrice: 117.79661,
      },
      {
        variantId: 146418,
        productId: 200,
        productName: 'Hoodie Blackroot Burgundy',
        sku: 'BCK-BURG-M',
        description: 'M',
        price: null,
        netPrice: null,
      },
    ]);
    mockShopifyPort.fetchVariantPrices.mockResolvedValueOnce([
      {
        variantId: '454102231',
        sku: 'BCK-BURG-S',
        price: 139.0,
        compareAtPrice: 139.0,
      },
      {
        variantId: '454102232',
        sku: 'BCK-BURG-M',
        price: 139.0,
        compareAtPrice: 139.0,
      },
    ]);

    const response = await controller.getPrices('Blackroot');

    expect(response.ok).toBe(true);
    expect(response.items[0]).toMatchObject({
      sku: 'BCK-BURG-S',
      bsale: { price: 139.0, netPrice: 117.79661, ok: true, available: true },
      shopify: { price: 139.0, ok: true, available: true },
      parity: { aligned: true, difference: 0 },
    });
    expect(response.items[1]).toMatchObject({
      sku: 'BCK-BURG-M',
      bsale: {
        price: null,
        netPrice: null,
        ok: false,
        available: false,
        reason: 'BSALE_PRICE_MISSING',
      },
      shopify: { price: 139.0, ok: true, available: true },
      parity: null,
    });
  });

  it('cuando BSale falla responde bsale.ok=false, available=false y parity=null honesto (nunca 0 ni precios inventados)', async () => {
    mockErpPort.fetchVariantPrices.mockRejectedValueOnce(
      new Error('BSALE_READ_FAILED: GET /variants.json → 503 Service Unavailable'),
    );
    mockShopifyPort.fetchVariantPrices.mockResolvedValueOnce([
      {
        variantId: '454102231',
        sku: 'BCK-BURG-S',
        price: 89.0,
        compareAtPrice: null,
      },
    ]);

    const response = await controller.getPrices();

    expect(response.ok).toBe(false);
    expect(response.available).toBe(false);
    expect(response.reason).toContain('BSALE_READ_FAILED');
    expect(response.sources.bsale).toEqual({
      ok: false,
      available: false,
      reason: 'BSALE_READ_FAILED: GET /variants.json → 503 Service Unavailable',
    });
    expect(response.sources.shopify).toEqual({
      ok: true,
      available: true,
    });

    expect(response.items[0]).toMatchObject({
      sku: 'BCK-BURG-S',
      variantId: '454102231',
      sizeLabel: 'S',
      bsale: {
        price: null,
        netPrice: null,
        ok: false,
        available: false,
        reason: 'BSALE_READ_FAILED: GET /variants.json → 503 Service Unavailable',
      },
      shopify: {
        price: 89.0,
        compareAtPrice: null,
        ok: true,
        available: true,
      },
      parity: null,
    });
  });

  it('cuando Shopify falla responde shopify.ok=false, available=false y parity=null honesto (nunca 0)', async () => {
    mockErpPort.fetchVariantPrices.mockResolvedValueOnce([
      {
        variantId: 146417,
        productId: 200,
        productName: 'Hoodie Blackroot Burgundy',
        sku: 'BCK-BURG-S',
        description: 'S',
        price: 89.0,
        netPrice: 75.423729,
      },
    ]);
    mockShopifyPort.fetchVariantPrices.mockRejectedValueOnce(
      new Error('SHOPIFY_READ_FAILED: HTTP 502 Bad Gateway'),
    );

    const response = await controller.getPrices();

    expect(response.ok).toBe(false);
    expect(response.available).toBe(false);
    expect(response.reason).toContain('SHOPIFY_READ_FAILED');
    expect(response.sources.shopify).toEqual({
      ok: false,
      available: false,
      reason: 'SHOPIFY_READ_FAILED: HTTP 502 Bad Gateway',
    });

    expect(response.items[0]).toMatchObject({
      sku: 'BCK-BURG-S',
      variantId: '454102231',
      sizeLabel: 'S',
      bsale: {
        price: 89.0,
        netPrice: 75.423729,
        ok: true,
        available: true,
      },
      shopify: {
        price: null,
        compareAtPrice: null,
        ok: false,
        available: false,
        reason: 'SHOPIFY_READ_FAILED: HTTP 502 Bad Gateway',
      },
      parity: null,
    });
  });

  describe('GET /api/inventory/history (Kardex / Historial real BSale — Unidad 3a)', () => {
    it('devuelve available:true e items normalizados ordenados desc por fecha con balance:null cuando BSale no lo expone', async () => {
      mockErpPort.fetchStockHistory.mockResolvedValueOnce([
        {
          date: '2026-03-09T00:00:00.000Z',
          type: 'ingreso',
          quantityDelta: 15,
          balance: 15,
          source: 'BSale',
          detail: 'Guía #123 — Recepción taller',
        },
        {
          date: '2026-10-04T00:00:00.000Z',
          type: 'ajuste',
          quantityDelta: -2,
          balance: null,
          source: 'BSale',
          detail: 'Ajuste de Stock: Inventario',
        },
        {
          date: '2026-09-21T00:00:00.000Z',
          type: 'salida',
          quantityDelta: -3,
          balance: 12,
          source: 'BSale',
          detail: 'traslado',
        },
      ]);

      const response = await controller.getHistory('BCK-BURG-S');

      expect(mockErpPort.fetchStockHistory).toHaveBeenCalledWith({
        bsaleVariantId: 146417,
        sku: 'BCK-BURG-S',
      });
      expect(response.available).toBe(true);
      expect(response.items).toEqual([
        {
          date: '2026-10-04T00:00:00.000Z',
          type: 'ajuste',
          quantityDelta: -2,
          balance: null,
          source: 'BSale',
          detail: 'Ajuste de Stock: Inventario',
        },
        {
          date: '2026-09-21T00:00:00.000Z',
          type: 'salida',
          quantityDelta: -3,
          balance: 12,
          source: 'BSale',
          detail: 'traslado',
        },
        {
          date: '2026-03-09T00:00:00.000Z',
          type: 'ingreso',
          quantityDelta: 15,
          balance: 15,
          source: 'BSale',
          detail: 'Guía #123 — Recepción taller',
        },
      ]);
    });

    it('cuando BSale está caído devuelve available:false con reason honesto y cero movimientos', async () => {
      mockErpPort.fetchStockHistory.mockRejectedValueOnce(
        new Error('BSALE_READ_FAILED: GET /stocks/receptions.json → 503 Service Unavailable'),
      );

      const response = await controller.getHistory('BCK-BURG-S');

      expect(response.available).toBe(false);
      expect(response.reason).toContain('BSALE_READ_FAILED');
      expect(response.items).toEqual([]);
    });

    it('test negativo explícito: si BSale no tiene movimientos para el SKU devuelve available:false con reason honesto (jamás lista vacía disfrazada ni eventos fabricados desde snapshot)', async () => {
      mockErpPort.fetchStockHistory.mockResolvedValueOnce([]);

      const response = await controller.getHistory('BCK-BURG-S');

      expect(response.available).toBe(false);
      expect(response.reason).toBeDefined();
      expect(response.items).toEqual([]);
    });
  });

  describe('POST /api/inventory/adjustments & POST /api/inventory/publish (Unidad 3b — Ajustes end-to-end)', () => {
    const originalWritesEnv = process.env.SHOPIFY_INVENTORY_WRITES_ENABLED;
    let mockAuditCreate: jest.Mock;
    let mockExecuteRaw: jest.Mock;
    let mockSnapshotUpsert: jest.Mock;

    const actor = {
      id: '11111111-2222-3333-4444-555555555555',
      email: 'samir@fuseapprl.com',
      fullName: 'Samir (Dirección FUSE)',
      role: 'Ow' as any,
    };

    beforeEach(() => {
      mockAuditCreate = jest.fn().mockResolvedValue({ id: 'audit-1' });
      mockExecuteRaw = jest.fn().mockResolvedValue(1);
      mockSnapshotUpsert = jest.fn().mockResolvedValue({});

      (mockPrisma as any).auditLog = { create: mockAuditCreate };
      (mockPrisma as any).$executeRaw = mockExecuteRaw;
      (mockPrisma as any).$executeRawUnsafe = jest.fn().mockResolvedValue(0);
      (mockPrisma as any).inventorySnapshot = {
        upsert: mockSnapshotUpsert,
      };
      mockPrisma.variantMapping.findMany.mockResolvedValue(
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
    });

    afterEach(() => {
      if (originalWritesEnv === undefined) {
        delete process.env.SHOPIFY_INVENTORY_WRITES_ENABLED;
      } else {
        process.env.SHOPIFY_INVENTORY_WRITES_ENABLED = originalWritesEnv;
      }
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
      expect(mockExecuteRaw).toHaveBeenCalled();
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
});
