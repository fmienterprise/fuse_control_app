import { rotateSalesId } from './sales-id-rotation';

describe('rotateSalesId (rotación -R1 tras anular comprobante)', () => {
  it('agrega -R1 a un salesId sin sufijo R', () => {
    expect(rotateSalesId('SHOPIFY-19061292925028')).toBe('SHOPIFY-19061292925028-R1');
    expect(rotateSalesId('BSALE-18197')).toBe('BSALE-18197-R1');
  });

  it('incrementa el sufijo existente', () => {
    expect(rotateSalesId('SHOPIFY-19061292925028-R1')).toBe('SHOPIFY-19061292925028-R2');
    expect(rotateSalesId('SHOPIFY-19061292925028-R9')).toBe('SHOPIFY-19061292925028-R10');
  });
});
