import { InventoryController } from './inventory.controller';
import { IErpPort } from '../../../shared/ports/erp.port';
import { IShopifyPort } from '../../../shared/ports/shopify.port';
import {
  createInventoryHarness,
  InventoryHarness,
} from './inventory.controller.harness';

describe('InventoryController — GET /api/inventory/prices (BSale vs Shopify)', () => {
  let controller: InventoryController;
  let mockPrisma: InventoryHarness['mockPrisma'];
  let mockErpPort: jest.Mocked<IErpPort>;
  let mockShopifyPort: jest.Mocked<IShopifyPort>;

  beforeEach(() => {
    ({ controller, mockPrisma, mockErpPort, mockShopifyPort } = createInventoryHarness());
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
});
