import {
  paginateOrderList,
  sortOrdersForDisplay,
} from './order-display-ordering';

describe('order-display-ordering (orden del panel de ventas)', () => {
  it('ordena por correlativo Shopify descendente cuando ambos son Shopify', () => {
    const items = [
      { id: '1', source: 'SHOPIFY', orderNumber: '#1727', createdAt: new Date('2026-12-01T15:51:05Z') },
      { id: '2', source: 'SHOPIFY', orderNumber: '#1747', createdAt: new Date('2026-12-01T19:51:00Z') },
      { id: '3', source: 'SHOPIFY', orderNumber: '#1745', createdAt: new Date('2026-12-01T15:51:01Z') },
    ];
    expect(sortOrdersForDisplay(items).map((o) => o.id)).toEqual(['2', '3', '1']);
  });

  it('ordena por fecha de emisión descendente entre fuentes mezcladas', () => {
    const items = [
      {
        id: 'older',
        source: 'SHOPIFY',
        orderNumber: '#1999',
        shopifyCreatedAt: new Date('2026-11-29T10:00:00Z'),
      },
      {
        id: 'newer',
        source: 'BSALE',
        orderNumber: 'B001-0042',
        shopifyCreatedAt: null,
        paidAt: new Date('2026-12-02T14:00:00Z'),
      },
    ];
    expect(sortOrdersForDisplay(items).map((o) => o.id)).toEqual(['newer', 'older']);
  });

  it('no muta el arreglo de entrada', () => {
    const items = [
      { id: 'a', source: 'SHOPIFY', orderNumber: '#1' },
      { id: 'b', source: 'SHOPIFY', orderNumber: '#2' },
    ];
    sortOrdersForDisplay(items);
    expect(items.map((o) => o.id)).toEqual(['a', 'b']);
  });

  it('pagina el arreglo ya ordenado con el corte histórico', () => {
    const items = [1, 2, 3, 4, 5];
    expect(paginateOrderList(items, '1', '2')).toEqual([1, 2]);
    expect(paginateOrderList(items, '2', '2')).toEqual([3, 4]);
    expect(paginateOrderList(items, '3', '2')).toEqual([5]);
    expect(paginateOrderList(items, undefined, '0')).toEqual([1, 2, 3, 4, 5]);
    expect(paginateOrderList(items, undefined, undefined)).toEqual([1, 2, 3, 4, 5]);
    expect(paginateOrderList(items, 'abc', '2')).toEqual([1, 2]);
    expect(paginateOrderList(items, '0', '2')).toEqual([1, 2]);
  });
});
