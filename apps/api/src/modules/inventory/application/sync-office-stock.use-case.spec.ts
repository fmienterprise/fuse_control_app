import { SyncOfficeStockUseCase, SyncStockRepositories } from './sync-office-stock.use-case';
import { IErpPort } from '../../../shared/ports/erp.port';
import { IStockSyncConfigPort } from '../../../shared/ports/stock-sync-config.port';
import { IShopifyPort } from '../../../shared/ports/shopify.port';
import { EffectiveStockPolicy } from '../domain/effective-stock-policy';
import { DeltaCalculator } from '../domain/delta-calculator';

describe('SyncOfficeStockUseCase (TDD Suite — línea base publicada en Shopify)', () => {
  let useCase: SyncOfficeStockUseCase;
  let mockErpPort: jest.Mocked<IErpPort>;
  let mockShopifyPort: jest.Mocked<IShopifyPort>;
  let mockRepos: jest.Mocked<SyncStockRepositories>;
  let mockConfig: jest.Mocked<IStockSyncConfigPort>;
  let policy: EffectiveStockPolicy;
  let deltaCalc: DeltaCalculator;

  const VARIANT_ID = '49085196468324';
  const INVENTORY_ITEM_ID = '51228954722404';

  beforeEach(() => {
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
    mockRepos = {
      getMappingsWithGroups: jest.fn(),
      getUnfulfilledPaidReservations: jest.fn(),
      saveSnapshots: jest.fn(),
    };
    // Puerto de configuración (G-07): doble de test con el default histórico.
    mockConfig = {
      getOfficeId: jest.fn(() => 1),
    };

    policy = new EffectiveStockPolicy();
    deltaCalc = new DeltaCalculator();

    useCase = new SyncOfficeStockUseCase(
      mockErpPort,
      mockShopifyPort,
      mockRepos,
      policy,
      deltaCalc,
      mockConfig,
    );
  });

  it('usa la oficina que resuelve el puerto de configuración cuando options no trae officeId', async () => {
    mockConfig.getOfficeId.mockReturnValue(3);
    mockErpPort.fetchOfficeStocks.mockResolvedValueOnce([]);
    givenOneMapping();
    mockShopifyPort.fetchInventoryQuantities.mockResolvedValueOnce(
      new Map([[INVENTORY_ITEM_ID, 0]]),
    );

    const result = await useCase.execute({ mode: 'shadow' });

    expect(mockConfig.getOfficeId).toHaveBeenCalledTimes(1);
    expect(mockErpPort.fetchOfficeStocks).toHaveBeenCalledWith(3);
    expect(result.officeId).toBe(3);
  });

  it('options.officeId tiene prioridad sobre el puerto de configuración', async () => {
    mockErpPort.fetchOfficeStocks.mockResolvedValueOnce([]);
    givenOneMapping();
    mockShopifyPort.fetchInventoryQuantities.mockResolvedValueOnce(
      new Map([[INVENTORY_ITEM_ID, 0]]),
    );

    const result = await useCase.execute({ mode: 'shadow', officeId: 7 });

    expect(mockErpPort.fetchOfficeStocks).toHaveBeenCalledWith(7);
    expect(mockConfig.getOfficeId).not.toHaveBeenCalled();
    expect(result.officeId).toBe(7);
  });

  function givenOneMapping(inventoryItemId: string | null = INVENTORY_ITEM_ID): void {
    mockRepos.getMappingsWithGroups.mockResolvedValueOnce([
      {
        shopifyVariantId: VARIANT_ID,
        shopifyInventoryItemId: inventoryItemId,
        bsaleVariantId: 1563,
        sharedGroup: null,
      },
    ]);
    mockRepos.getUnfulfilledPaidReservations.mockResolvedValueOnce(new Map());
  }

  it('en SHADOW calcula el delta contra la cantidad publicada real en Shopify y deja snapshot de auditoría', async () => {
    mockErpPort.fetchOfficeStocks.mockResolvedValueOnce([
      { variantId: 1563, quantity: 14, quantityReserved: 0, quantityAvailable: 14 },
    ]);
    givenOneMapping();
    // Shopify está mostrando 1 unidad: la base del delta NO puede venir de una tabla vacía.
    mockShopifyPort.fetchInventoryQuantities.mockResolvedValueOnce(
      new Map([[INVENTORY_ITEM_ID, 1]]),
    );

    const result = await useCase.execute({ mode: 'shadow' });

    // Se consulta por id de inventario, no por id de variante (son distintos en Shopify).
    expect(mockShopifyPort.fetchInventoryQuantities).toHaveBeenCalledWith([INVENTORY_ITEM_ID]);
    expect(result.mode).toBe('shadow');
    expect(result.deltasCount).toBe(1);
    expect(result.liveWritesExecuted).toBe(0);
    expect(mockShopifyPort.setInventoryQuantities).not.toHaveBeenCalled();
    expect(mockRepos.saveSnapshots).toHaveBeenCalledTimes(1);
    expect(mockRepos.saveSnapshots).toHaveBeenCalledWith([
      {
        shopifyVariantId: VARIANT_ID,
        bsaleAvailable: 14,
        reservedPending: 0,
        effectiveTarget: 3,
        shopifyPublished: 1,
      },
    ]);
  });

  it('en SHADOW deja snapshot incluso cuando no hay delta (objetivo 0 y publicado 0)', async () => {
    mockErpPort.fetchOfficeStocks.mockResolvedValueOnce([
      { variantId: 1563, quantity: 0, quantityReserved: 0, quantityAvailable: 0 },
    ]);
    givenOneMapping();
    mockShopifyPort.fetchInventoryQuantities.mockResolvedValueOnce(
      new Map([[INVENTORY_ITEM_ID, 0]]),
    );

    const result = await useCase.execute({ mode: 'shadow' });

    expect(result.deltasCount).toBe(0);
    expect(result.omittedCount).toBe(1);
    expect(mockRepos.saveSnapshots).toHaveBeenCalledWith([
      {
        shopifyVariantId: VARIANT_ID,
        bsaleAvailable: 0,
        reservedPending: 0,
        effectiveTarget: 0,
        shopifyPublished: 0,
      },
    ]);
  });

  it('en LIVE escribe sobre el inventoryItemId real y persiste lo que Shopify quedó mostrando', async () => {
    mockErpPort.fetchOfficeStocks.mockResolvedValueOnce([
      { variantId: 1563, quantity: 14, quantityReserved: 0, quantityAvailable: 14 },
    ]);
    givenOneMapping();
    mockShopifyPort.fetchInventoryQuantities.mockResolvedValueOnce(
      new Map([[INVENTORY_ITEM_ID, 1]]),
    );
    mockShopifyPort.setInventoryQuantities.mockResolvedValueOnce({
      success: true,
      updatedCount: 1,
      adjustmentGroupId: 'adj-1',
    });

    const result = await useCase.execute({ mode: 'live' });

    expect(result.liveWritesExecuted).toBe(1);
    expect(mockShopifyPort.setInventoryQuantities).toHaveBeenCalledWith([
      { inventoryItemId: INVENTORY_ITEM_ID, quantity: 3 },
    ]);
    expect(mockRepos.saveSnapshots).toHaveBeenCalledWith([
      {
        shopifyVariantId: VARIANT_ID,
        bsaleAvailable: 14,
        reservedPending: 0,
        effectiveTarget: 3,
        shopifyPublished: 3,
      },
    ]);
  });

  it('en LIVE no registra una escritura que Shopify no aplicó', async () => {
    mockErpPort.fetchOfficeStocks.mockResolvedValueOnce([
      { variantId: 1563, quantity: 14, quantityReserved: 0, quantityAvailable: 14 },
    ]);
    givenOneMapping();
    mockShopifyPort.fetchInventoryQuantities.mockResolvedValueOnce(
      new Map([[INVENTORY_ITEM_ID, 1]]),
    );
    // El candado de escrituras puede devolver 0 aunque haya deltas.
    mockShopifyPort.setInventoryQuantities.mockResolvedValueOnce({
      success: true,
      updatedCount: 0,
    });

    const result = await useCase.execute({ mode: 'live' });

    expect(result.liveWritesExecuted).toBe(0);
    expect(mockRepos.saveSnapshots).toHaveBeenCalledWith([
      {
        shopifyVariantId: VARIANT_ID,
        bsaleAvailable: 14,
        reservedPending: 0,
        effectiveTarget: 3,
        shopifyPublished: 1,
      },
    ]);
  });

  it('aborta el ciclo si no puede leer las cantidades publicadas en vez de asumir cero', async () => {
    mockErpPort.fetchOfficeStocks.mockResolvedValueOnce([
      { variantId: 1563, quantity: 14, quantityReserved: 0, quantityAvailable: 14 },
    ]);
    givenOneMapping();
    mockShopifyPort.fetchInventoryQuantities.mockRejectedValueOnce(
      new Error('SHOPIFY_READ_FAILED: throttled'),
    );

    await expect(useCase.execute({ mode: 'shadow' })).rejects.toThrow(/SHOPIFY_READ_FAILED/);
    expect(mockRepos.saveSnapshots).not.toHaveBeenCalled();
    expect(mockShopifyPort.setInventoryQuantities).not.toHaveBeenCalled();
  });

  it('aborta el ciclo si un mapeo no tiene inventoryItemId: no se puede medir ni escribir a ciegas', async () => {
    mockErpPort.fetchOfficeStocks.mockResolvedValueOnce([
      { variantId: 1563, quantity: 14, quantityReserved: 0, quantityAvailable: 14 },
    ]);
    givenOneMapping(null);

    await expect(useCase.execute({ mode: 'shadow' })).rejects.toThrow(
      /MAPPING_WITHOUT_INVENTORY_ITEM_ID/,
    );
    expect(mockShopifyPort.fetchInventoryQuantities).not.toHaveBeenCalled();
    expect(mockShopifyPort.setInventoryQuantities).not.toHaveBeenCalled();
    expect(mockRepos.saveSnapshots).not.toHaveBeenCalled();
  });

  it('en LIVE nunca envía delta a Shopify ni asigna reservas a variantes sin mapear (bsaleVariantId = 0)', async () => {
    mockErpPort.fetchOfficeStocks.mockResolvedValueOnce([]);
    mockRepos.getMappingsWithGroups.mockResolvedValueOnce([
      {
        shopifyVariantId: '67917270876260',
        shopifyInventoryItemId: INVENTORY_ITEM_ID,
        bsaleVariantId: 0,
        sharedGroup: null,
      },
    ]);
    mockRepos.getUnfulfilledPaidReservations.mockResolvedValueOnce(new Map([[0, 27]]));
    mockShopifyPort.fetchInventoryQuantities.mockResolvedValueOnce(
      new Map([[INVENTORY_ITEM_ID, 5]]),
    );

    const summary = await useCase.execute({ mode: 'live' });

    expect(summary.deltasCount).toBe(0);
    expect(summary.liveWritesExecuted).toBe(0);
    expect(mockShopifyPort.setInventoryQuantities).not.toHaveBeenCalled();
    expect(mockRepos.saveSnapshots).toHaveBeenCalledWith([
      {
        shopifyVariantId: '67917270876260',
        bsaleAvailable: 0,
        reservedPending: 0,
        effectiveTarget: 5,
        shopifyPublished: 5,
      },
    ]);
  });

  it('descuenta ventas acumuladas del tope de jeans (Azul #933 y Negro #928) y se detiene en 0 sin volver a recargar', async () => {
    mockErpPort.fetchOfficeStocks.mockResolvedValueOnce([
      { variantId: 1811, quantity: 0, quantityReserved: 0, quantityAvailable: 0 }, // Negro S: tope 19
      { variantId: 1813, quantity: 0, quantityReserved: 0, quantityAvailable: 0 }, // Negro L: tope 14
      { variantId: 1826, quantity: 0, quantityReserved: 0, quantityAvailable: 0 }, // Azul S: tope 21
      { variantId: 1828, quantity: 0, quantityReserved: 0, quantityAvailable: 0 }, // Azul L: tope 14
    ]);
    mockRepos.getMappingsWithGroups.mockResolvedValueOnce([
      {
        shopifyVariantId: 'v-pitch-s',
        shopifyInventoryItemId: 'inv-pitch-s',
        bsaleVariantId: 1811, // cap = 19, sold = 19 -> 0 (never refills)
        sharedGroup: null,
      },
      {
        shopifyVariantId: 'v-pitch-l',
        shopifyInventoryItemId: 'inv-pitch-l',
        bsaleVariantId: 1813, // cap = 14, sold = 13 -> 1
        sharedGroup: null,
      },
      {
        shopifyVariantId: 'v-blue-s',
        shopifyInventoryItemId: 'inv-blue-s',
        bsaleVariantId: 1826, // cap = 21, sold = 5 -> min(16, 3) = 3
        sharedGroup: null,
      },
      {
        shopifyVariantId: 'v-blue-l',
        shopifyInventoryItemId: 'inv-blue-l',
        bsaleVariantId: 1828, // cap = 14, sold = 15 -> 0
        sharedGroup: null,
      },
    ]);
    mockRepos.getUnfulfilledPaidReservations.mockResolvedValueOnce(new Map());
    mockRepos.getLaunchSalesSince = jest.fn().mockResolvedValueOnce(
      new Map([
        [1811, 19],
        [1813, 13],
        [1826, 5],
        [1828, 15],
      ]),
    );
    mockShopifyPort.fetchInventoryQuantities.mockResolvedValueOnce(
      new Map([
        ['inv-pitch-s', 3],
        ['inv-pitch-l', 3],
        ['inv-blue-s', 0],
        ['inv-blue-l', 2],
      ]),
    );
    mockShopifyPort.setInventoryQuantities.mockResolvedValueOnce({
      success: true,
      updatedCount: 4,
    });

    const summary = await useCase.execute({ mode: 'live' });

    expect(summary.liveWritesExecuted).toBe(4);
    expect(mockShopifyPort.setInventoryQuantities).toHaveBeenCalledWith([
      { inventoryItemId: 'inv-pitch-s', quantity: 0 },
      { inventoryItemId: 'inv-pitch-l', quantity: 1 },
      { inventoryItemId: 'inv-blue-s', quantity: 3 },
      { inventoryItemId: 'inv-blue-l', quantity: 0 },
    ]);
  });

  it('sincroniza automáticamente desde BSale Of. 3 los 5 productos Camo y Woodlands (incluyendo Jort Ghost Camo y Pant Rogue Camo)', async () => {
    mockErpPort.fetchOfficeStocks.mockResolvedValueOnce([
      { variantId: 1814, quantity: 13, quantityReserved: 0, quantityAvailable: 13 }, // Deepwood S -> 3
      { variantId: 1817, quantity: 2, quantityReserved: 0, quantityAvailable: 2 },   // Ghost Camo S -> 2
      { variantId: 1820, quantity: 4, quantityReserved: 0, quantityAvailable: 4 },   // Jort Ghost S -> 3
      { variantId: 1823, quantity: 2, quantityReserved: 0, quantityAvailable: 2 },   // Jort Woodlands S -> 2
      { variantId: 1832, quantity: 1, quantityReserved: 0, quantityAvailable: 1 },   // Rogue Camo S -> 1
    ]);
    mockRepos.getMappingsWithGroups.mockResolvedValueOnce([
      { shopifyVariantId: 'v-deepwood-s', shopifyInventoryItemId: 'inv-deepwood-s', bsaleVariantId: 1814, sharedGroup: null },
      { shopifyVariantId: 'v-ghost-s', shopifyInventoryItemId: 'inv-ghost-s', bsaleVariantId: 1817, sharedGroup: null },
      { shopifyVariantId: 'v-jort-ghost-s', shopifyInventoryItemId: 'inv-jort-ghost-s', bsaleVariantId: 1820, sharedGroup: null },
      { shopifyVariantId: 'v-woodlands-s', shopifyInventoryItemId: 'inv-woodlands-s', bsaleVariantId: 1823, sharedGroup: null },
      { shopifyVariantId: 'v-rogue-s', shopifyInventoryItemId: 'inv-rogue-s', bsaleVariantId: 1832, sharedGroup: null },
    ]);
    mockRepos.getUnfulfilledPaidReservations.mockResolvedValueOnce(new Map());
    mockRepos.getLaunchSalesSince = jest.fn().mockResolvedValueOnce(new Map());
    mockShopifyPort.fetchInventoryQuantities.mockResolvedValueOnce(
      new Map([
        ['inv-deepwood-s', 0],
        ['inv-ghost-s', 0],
        ['inv-jort-ghost-s', 0],
        ['inv-woodlands-s', 0],
        ['inv-rogue-s', 0],
      ]),
    );
    mockShopifyPort.setInventoryQuantities.mockResolvedValueOnce({
      success: true,
      updatedCount: 5,
    });

    const summary = await useCase.execute({ mode: 'live' });

    expect(summary.liveWritesExecuted).toBe(5);
    expect(mockShopifyPort.setInventoryQuantities).toHaveBeenCalledWith([
      { inventoryItemId: 'inv-deepwood-s', quantity: 3 },
      { inventoryItemId: 'inv-ghost-s', quantity: 2 },
      { inventoryItemId: 'inv-jort-ghost-s', quantity: 3 },
      { inventoryItemId: 'inv-woodlands-s', quantity: 2 },
      { inventoryItemId: 'inv-rogue-s', quantity: 1 },
    ]);
  });
});
