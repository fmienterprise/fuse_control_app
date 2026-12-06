import {
  ShopifyCatalogExtractor,
  ShopifyOrdersExtractor,
} from './shopify-extractors';

describe('ShopifyExtractors (TDD Suite — Extracción en Vivo desde nwfbnx-x4.myshopify.com)', () => {
  let catalogExtractor: ShopifyCatalogExtractor;
  let ordersExtractor: ShopifyOrdersExtractor;

  beforeEach(() => {
    catalogExtractor = new ShopifyCatalogExtractor();
    ordersExtractor = new ShopifyOrdersExtractor();
  });

  describe('1. Extracción y Normalización de Catálogo GraphQL', () => {
    it('debe extraer variantes con ID numérico limpio, producto y talla desde el payload GraphQL', () => {
      const mockGqlResponse = {
        products: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            {
              id: 'gid://shopify/Product/15462824116324',
              title: 'Pant Baggy Ghotwood Ash',
              variants: {
                nodes: [
                  {
                    id: 'gid://shopify/ProductVariant/67917189054564',
                    title: 'S',
                    sku: null,
                    inventoryItem: {
                      id: 'gid://shopify/InventoryItem/50020134158436',
                    },
                  },
                  {
                    id: 'gid://shopify/ProductVariant/67917189087332',
                    title: 'M',
                    sku: '787879156301',
                    inventoryItem: {
                      id: 'gid://shopify/InventoryItem/50020134191204',
                    },
                  },
                ],
              },
            },
          ],
        },
      };

      const extracted = catalogExtractor.extractVariants(mockGqlResponse);

      expect(extracted).toHaveLength(2);
      expect(extracted[0]).toEqual({
        shopifyProductId: '15462824116324',
        productTitle: 'Pant Baggy Ghotwood Ash',
        shopifyVariantId: '67917189054564',
        size: 'S',
        shopifySku: null,
        inventoryItemId: '50020134158436',
      });
      expect(extracted[1].shopifySku).toBe('787879156301');
    });
  });

  describe('2. Extracción y Normalización de Órdenes GraphQL', () => {
    it('debe extraer pedidos PAID y extraer el DNI de 8 u 11 dígitos desde company', () => {
      const mockGqlOrders = {
        orders: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            {
              id: 'gid://shopify/Order/6190482190',
              name: '#1842',
              createdAt: '2026-11-08T11:43:00Z',
              displayFinancialStatus: 'PAID',
              totalPriceSet: {
                shopMoney: { amount: '171.00', currencyCode: 'PEN' },
              },
              customer: {
                firstName: 'María Fernanda',
                lastName: 'Ríos',
                email: 'maria@example.com',
                phone: '987654321',
              },
              shippingAddress: {
                company: '72849102', // DNI en campo company
                phone: '+51 987 654 321',
                address1: 'Av. Los Rosales 123',
                city: 'Los Olivos',
                province: 'Lima',
              },
              shippingLines: {
                nodes: [{ title: 'ENVIO LIMA', originalPriceSet: { shopMoney: { amount: '12.00' } } }],
              },
              lineItems: {
                nodes: [
                  {
                    variant: { id: 'gid://shopify/ProductVariant/67917189087332' },
                    quantity: 1,
                    originalUnitPriceSet: { shopMoney: { amount: '159.00' } },
                    totalDiscountSet: { shopMoney: { amount: '0.00' } },
                  },
                ],
              },
            },
          ],
        },
      };

      const extracted = ordersExtractor.extractOrders(mockGqlOrders);

      expect(extracted).toHaveLength(1);
      const o = extracted[0];
      expect(o.shopifyOrderId).toBe('6190482190');
      expect(o.orderNumber).toBe('#1842');
      expect(o.customerDniRuc).toBe('72849102');
      expect(o.totalPricePen).toBe('171.00');
      expect(o.shippingTitle).toBe('ENVIO LIMA');
      expect(o.customerPhone).toBe('+51 987 654 321');
      expect(o.customerAddress).toBe('Av. Los Rosales 123');
      expect(o.customerDistrict).toBe('Los Olivos');
      expect(o.customerProvince).toBe('Lima');
      expect(o.lineItems).toHaveLength(1);
      expect(o.lineItems[0].shopifyVariantId).toBe('67917189087332');
    });

    it('debe tolerar pedidos sin DNI o con DNI inválido y reportarlo como vacío sin romper', () => {
      const mockOrderNoDni = {
        orders: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            {
              id: 'gid://shopify/Order/9999',
              name: '#9999',
              displayFinancialStatus: 'PAID',
              totalPriceSet: { shopMoney: { amount: '100.00' } },
              shippingAddress: { company: 'Mi Casa S.A.' }, // No es DNI ni RUC
              shippingLines: { nodes: [] },
              lineItems: { nodes: [] },
            },
          ],
        },
      };

      const extracted = ordersExtractor.extractOrders(mockOrderNoDni);
      expect(extracted[0].customerDniRuc).toBe('');
    });
  });
});
