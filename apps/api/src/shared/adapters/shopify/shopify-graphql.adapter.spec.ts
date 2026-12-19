import {
  ShopifyGraphqlAdapter,
  ShopifyGraphqlClient,
} from './shopify-graphql.adapter';
import { InventoryQuantityDelta } from '../../ports/shopify.port';

describe('ShopifyGraphqlAdapter (TDD Suite — Mutación Batch inventorySetQuantities / Location 86252781668)', () => {
  let adapter: ShopifyGraphqlAdapter;
  let mockClient: jest.Mocked<ShopifyGraphqlClient>;

  const FUSE_LOCATION_ID = 'gid://shopify/Location/86252781668';

  beforeEach(() => {
    mockClient = {
      graphql: jest.fn(),
    };
    adapter = new ShopifyGraphqlAdapter(mockClient, FUSE_LOCATION_ID);
  });

  it('debe ejecutar la mutación inventorySetQuantities correctamente para un lote de variantes', async () => {
    const deltas: InventoryQuantityDelta[] = [
      {
        inventoryItemId: 'gid://shopify/InventoryItem/49085196468324',
        quantity: 3,
      },
      {
        inventoryItemId: 'gid://shopify/InventoryItem/49085207412836',
        quantity: 2,
      },
      {
        inventoryItemId: 'gid://shopify/InventoryItem/47890498420836',
        quantity: 0,
      },
    ];

    mockClient.graphql.mockResolvedValueOnce({
      data: {
        inventorySetQuantities: {
          userErrors: [],
          inventoryAdjustmentGroup: {
            id: 'gid://shopify/InventoryAdjustmentGroup/12345',
            reason: 'cycle_count_available',
          },
        },
      },
    });

    const result = await adapter.setInventoryQuantities(deltas);

    expect(result.success).toBe(true);
    expect(result.updatedCount).toBe(3);
    expect(mockClient.graphql).toHaveBeenCalledTimes(1);

    const callArgs = mockClient.graphql.mock.calls[0];
    const query = callArgs[0];
    const variables = callArgs[1];

    expect(query).toContain(
      'mutation SetInventoryQuantities($input: InventorySetQuantitiesInput!, $idempotencyKey: String!)',
    );
    expect(query).toContain('inventorySetQuantities(input: $input) @idempotent(key: $idempotencyKey)');
    expect(variables.idempotencyKey).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(variables.input.name).toBe('available');
    expect(variables.input.reason).toBe('cycle_count_available');
    expect(variables.input.quantities).toHaveLength(3);
    expect(variables.input.quantities[0]).toEqual({
      inventoryItemId: 'gid://shopify/InventoryItem/49085196468324',
      locationId: FUSE_LOCATION_ID,
      quantity: 3,
      // API 2026-04+: compareQuantity/ignoreCompareQuantity eliminados;
      // changeFromQuantity es obligatorio (null = sin chequeo de origen).
      changeFromQuantity: null,
    });
    // El campo obsoleto jamás debe volver al payload (deadline Shopify 1 ene).
    expect(JSON.stringify(variables)).not.toContain('ignoreCompareQuantity');
    expect(JSON.stringify(variables)).not.toContain('compareQuantity');
  });

  it('debe lanzar error detallado si Shopify retorna userErrors en la mutación', async () => {
    const deltas: InventoryQuantityDelta[] = [
      {
        inventoryItemId: 'gid://shopify/InventoryItem/invalid',
        quantity: 3,
      },
    ];

    mockClient.graphql.mockResolvedValueOnce({
      data: {
        inventorySetQuantities: {
          userErrors: [
            {
              field: ['input', 'quantities', '0', 'inventoryItemId'],
              message: 'Inventory item does not exist',
            },
          ],
          inventoryAdjustmentGroup: null,
        },
      },
    });

    await expect(adapter.setInventoryQuantities(deltas)).rejects.toThrow(
      'SHOPIFY_USER_ERROR: Inventory item does not exist',
    );
  });

  it('debe lanzar SHOPIFY_GRAPHQL_ERROR si Shopify devuelve errors de nivel superior (nunca éxito falso)', async () => {
    mockClient.graphql.mockResolvedValueOnce({
      errors: [{ message: "'@idempotent' can't be applied to mutations" }],
    });

    await expect(
      adapter.setInventoryQuantities([
        { inventoryItemId: 'gid://shopify/InventoryItem/69903738404964', quantity: 3 },
      ]),
    ).rejects.toThrow('SHOPIFY_GRAPHQL_ERROR');
  });

  it('no debe emitir llamadas a Shopify si el lote de deltas está vacío', async () => {
    const result = await adapter.setInventoryQuantities([]);

    expect(result.success).toBe(true);
    expect(result.updatedCount).toBe(0);
    expect(mockClient.graphql).not.toHaveBeenCalled();
  });

  describe('Lectura de precios de variantes (fetchVariantPrices — solo lectura)', () => {
    it('consulta price y compareAtPrice por IDs de variante normalizando GIDs', async () => {
      mockClient.graphql.mockResolvedValueOnce({
        data: {
          nodes: [
            {
              id: 'gid://shopify/ProductVariant/454102231',
              sku: 'BCK-BURG-S',
              price: '89.00',
              compareAtPrice: null,
            },
            {
              id: 'gid://shopify/ProductVariant/454102232',
              sku: 'BCK-BURG-M',
              price: '89.00',
              compareAtPrice: '109.00',
            },
          ],
        },
      });

      const result = await adapter.fetchVariantPrices([
        '454102231',
        'gid://shopify/ProductVariant/454102232',
      ]);

      expect(mockClient.graphql).toHaveBeenCalledTimes(1);
      const [query, variables] = mockClient.graphql.mock.calls[0];
      expect(query).toContain('ProductVariant');
      expect(query).toContain('price');
      expect(query).toContain('compareAtPrice');
      expect(variables).toEqual({
        ids: [
          'gid://shopify/ProductVariant/454102231',
          'gid://shopify/ProductVariant/454102232',
        ],
      });
      expect(result).toEqual([
        {
          variantId: '454102231',
          sku: 'BCK-BURG-S',
          price: 89,
          compareAtPrice: null,
        },
        {
          variantId: '454102232',
          sku: 'BCK-BURG-M',
          price: 89,
          compareAtPrice: 109,
        },
      ]);
    });

    it('no llama a GraphQL cuando la lista de IDs está vacía', async () => {
      const result = await adapter.fetchVariantPrices([]);
      expect(result).toEqual([]);
      expect(mockClient.graphql).not.toHaveBeenCalled();
    });

    it('lanza SHOPIFY_READ_FAILED cuando GraphQL devuelve errores o falla la red', async () => {
      mockClient.graphql.mockResolvedValueOnce({
        errors: [{ message: 'Throttled' }],
      });
      mockClient.graphql.mockResolvedValueOnce({
        errors: [{ message: 'Throttled' }],
      });

      await expect(adapter.fetchVariantPrices(['454102231'])).rejects.toThrow(
        'SHOPIFY_READ_FAILED',
      );
    });
  });

  describe('fetchInventoryQuantities (línea base de stock publicada)', () => {
    it('lee las cantidades publicadas de cada artículo de inventario en la ubicación de FUSE', async () => {
      mockClient.graphql.mockResolvedValueOnce({
        data: {
          nodes: [
            {
              id: 'gid://shopify/InventoryItem/49085196468324',
              inventoryLevel: { quantities: [{ name: 'available', quantity: 2 }] },
            },
            {
              id: 'gid://shopify/InventoryItem/49085207412836',
              inventoryLevel: { quantities: [{ name: 'available', quantity: 0 }] },
            },
            {
              id: 'gid://shopify/InventoryItem/49085000000000',
              inventoryLevel: null,
            },
          ],
        },
      });

      const published = await adapter.fetchInventoryQuantities([
        '49085196468324',
        'gid://shopify/InventoryItem/49085207412836',
        '49085000000000',
      ]);

      expect(published.get('49085196468324')).toBe(2);
      // La clave conserva la forma en que se pidió el id.
      expect(published.get('gid://shopify/InventoryItem/49085207412836')).toBe(0);
      // Sin nivel de inventario en la ubicación, la cantidad real es cero.
      expect(published.get('49085000000000')).toBe(0);

      const [query, variables] = mockClient.graphql.mock.calls[0];
      expect(query).toContain('inventoryLevel');
      expect(variables.locationId).toBe(FUSE_LOCATION_ID);
      expect(variables.ids).toEqual([
        'gid://shopify/InventoryItem/49085196468324',
        'gid://shopify/InventoryItem/49085207412836',
        'gid://shopify/InventoryItem/49085000000000',
      ]);
    });

    it('lanza SHOPIFY_READ_FAILED si Shopify responde con errores GraphQL', async () => {
      mockClient.graphql.mockResolvedValueOnce({ errors: [{ message: 'ACCESS_DENIED' }] });
      mockClient.graphql.mockResolvedValueOnce({ errors: [{ message: 'ACCESS_DENIED' }] });

      await expect(adapter.fetchInventoryQuantities(['49085196468324'])).rejects.toThrow(
        'SHOPIFY_READ_FAILED',
      );
    });

    it('lanza SHOPIFY_READ_FAILED si ningún id se resuelve como InventoryItem (id de variante enviado por error)', async () => {
      // Shopify responde 200 con nodos nulos: el id existe como ProductVariant,
      // no como InventoryItem. Interpretarlo como 0 sería medir contra cero otra vez.
      mockClient.graphql.mockResolvedValueOnce({
        data: { nodes: [null, null, null] },
      });

      await expect(
        adapter.fetchInventoryQuantities([
          '49085196468324',
          '49085207412836',
          '47890498420836',
        ]),
      ).rejects.toThrow('SHOPIFY_READ_FAILED');
    });
  });
});
