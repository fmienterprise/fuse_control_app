import { bsaleDocRef } from './bsale-doc-ref';

describe('bsaleDocRef (código del comprobante en mensajes)', () => {
  it('prefiere el serial real que reconoce el operador', () => {
    expect(bsaleDocRef({ bsaleSerialNumber: 'TK08-1077' }, 18336)).toBe('TK08-1077');
    expect(bsaleDocRef({ bsaleSerialNumber: '  TK08-1077  ' }, null)).toBe('TK08-1077');
  });

  it('usa el id interno solo como respaldo', () => {
    expect(bsaleDocRef({ bsaleSerialNumber: null }, 18336)).toBe('#18336');
    expect(bsaleDocRef(null, 18336)).toBe('#18336');
  });

  it('nombra «el comprobante» cuando no hay código ni id', () => {
    expect(bsaleDocRef(null, null)).toBe('el comprobante');
    expect(bsaleDocRef({ bsaleSerialNumber: '' }, null)).toBe('el comprobante');
  });
});
