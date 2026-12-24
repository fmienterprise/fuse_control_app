import { lineGrossCents, recalculateOrderTotalPen } from './order-total-recalculator';

describe('order-total-recalculator (total recalculado por el servidor)', () => {
  const line = (
    id: string,
    unit: number,
    qty = 1,
    disc = 0,
    isShippingService = false,
  ) => ({
    id,
    isShippingService,
    shopifyUnitPricePen: unit,
    quantity: qty,
    allocatedDiscountPen: disc,
  });

  const lines = [
    line('line-a', 30),
    line('line-b', 40),
    line('line-ship', 10, 1, 0, true),
  ];

  it('resta al total base solo las líneas eliminadas, con 2 decimales', () => {
    expect(recalculateOrderTotalPen('100.00', lines, ['line-b'])).toBe('60.00');
    expect(recalculateOrderTotalPen('100.00', lines, [])).toBe('100.00');
    // id que no corresponde a ninguna línea: el total no cambia
    expect(recalculateOrderTotalPen('100.00', lines, ['no-existe'])).toBe('100.00');
  });

  it('el bruto de la línea eliminada es unit × qty − descuento', () => {
    // 50 × 2 − 10 = 90 → 100.00 − 90 = 10.00
    expect(recalculateOrderTotalPen('100.00', [line('b', 50, 2, 10)], ['b'])).toBe('10.00');
    expect(lineGrossCents({ shopifyUnitPricePen: 50, quantity: 2, allocatedDiscountPen: 10 })).toBe(
      9000,
    );
  });

  it('nunca descuenta líneas de servicio de envío (solo las decisiones de producto)', () => {
    expect(recalculateOrderTotalPen('100.00', lines, ['line-ship'])).toBe('100.00');
  });

  it('piso en cero: el total nunca queda negativo', () => {
    expect(recalculateOrderTotalPen('10.00', [line('b', 40)], ['b'])).toBe('0.00');
    expect(recalculateOrderTotalPen('0.00', [line('b', 40)], ['b'])).toBe('0.00');
  });

  it('centavos enteros: mismos dígitos que la matemática del navegador con drift de flotantes', () => {
    // 19.99 × 3 = 59.96999999999999 en punto flotante
    expect(recalculateOrderTotalPen('100.00', [line('b', 19.99, 3)], ['b'])).toBe('40.03');
    const browserFormula = Math.max(
      0,
      Number((Number('100.00') - Math.max(0, 19.99 * 3 - 0)).toFixed(2)),
    );
    expect(browserFormula.toFixed(2)).toBe('40.03');
  });

  it('datos inválidos aportan cero (mismo guardián que la cola de revisión)', () => {
    expect(lineGrossCents({ shopifyUnitPricePen: 'x', quantity: 1 })).toBe(0);
    expect(lineGrossCents({ shopifyUnitPricePen: 10, quantity: undefined })).toBe(0);
    expect(lineGrossCents({ shopifyUnitPricePen: 10, quantity: 2, allocatedDiscountPen: 'x' })).toBe(
      2000,
    );
    expect(recalculateOrderTotalPen('abc', lines, ['line-b'])).toBe('0.00');
  });

  it('siempre devuelve string con exactamente 2 decimales', () => {
    const total = recalculateOrderTotalPen('100.5', [line('b', 33.33)], ['b']);
    expect(total).toBe('67.17');
    expect(total).toMatch(/^\d+\.\d{2}$/);
  });
});
