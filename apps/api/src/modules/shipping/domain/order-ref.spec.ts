import { isOrderUuid } from './order-ref';

describe('domain/order-ref — referencia de pedido (UUID o número)', () => {
  it('acepta UUIDs en cualquier combinación de mayúsculas', () => {
    expect(isOrderUuid('11111111-2222-3333-4444-555555555555')).toBe(true);
    expect(isOrderUuid('11111111-2222-3333-4444-555555555555'.toUpperCase())).toBe(true);
  });

  it('rechaza números de pedido y basura', () => {
    expect(isOrderUuid('#1744')).toBe(false);
    expect(isOrderUuid('TK08-1065')).toBe(false);
    expect(isOrderUuid('')).toBe(false);
    expect(isOrderUuid('11111111-2222-3333-4444')).toBe(false);
  });
});
