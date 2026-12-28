import { MatchStatus } from '@fuse/shared-types';
import { ListMappingsUseCase } from './list-mappings.use-case';
import {
  MappingMetrics,
  VariantMappingRecord,
  VariantMappingRepositoryPort,
} from './ports/variant-mapping.port';

describe('ListMappingsUseCase — listado de homologaciones (GET /catalog-mappings)', () => {
  let repository: jest.Mocked<VariantMappingRepositoryPort>;
  let useCase: ListMappingsUseCase;

  const METRICS: MappingMetrics = {
    total: 214,
    confirmed: 180,
    autoSku: 10,
    reviewReq: 24,
    missingSku: 12,
  };

  const ROW_WITHOUT_WEB_SKU: VariantMappingRecord = {
    id: 'map-missing-1',
    shopifyVariantId: '67917189054564',
    shopifyProductId: '15462824116324',
    shopifyInventoryItemId: '51228954722410',
    shopifySku: null,
    bsaleProductId: 702,
    bsaleVariantId: 1540,
    bsaleSku: '787879154001',
    productName: 'Pant Baggy Ghotwood Ash',
    size: 'M',
    imageUrl: null,
    matchStatus: MatchStatus.REVIEW_REQUIRED,
    verifiedAt: null,
    createdAt: new Date('2026-11-10T10:00:00.000Z'),
    updatedAt: new Date('2026-11-10T11:00:00.000Z'),
    sharedGroup: null,
  };

  const ROW_PACK: VariantMappingRecord = {
    id: 'map-pack-1',
    shopifyVariantId: '49085196468324',
    shopifyProductId: '8552196931684',
    shopifyInventoryItemId: '51228954722404',
    shopifySku: 'PACK-S',
    bsaleProductId: 701,
    bsaleVariantId: 1534,
    bsaleSku: 'PACK-S',
    productName: 'Pack Polos Boxy',
    size: 'S',
    imageUrl: 'https://cdn.shopify.com/pack.jpg',
    matchStatus: MatchStatus.MATCH_CONFIRMADO,
    verifiedAt: new Date('2026-11-10T14:30:00.000Z'),
    sharedGroupId: 'group-1',
    createdAt: new Date('2026-11-10T10:00:00.000Z'),
    updatedAt: new Date('2026-11-10T11:00:00.000Z'),
    sharedGroup: { id: 'group-1', memberCount: 2 },
  };

  beforeEach(() => {
    repository = {
      findManyByFilter: jest.fn().mockResolvedValue([]),
      countMetrics: jest.fn().mockResolvedValue(METRICS),
      findAllOrderedByProductName: jest.fn().mockResolvedValue([]),
      findAll: jest.fn().mockResolvedValue([]),
      upsertByShopifyVariantId: jest.fn().mockResolvedValue(undefined),
    };
    useCase = new ListMappingsUseCase(repository);
  });

  it('status=MISSING_SKU consulta solo filas sin código web y devuelve las métricas globales', async () => {
    repository.findManyByFilter.mockResolvedValue([ROW_WITHOUT_WEB_SKU]);

    const response = await useCase.execute({ status: 'MISSING_SKU', search: '' });

    expect(repository.findManyByFilter).toHaveBeenCalledWith({ missingShopifySku: true });
    expect(Object.keys(response)).toEqual(['metrics', 'items']);
    expect(response.metrics).toEqual(METRICS);
    expect(response.items).toHaveLength(1);
    expect(response.items[0]).toEqual(
      expect.objectContaining({
        id: 'map-missing-1',
        shopifyVariantId: '67917189054564',
        shopifyProductId: '15462824116324',
        shopifySku: null,
        bsaleSku: '787879154001',
        matchStatus: MatchStatus.REVIEW_REQUIRED,
        verifiedAt: null,
        imageUrl: null,
        listingType: 'INDIVIDUAL',
        listingLabel: 'Venta Individual',
      }),
    );
  });

  it('status=ALL o sin status no agrega condición de estado', async () => {
    await useCase.execute({ status: 'ALL', search: undefined });
    await useCase.execute({});

    expect(repository.findManyByFilter).toHaveBeenNthCalledWith(1, {});
    expect(repository.findManyByFilter).toHaveBeenNthCalledWith(2, {});
  });

  it('un status concreto se traduce en filtro de matchStatus y el search se propaga junto a él', async () => {
    await useCase.execute({ status: 'AUTO_SKU', search: 'jacket' });

    expect(repository.findManyByFilter).toHaveBeenCalledWith({
      matchStatus: MatchStatus.AUTO_SKU,
      search: 'jacket',
    });
    expect(repository.countMetrics).toHaveBeenCalledTimes(1);
  });

  it('marca listingType=CREA_TU_PACK y conserva los campos extra de la fila (spread)', async () => {
    repository.findManyByFilter.mockResolvedValue([ROW_PACK]);

    const response = await useCase.execute({ status: 'ALL' });

    expect(response.items[0]).toEqual(
      expect.objectContaining({
        shopifyProductId: '8552196931684',
        bsaleProductId: 701,
        bsaleVariantId: 1534,
        shopifyVariantId: '49085196468324',
        matchStatus: MatchStatus.MATCH_CONFIRMADO,
        listingType: 'CREA_TU_PACK',
        listingLabel: 'Crea Tu Pack',
        sharedGroupId: 'group-1',
        createdAt: new Date('2026-11-10T10:00:00.000Z'),
        sharedGroup: { id: 'group-1', memberCount: 2 },
      }),
    );
  });

  it('propaga el error del repositorio sin ocultarlo', async () => {
    repository.findManyByFilter.mockRejectedValue(new Error('DB_DOWN: variant_mappings'));

    await expect(useCase.execute({ status: 'ALL' })).rejects.toThrow('DB_DOWN: variant_mappings');
  });
});
