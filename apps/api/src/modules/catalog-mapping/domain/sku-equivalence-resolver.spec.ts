import {
  SkuEquivalenceResolver,
  ShopifyVariantInput,
  BsaleVariantInput,
  ExistingMappingInput,
  normalizeSku,
} from './sku-equivalence-resolver';
import { MatchStatus } from '@fuse/shared-types';

describe('SkuEquivalenceResolver (TDD Suite — Homologación por SKU normalizado)', () => {
  let resolver: SkuEquivalenceResolver;

  beforeEach(() => {
    resolver = new SkuEquivalenceResolver();
  });

  const verifiedDate = new Date('2026-11-09T10:00:00.000Z');

  const base214Mappings: ExistingMappingInput[] = [
    {
      shopifyVariantId: '49085196468324',
      bsaleVariantId: 1534,
      bsaleProductId: 701,
      bsaleSku: '78787913533550',
      productName: 'REVERSIBLE JACKET TWOFACE BROWN HOUNDSTOOTH',
      size: 'S',
      matchStatus: MatchStatus.MATCH_CONFIRMADO,
      verifiedAt: verifiedDate,
    },
    {
      shopifyVariantId: '49085207412836',
      bsaleVariantId: 1519,
      bsaleProductId: 696,
      bsaleSku: '78735298820682',
      productName: 'HOODIE BLACKROOT BURGUNDY',
      size: 'S',
      matchStatus: MatchStatus.MATCH_CONFIRMADO,
      verifiedAt: verifiedDate,
    },
  ];

  it('normaliza SKUs ignorando mayúsculas/minúsculas, espacios y guiones', () => {
    expect(normalizeSku('  7878-7913 5335-50 ')).toBe('78787913533550');
    expect(normalizeSku('sku-abc 123')).toBe('SKUABC123');
    expect(normalizeSku(null)).toBe('');
  });

  it('debe preservar MATCH_CONFIRMADO y verifiedAt cuando los códigos normalizados son iguales y la fila ya estaba verificada', () => {
    const shopifyVariants: ShopifyVariantInput[] = [
      {
        shopifyVariantId: '49085196468324',
        shopifyProductId: 'prod-sh-1',
        title: 'S',
        sku: ' 7878-7913533550 ',
      },
    ];

    const bsaleVariants: BsaleVariantInput[] = [
      {
        bsaleVariantId: 1534,
        bsaleProductId: 701,
        productName: 'REVERSIBLE JACKET TWOFACE BROWN HOUNDSTOOTH',
        code: '78787913533550',
        description: 'S',
      },
    ];

    const result = resolver.resolve({
      existingMappings: base214Mappings,
      shopifyVariants,
      bsaleVariants,
    });

    expect(result.resolved).toHaveLength(1);
    expect(result.resolved[0].matchStatus).toBe(MatchStatus.MATCH_CONFIRMADO);
    expect(result.resolved[0].verifiedAt).toEqual(verifiedDate);
    expect(result.resolved[0].bsaleVariantId).toBe(1534);
  });

  it('debe conservar MATCH_CONFIRMADO aunque la fila verificada venga sin verifiedAt', () => {
    const resolver = new SkuEquivalenceResolver();
    const result = resolver.resolve({
      existingMappings: [
        {
          shopifyVariantId: 'var-confirmada',
          shopifyProductId: 'prod-1',
          shopifySku: '78735298820682',
          bsaleProductId: 701,
          bsaleVariantId: 146417,
          bsaleSku: '78735298820682',
          productName: 'Hoodie Boxy Angelus',
          size: 'S',
          matchStatus: MatchStatus.MATCH_CONFIRMADO,
          verifiedAt: null,
        },
      ],
      shopifyVariants: [
        {
          shopifyVariantId: 'var-confirmada',
          shopifyProductId: 'prod-1',
          productTitle: 'Hoodie Boxy Angelus',
          title: 'S',
          sku: '78735298820682',
        },
      ],
      bsaleVariants: [
        {
          bsaleVariantId: 146417,
          bsaleProductId: 701,
          productName: 'Hoodie Boxy Angelus',
          code: '78735298820682',
          description: 'S',
        },
      ],
    });

    expect(result.resolved).toHaveLength(1);
    expect(result.resolved[0].matchStatus).toBe(MatchStatus.MATCH_CONFIRMADO);
    expect(result.resolved[0].verifiedAt).toBeNull();
  });

  it('debe auto-vincular como AUTO_SKU una prenda no verificada cuando el SKU normalizado coincide 1-a-1 y la talla concuerda', () => {
    const newShopifyVariants: ShopifyVariantInput[] = [
      {
        shopifyVariantId: '49085999000111',
        shopifyProductId: '15462847152228',
        title: 'S',
        sku: '7878-79155601',
      },
    ];

    const bsaleVariants: BsaleVariantInput[] = [
      {
        bsaleVariantId: 1556,
        bsaleProductId: 709,
        productName: 'Long Sleeve Angelus',
        code: '787879155601',
        description: 'S',
      },
      {
        bsaleVariantId: 1557,
        bsaleProductId: 709,
        productName: 'Long Sleeve Angelus',
        code: '787879155701',
        description: 'M',
      },
    ];

    const result = resolver.resolve({
      existingMappings: base214Mappings,
      shopifyVariants: newShopifyVariants,
      bsaleVariants,
    });

    expect(result.resolved).toHaveLength(1);
    const resolvedItem = result.resolved[0];
    expect(resolvedItem.matchStatus).toBe(MatchStatus.AUTO_SKU);
    expect(resolvedItem.verifiedAt).toBeNull();
    expect(resolvedItem.bsaleVariantId).toBe(1556);
    expect(resolvedItem.bsaleSku).toBe('787879155601');
    expect(resolvedItem.size).toBe('S');
  });

  it('debe marcar REVIEW_REQUIRED cuando una variante en Shopify tiene sku: null (incluso si existía antes)', () => {
    const unmappedVariant: ShopifyVariantInput[] = [
      {
        shopifyVariantId: '49085196468324',
        shopifyProductId: '15462824116324',
        title: 'S',
        sku: null,
      },
    ];

    const result = resolver.resolve({
      existingMappings: base214Mappings,
      shopifyVariants: unmappedVariant,
      bsaleVariants: [],
    });

    expect(result.needsReview).toHaveLength(1);
    expect(result.needsReview[0].reviewReason).toBe('SKU_NULL_IN_SHOPIFY');
    expect(result.needsReview[0].matchStatus).toBe(MatchStatus.REVIEW_REQUIRED);
  });

  it('debe marcar REVIEW_REQUIRED si el SKU coincide pero la talla discrepa (ej: S en web vs M en BSale)', () => {
    const mismatchedSize: ShopifyVariantInput[] = [
      {
        shopifyVariantId: 'sh-size-mismatch',
        shopifyProductId: 'prod-99',
        title: 'S',
        sku: 'SKU-COMPARTIDO-123',
      },
    ];

    const bsaleVariants: BsaleVariantInput[] = [
      {
        bsaleVariantId: 8888,
        bsaleProductId: 555,
        productName: 'Polo Oversize',
        code: 'SKU-COMPARTIDO-123',
        description: 'M',
      },
    ];

    const result = resolver.resolve({
      existingMappings: base214Mappings,
      shopifyVariants: mismatchedSize,
      bsaleVariants,
    });

    expect(result.needsReview).toHaveLength(1);
    expect(result.needsReview[0].reviewReason).toBe('SIZE_MISMATCH');
  });

  it('debe detectar colisión y marcar REVIEW_REQUIRED si existen múltiples variantes en BSale con el mismo SKU', () => {
    const shopifyVariant: ShopifyVariantInput[] = [
      {
        shopifyVariantId: 'sh-colision',
        shopifyProductId: 'prod-col',
        title: 'L',
        sku: 'SKU-DUPLICADO-ERROR',
      },
    ];

    const bsaleVariants: BsaleVariantInput[] = [
      {
        bsaleVariantId: 2001,
        bsaleProductId: 601,
        productName: 'Modelo A',
        code: 'SKU-DUPLICADO-ERROR',
        description: 'L',
      },
      {
        bsaleVariantId: 2002,
        bsaleProductId: 602,
        productName: 'Modelo B',
        code: 'SKU-DUPLICADO-ERROR',
        description: 'L',
      },
    ];

    const result = resolver.resolve({
      existingMappings: base214Mappings,
      shopifyVariants: shopifyVariant,
      bsaleVariants,
    });

    expect(result.needsReview).toHaveLength(1);
    expect(result.needsReview[0].reviewReason).toBe('SKU_COLLISION');
  });

  it('conserva el inventoryItemId de Shopify en el mapeo resuelto (objetivo real de stock)', () => {
    const result = resolver.resolve({
      existingMappings: base214Mappings,
      shopifyVariants: [
        {
          shopifyVariantId: '49085196468324',
          shopifyProductId: 'prod-sh-1',
          shopifyInventoryItemId: '51228954722404',
          title: 'S',
          sku: '78787913533550',
        },
      ],
      bsaleVariants: [
        {
          bsaleVariantId: 1534,
          bsaleProductId: 701,
          productName: 'REVERSIBLE JACKET TWOFACE BROWN HOUNDSTOOTH',
          code: '78787913533550',
          description: 'S',
        },
      ],
    });

    expect(result.resolved).toHaveLength(1);
    expect(result.resolved[0].shopifyInventoryItemId).toBe('51228954722404');
  });
});
