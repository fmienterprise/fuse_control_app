import { classifyListing } from './listing-classification';

describe('classifyListing — clasificación Crea Tu Pack vs Venta Individual (dominio)', () => {
  it('clasifica CREA_TU_PACK cuando el producto pertenece a la lista de packs', () => {
    // '8552196931684' es el primer id de CREA_TU_PACK_PRODUCT_IDS
    expect(classifyListing('8552196931684')).toEqual({
      listingType: 'CREA_TU_PACK',
      listingLabel: 'Crea Tu Pack',
    });
  });

  it('clasifica INDIVIDUAL cuando el producto no está en la lista de packs', () => {
    expect(classifyListing('9999999999999')).toEqual({
      listingType: 'INDIVIDUAL',
      listingLabel: 'Venta Individual',
    });
  });

  it('clasifica INDIVIDUAL cuando el producto no tiene id (null)', () => {
    expect(classifyListing(null)).toEqual({
      listingType: 'INDIVIDUAL',
      listingLabel: 'Venta Individual',
    });
  });

  it('clasifica INDIVIDUAL cuando el id es string vacío', () => {
    expect(classifyListing('')).toEqual({
      listingType: 'INDIVIDUAL',
      listingLabel: 'Venta Individual',
    });
  });
});
