import {
  addShippingToGross,
  removeShippingFromGross,
  sumShippingServiceLines,
} from './shipping-service-totals';

describe('shipping-service-totals (flete en conversiones de modalidad)', () => {
  const line = (unit: number, qty = 1, disc = 0) => ({
    isShippingService: true,
    shopifyUnitPricePen: unit,
    quantity: qty,
    allocatedDiscountPen: disc,
  });

  it('suma las líneas de servicio de envío con su descuento', () => {
    expect(sumShippingServiceLines([line(12), line(10, 2, 4)])).toBe(28);
    expect(sumShippingServiceLines([])).toBe(0);
    expect(sumShippingServiceLines([line(12)])).toBe(12);
  });

  it('suma el flete al total (2 decimales) y lo omite sin flete', () => {
    expect(addShippingToGross(100, 22)).toBe(122);
    expect(addShippingToGross(89.1, 0)).toBeUndefined();
    expect(addShippingToGross(undefined, 15)).toBe(15);
  });

  it('descuenta el flete del total con piso en cero', () => {
    expect(removeShippingFromGross(93.58, 12)).toBe(81.58);
    expect(removeShippingFromGross(10, 15)).toBe(0);
    expect(removeShippingFromGross(93.58, 0)).toBeUndefined();
  });
});
