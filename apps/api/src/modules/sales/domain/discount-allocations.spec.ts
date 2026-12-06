import {
  sumGraphqlDiscountAllocations,
  sumWebhookDiscountAllocations,
  mapDiscountUpdates,
} from './discount-allocations';

/**
 * HU-004 — Captura real de descuentos de checkout (decisión: capturarlos de verdad).
 * Sin esto, order_lines.allocatedDiscountPen queda en 0 y los pedidos con
 * descuento terminan en ORDER_TOTAL_NOT_REPRESENTABLE.
 */
describe('discount-allocations (HU-004 — descuentos reales de Shopify)', () => {
  describe('sumGraphqlDiscountAllocations (poller)', () => {
    it('suma todas las asignaciones de descuento de la línea GraphQL', () => {
      const sum = sumGraphqlDiscountAllocations({
        id: 'gid://shopify/LineItem/1',
        quantity: 2,
        discountAllocations: [
          { allocatedAmount: { amount: '10.00', currencyCode: 'PEN' } },
          { allocatedAmount: { amount: '5.50', currencyCode: 'PEN' } },
        ],
      });

      expect(sum).toBe(15.5);
    });

    it('devuelve 0 cuando la línea no tiene descuento', () => {
      expect(sumGraphqlDiscountAllocations({ quantity: 1, discountAllocations: [] })).toBe(0);
      expect(sumGraphqlDiscountAllocations({ quantity: 1 })).toBe(0);
    });
  });

  describe('sumWebhookDiscountAllocations (webhook orders/paid)', () => {
    it('suma discount_allocations del payload del webhook', () => {
      const sum = sumWebhookDiscountAllocations({
        quantity: 1,
        discount_allocations: [{ amount: '14.85' }, { amount: '0.00' }],
        total_discount: '14.85',
      });

      expect(sum).toBe(14.85);
    });

    it('cae a total_discount cuando el webhook no trae discount_allocations', () => {
      expect(
        sumWebhookDiscountAllocations({ quantity: 1, total_discount: '19.32' }),
      ).toBe(19.32);
    });

    it('devuelve 0 si no hay nada', () => {
      expect(sumWebhookDiscountAllocations({ quantity: 1 })).toBe(0);
    });
  });

  describe('mapDiscountUpdates (backfill de líneas legadas)', () => {
    const localLines = [
      {
        lineId: 'line-1',
        shopifyOrderId: '6190482190',
        shopifyVariantId: '49085196468324',
        quantity: 1,
        allocatedDiscountPen: 0,
      },
      {
        lineId: 'line-2',
        shopifyOrderId: '6190482190',
        shopifyVariantId: '49085196468325',
        quantity: 2,
        allocatedDiscountPen: 0,
      },
      {
        lineId: 'line-3',
        shopifyOrderId: '6190471104',
        shopifyVariantId: '49085196468324',
        quantity: 1,
        allocatedDiscountPen: 12.5, // ya capturado
      },
    ];

    const shopifyOrders = [
      {
        id: 'gid://shopify/Order/6190482190',
        lineItems: {
          nodes: [
            {
              variant: { id: 'gid://shopify/ProductVariant/49085196468324' },
              quantity: 1,
              discountAllocations: [{ allocatedAmount: { amount: '14.85' } }],
            },
            {
              variant: { id: 'gid://shopify/ProductVariant/49085196468325' },
              quantity: 2,
              discountAllocations: [{ allocatedAmount: { amount: '30.00' } }],
            },
          ],
        },
      },
      {
        id: 'gid://shopify/Order/6190471104',
        lineItems: {
          nodes: [
            {
              variant: { id: 'gid://shopify/ProductVariant/49085196468324' },
              quantity: 1,
              discountAllocations: [{ allocatedAmount: { amount: '9.90' } }],
            },
          ],
        },
      },
    ];

    it('cruza por shopifyOrderId + variante + cantidad y solo toca líneas con descuento local en 0', () => {
      const updates = mapDiscountUpdates(shopifyOrders, localLines);

      expect(updates).toEqual([
        { lineId: 'line-1', discountPen: 14.85 },
        { lineId: 'line-2', discountPen: 30 },
      ]);
      // line-3 ya tenía descuento capturado → NO se pisa
      expect(updates.find((u) => u.lineId === 'line-3')).toBeUndefined();
    });

    it('ignora líneas de Shopify sin descuento y pedidos que no existen localmente', () => {
      const updates = mapDiscountUpdates(
        [
          {
            id: 'gid://shopify/Order/9999999999',
            lineItems: {
              nodes: [
                { variant: { id: 'gid://shopify/ProductVariant/1' }, quantity: 1 },
              ],
            },
          },
        ],
        localLines,
      );

      expect(updates).toEqual([]);
    });

    it('no asigna el mismo descuento a dos líneas locales repetidas (par consume a la línea)', () => {
      const duplicated = [
        { ...localLines[0], lineId: 'line-a', allocatedDiscountPen: 0 },
        { ...localLines[0], lineId: 'line-b', allocatedDiscountPen: 0 },
      ];

      const updates = mapDiscountUpdates([shopifyOrders[0]], duplicated);

      expect(updates).toEqual([{ lineId: 'line-a', discountPen: 14.85 }]);
    });
  });
});
