import {
  TaxAndRoundingCalculator,
  RoundingUnrepresentableException,
} from './tax-and-rounding-calculator';

describe('TaxAndRoundingCalculator (TDD Suite — Precisión a 50 Decimales / RES-003 line_amounts)', () => {
  let calculator: TaxAndRoundingCalculator;

  beforeEach(() => {
    calculator = new TaxAndRoundingCalculator();
  });

  it('debe calcular exactamente netUnitValue para una prenda sin descuento (Pant Baggy S/ 159.00)', () => {
    // Caso real FUSE: Prenda S/ 159.00 con IGV 18% incluido
    const result = calculator.calculateLineAmounts({
      unitPrice: 159.0,
      quantity: 1,
      allocatedDiscount: 0,
    });

    expect(result.netUnitValue).toBeCloseTo(134.745762711864, 10);
    expect(result.discountPercent).toBe(0);
    expect(result.finalTotalPen).toBe(159.0);
    expect(result.wireGrossPen).toBe(159.0);
  });

  it('debe calcular netUnitValue y porcentaje de descuento exactos para una orden con promoción', () => {
    // 2 prendas de S/ 159.00 (Bruto S/ 318.00) con S/ 30.00 de descuento distribuido
    const result = calculator.calculateLineAmounts({
      unitPrice: 159.0,
      quantity: 2,
      allocatedDiscount: 30.0,
    });

    expect(result.netUnitValue).toBeCloseTo(134.745762711864, 10);
    expect(result.discountPercent).toBeCloseTo(9.433962264151, 10); // 30 / 318 * 100
    expect(result.finalTotalPen).toBe(288.0); // 318 - 30 = 288.00
    expect(result.wireGrossPen).toBe(318.0);
    expect(result.wireDiscountPen).toBe(30.0);
  });

  it('debe validar que los importes cuadren exactamente al centavo con el total cobrado en Shopify', () => {
    // Caso real: 1 prenda S/ 129.00 + envío Lima S/ 12.00
    const polo = calculator.calculateLineAmounts({
      unitPrice: 129.0,
      quantity: 1,
      allocatedDiscount: 0,
    });
    const envio = calculator.calculateLineAmounts({
      unitPrice: 12.0,
      quantity: 1,
      allocatedDiscount: 0,
    });

    const totalVenta = polo.finalTotalPen + envio.finalTotalPen;
    expect(totalVenta).toBe(141.0); // Exactamente S/ 141.00
  });

  it('debe rechazar con INVALID_LINE_AMOUNT si la cantidad es <= 0 o el precio es negativo', () => {
    expect(() => {
      calculator.calculateLineAmounts({
        unitPrice: 159.0,
        quantity: 0, // Inválido
        allocatedDiscount: 0,
      });
    }).toThrow('INVALID_LINE_AMOUNT');

    expect(() => {
      calculator.calculateLineAmounts({
        unitPrice: -10.0, // Inválido
        quantity: 1,
        allocatedDiscount: 0,
      });
    }).toThrow('INVALID_LINE_AMOUNT');
  });

  it('debe rechazar si el descuento asignado supera el monto bruto de la línea', () => {
    expect(() => {
      calculator.calculateLineAmounts({
        unitPrice: 100.0,
        quantity: 1,
        allocatedDiscount: 150.0, // Mayor que 100
      });
    }).toThrow('INVALID_LINE_AMOUNT');
  });
});
