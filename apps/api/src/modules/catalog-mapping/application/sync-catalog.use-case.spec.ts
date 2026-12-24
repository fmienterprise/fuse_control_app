import { MatchStatus } from '@fuse/shared-types';
import { SyncCatalogUseCase } from './sync-catalog.use-case';
import {
  VariantMappingRecord,
  VariantMappingRepositoryPort,
} from './ports/variant-mapping.port';
import {
  BsaleCatalogDiscoveryPort,
  ShopifyCatalogDiscoveryPort,
} from './ports/catalog-discovery.port';

describe('SyncCatalogUseCase — sincronización con catálogo real (POST /catalog-mappings/sync-catalog)', () => {
  let repository: jest.Mocked<VariantMappingRepositoryPort>;
  let shopifyDiscovery: jest.Mocked<ShopifyCatalogDiscoveryPort>;
  let bsaleDiscovery: jest.Mocked<BsaleCatalogDiscoveryPort>;
  let useCase: SyncCatalogUseCase;

  const verifiedAtFixed = new Date('2026-11-10T14:30:00.000Z');

  beforeEach(() => {
    repository = {
      findManyByFilter: jest.fn().mockResolvedValue([]),
      countMetrics: jest.fn().mockResolvedValue({
        total: 0,
        confirmed: 0,
        autoSku: 0,
        reviewReq: 0,
        missingSku: 0,
      }),
      findAllOrderedByProductName: jest.fn().mockResolvedValue([]),
      findAll: jest.fn().mockResolvedValue([]),
      upsertByShopifyVariantId: jest.fn().mockResolvedValue(undefined),
    };
    shopifyDiscovery = {
      fetchCatalogVariants: jest.fn().mockResolvedValue([]),
    };
    bsaleDiscovery = {
      fetchActiveVariants: jest.fn().mockResolvedValue([]),
    };
    useCase = new SyncCatalogUseCase(repository, shopifyDiscovery, bsaleDiscovery);
  });

  it('produce AUTO_SKU, MATCH_CONFIRMADO (conservando verifiedAt) y REVIEW_REQUIRED según las reglas', async () => {
    // Filas existentes en DB: una ya verificada (MATCH_CONFIRMADO) y una con SKU desactualizado
    repository.findAll.mockResolvedValue([
      {
        id: 'row-verified-1',
        shopifyVariantId: '49085196468324',
        shopifyProductId: '8552196931684',
        shopifySku: '78787913533550',
        bsaleProductId: 701,
        bsaleVariantId: 1534,
        bsaleSku: '78787913533550',
        productName: 'REVERSIBLE JACKET TWOFACE BROWN HOUNDSTOOTH',
        size: 'S',
        imageUrl: 'https://cdn.shopify.com/jacket.jpg',
        matchStatus: MatchStatus.MATCH_CONFIRMADO,
        verifiedAt: verifiedAtFixed,
      },
      {
        id: 'row-missing-sku',
        shopifyVariantId: '67917189054564',
        shopifyProductId: '15462824116324',
        shopifySku: null,
        bsaleProductId: 702,
        bsaleVariantId: 1540,
        bsaleSku: '787879154001',
        productName: 'Pant Baggy Ghotwood Ash',
        size: 'M',
        imageUrl: null,
        matchStatus: MatchStatus.MATCH_CONFIRMADO,
        verifiedAt: verifiedAtFixed,
      },
    ]);

    // Catálogo real de Shopify: 1 verificada, 1 nueva (AUTO_SKU), 2 para revisar
    shopifyDiscovery.fetchCatalogVariants.mockResolvedValue([
      {
        shopifyVariantId: '49085196468324',
        shopifyProductId: '8552196931684',
        shopifyInventoryItemId: '51228954722404',
        productTitle: 'REVERSIBLE JACKET TWOFACE BROWN HOUNDSTOOTH',
        title: 'S',
        sku: ' 7878-7913 533550 ',
        imageUrl: 'https://cdn.shopify.com/jacket.jpg',
      },
      {
        shopifyVariantId: '49085999111222',
        shopifyProductId: '8552199999999',
        productTitle: 'HOODIE BLACKROOT BURGUNDY',
        title: 'L',
        sku: '7873-5301722510',
        imageUrl: 'https://cdn.shopify.com/hoodie.jpg',
      },
      {
        shopifyVariantId: '67917189054564',
        shopifyProductId: '15462824116324',
        productTitle: 'Pant Baggy Ghotwood Ash',
        title: 'M',
        sku: null,
        imageUrl: null,
      },
      {
        shopifyVariantId: '67917189099999',
        shopifyProductId: '15462824116324',
        productTitle: 'Pant Baggy Ghotwood Ash',
        title: 'L',
        sku: 'SKU-SOLO-EN-WEB',
        imageUrl: null,
      },
    ]);

    // Catálogo real de BSale (se lee con force para saltarse el TTL)
    bsaleDiscovery.fetchActiveVariants.mockResolvedValue([
      {
        bsaleVariantId: 1534,
        bsaleProductId: 701,
        productName: 'REVERSIBLE JACKET TWOFACE BROWN HOUNDSTOOTH',
        code: '78787913533550',
        description: 'S',
      },
      {
        bsaleVariantId: 146419,
        bsaleProductId: 200,
        productName: 'HOODIE BLACKROOT BURGUNDY',
        code: '78735301722510',
        description: 'L',
      },
      {
        bsaleVariantId: 1540,
        bsaleProductId: 702,
        productName: 'Pant Baggy Ghotwood Ash',
        code: '787879154001',
        description: 'M',
      },
    ]);

    const response = await useCase.execute();

    expect(bsaleDiscovery.fetchActiveVariants).toHaveBeenCalledWith(true);
    expect(shopifyDiscovery.fetchCatalogVariants).toHaveBeenCalledTimes(1);

    expect(Object.keys(response)).toEqual([
      'syncedCount',
      'confirmedCount',
      'autoSkuCount',
      'matchedCount',
      'autoMatchedCount',
      'reviewRequiredCount',
      'needsReviewCount',
      'orphans',
      'message',
    ]);
    expect(response.syncedCount).toBe(4);
    expect(response.confirmedCount).toBe(1);
    expect(response.autoSkuCount).toBe(1);
    expect(response.matchedCount).toBe(2);
    expect(response.autoMatchedCount).toBe(1);
    expect(response.reviewRequiredCount).toBe(2);
    expect(response.needsReviewCount).toBe(2);
    expect(response.orphans).toEqual([]);
    expect(response.message).toBe(
      'Sincronización con catálogo real completada: 1 homologadas, 1 emparejadas por SKU y 2 por confirmar.',
    );
    expect(repository.upsertByShopifyVariantId).toHaveBeenCalledTimes(4);

    // 1) MATCH_CONFIRMADO conserva verifiedAt original
    expect(repository.upsertByShopifyVariantId).toHaveBeenCalledWith(
      expect.objectContaining({
        shopifyVariantId: '49085196468324',
        update: expect.objectContaining({
          matchStatus: MatchStatus.MATCH_CONFIRMADO,
          verifiedAt: verifiedAtFixed,
          bsaleVariantId: 1534,
          shopifyInventoryItemId: '51228954722404',
        }),
      }),
    );

    // 2) AUTO_SKU para variante nunca verificada con códigos iguales
    expect(repository.upsertByShopifyVariantId).toHaveBeenCalledWith(
      expect.objectContaining({
        shopifyVariantId: '49085999111222',
        create: expect.objectContaining({
          matchStatus: MatchStatus.AUTO_SKU,
          verifiedAt: null,
          bsaleVariantId: 146419,
          bsaleSku: '78735301722510',
        }),
      }),
    );

    // 3) REVIEW_REQUIRED para variante con SKU ausente en Shopify
    expect(repository.upsertByShopifyVariantId).toHaveBeenCalledWith(
      expect.objectContaining({
        shopifyVariantId: '67917189054564',
        update: expect.objectContaining({
          matchStatus: MatchStatus.REVIEW_REQUIRED,
          shopifySku: null,
          bsaleVariantId: 1540,
        }),
      }),
    );

    // 4) REVIEW_REQUIRED para variante con códigos distintos
    expect(repository.upsertByShopifyVariantId).toHaveBeenCalledWith(
      expect.objectContaining({
        shopifyVariantId: '67917189099999',
        update: expect.objectContaining({
          matchStatus: MatchStatus.REVIEW_REQUIRED,
          shopifySku: 'SKU-SOLO-EN-WEB',
        }),
      }),
    );
  });

  it('NO crea filas para variantes inexistentes en las fuentes reales y reporta orphans sin borrar datos', async () => {
    repository.findAll.mockResolvedValue([
      {
        id: 'real-row-1',
        shopifyVariantId: '49085196468324',
        shopifyProductId: '8552196931684',
        shopifySku: '78787913533550',
        bsaleProductId: 701,
        bsaleVariantId: 1534,
        bsaleSku: '78787913533550',
        productName: 'REVERSIBLE JACKET TWOFACE BROWN HOUNDSTOOTH',
        size: 'S',
        matchStatus: MatchStatus.MATCH_CONFIRMADO,
        verifiedAt: verifiedAtFixed,
      },
      {
        id: 'fake-drop-1',
        shopifyVariantId: 'sh-drop-1556',
        shopifyProductId: '15462847152228',
        shopifySku: '787879155601',
        bsaleProductId: 709,
        bsaleVariantId: 1556,
        bsaleSku: '787879155601',
        productName: 'Long Sleeve Angelus',
        size: 'S',
        matchStatus: MatchStatus.AUTO_SKU,
        verifiedAt: verifiedAtFixed,
      },
      {
        id: 'fake-drop-2',
        shopifyVariantId: 'sh-drop-1553',
        shopifyProductId: '15462843940964',
        shopifySku: '787879155301',
        bsaleProductId: 708,
        bsaleVariantId: 1553,
        bsaleSku: '787879155301',
        productName: 'Long Sleeve Raglan Triple Skull',
        size: 'S',
        matchStatus: MatchStatus.AUTO_SKU,
        verifiedAt: verifiedAtFixed,
      },
    ]);

    shopifyDiscovery.fetchCatalogVariants.mockResolvedValue([
      {
        shopifyVariantId: '49085196468324',
        shopifyProductId: '8552196931684',
        productTitle: 'REVERSIBLE JACKET TWOFACE BROWN HOUNDSTOOTH',
        title: 'S',
        sku: '78787913533550',
        imageUrl: null,
      },
    ]);

    bsaleDiscovery.fetchActiveVariants.mockResolvedValue([
      {
        bsaleVariantId: 1534,
        bsaleProductId: 701,
        productName: 'REVERSIBLE JACKET TWOFACE BROWN HOUNDSTOOTH',
        code: '78787913533550',
        description: 'S',
      },
      {
        bsaleVariantId: 9999,
        bsaleProductId: 888,
        productName: 'Producto Solo ERP',
        code: 'ERP-ONLY-9999',
        description: 'M',
      },
    ]);

    const response = await useCase.execute();

    // Solo se escribe la única variante presente en Shopify real
    expect(repository.upsertByShopifyVariantId).toHaveBeenCalledTimes(1);
    expect(repository.upsertByShopifyVariantId).toHaveBeenCalledWith(
      expect.objectContaining({ shopifyVariantId: '49085196468324' }),
    );

    // Las filas ficticias/huérfanas se reportan en orphans con sus ids y producto
    expect(response.orphans).toHaveLength(2);
    expect(response.orphans).toEqual([
      {
        id: 'fake-drop-1',
        shopifyVariantId: 'sh-drop-1556',
        shopifyProductId: '15462847152228',
        bsaleProductId: 709,
        bsaleVariantId: 1556,
        bsaleSku: '787879155601',
        shopifySku: '787879155601',
        productName: 'Long Sleeve Angelus',
        size: 'S',
        matchStatus: MatchStatus.AUTO_SKU,
      },
      {
        id: 'fake-drop-2',
        shopifyVariantId: 'sh-drop-1553',
        shopifyProductId: '15462843940964',
        bsaleProductId: 708,
        bsaleVariantId: 1553,
        bsaleSku: '787879155301',
        shopifySku: '787879155301',
        productName: 'Long Sleeve Raglan Triple Skull',
        size: 'S',
        matchStatus: MatchStatus.AUTO_SKU,
      },
    ]);
  });

  it('con catálogo real vacío no escribe nada y devuelve conteos en cero', async () => {
    const response = await useCase.execute();

    expect(repository.upsertByShopifyVariantId).not.toHaveBeenCalled();
    expect(response).toEqual({
      syncedCount: 0,
      confirmedCount: 0,
      autoSkuCount: 0,
      matchedCount: 0,
      autoMatchedCount: 0,
      reviewRequiredCount: 0,
      needsReviewCount: 0,
      orphans: [],
      message:
        'Sincronización con catálogo real completada: 0 homologadas, 0 emparejadas por SKU y 0 por confirmar.',
    });
  });

  it('propaga el error del repositorio sin ocultarlo', async () => {
    repository.findAll.mockRejectedValue(new Error('DB_DOWN: sync'));

    await expect(useCase.execute()).rejects.toThrow('DB_DOWN: sync');
  });
});
