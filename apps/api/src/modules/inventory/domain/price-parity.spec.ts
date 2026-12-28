import {
  calculatePriceParity,
  InventoryBsalePriceStatus,
  InventoryShopifyPriceStatus,
} from './price-parity';

const bsaleOk = (
  overrides: Partial<InventoryBsalePriceStatus> = {},
): InventoryBsalePriceStatus => ({
  price: 89,
  netPrice: null,
  ok: true,
  available: true,
  ...overrides,
});

const shopifyOk = (
  overrides: Partial<InventoryShopifyPriceStatus> = {},
): InventoryShopifyPriceStatus => ({
  price: 89,
  compareAtPrice: null,
  ok: true,
  available: true,
  ...overrides,
});

describe('calculatePriceParity — paridad de precios BSale vs Shopify (dominio)', () => {
  it('marca alineado con diferencia 0 cuando ambos precios coinciden al centavo', () => {
    expect(calculatePriceParity(bsaleOk({ price: 89 }), shopifyOk({ price: 89 }))).toEqual({
      aligned: true,
      difference: 0,
    });
  });

  it('detecta diferencia de un centavo con signo (shopify - bsale)', () => {
    expect(calculatePriceParity(bsaleOk({ price: 89 }), shopifyOk({ price: 88.99 }))).toEqual({
      aligned: false,
      difference: -0.01,
    });
  });

  it('reporta la diferencia redondeada a 2 decimales cuando hay desviación grande', () => {
    expect(calculatePriceParity(bsaleOk({ price: 89 }), shopifyOk({ price: 99.5 }))).toEqual({
      aligned: false,
      difference: 10.5,
    });
  });

  it('usa netPrice como comparable cuando price de BSale es null', () => {
    expect(
      calculatePriceParity(bsaleOk({ price: null, netPrice: 75.42 }), shopifyOk({ price: 75.42 })),
    ).toEqual({ aligned: true, difference: 0 });
  });

  it('devuelve null (sin inventar paridad) cuando BSale no está ok', () => {
    expect(
      calculatePriceParity(bsaleOk({ ok: false, available: false, price: null }), shopifyOk()),
    ).toBeNull();
  });

  it('devuelve null cuando Shopify no está ok', () => {
    expect(
      calculatePriceParity(bsaleOk(), shopifyOk({ ok: false, available: false, price: null })),
    ).toBeNull();
  });

  it('devuelve null cuando ninguno de los dos expone precio comparable', () => {
    expect(
      calculatePriceParity(bsaleOk({ price: null, netPrice: null }), shopifyOk({ price: 89 })),
    ).toBeNull();
    expect(calculatePriceParity(bsaleOk(), shopifyOk({ price: null }))).toBeNull();
  });

  it('devuelve null cuando los valores no son finitos (nunca NaN en el JSON)', () => {
    expect(calculatePriceParity(bsaleOk({ price: Number.NaN }), shopifyOk())).toBeNull();
    expect(
      calculatePriceParity(bsaleOk(), shopifyOk({ price: Number.POSITIVE_INFINITY })),
    ).toBeNull();
  });
});
