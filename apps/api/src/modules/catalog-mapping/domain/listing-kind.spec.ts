import { resolveListingKind } from './listing-kind';

describe('resolveListingKind — tipo de publicación de una variante', () => {
  it('marca CREA_TU_PACK con su etiqueta para los productos del pack', () => {
    expect(resolveListingKind('8552196931684')).toEqual({
      listingType: 'CREA_TU_PACK',
      listingLabel: 'Crea Tu Pack',
    });
  });

  it('marca INDIVIDUAL con su etiqueta para cualquier otro producto', () => {
    expect(resolveListingKind('15462824116324')).toEqual({
      listingType: 'INDIVIDUAL',
      listingLabel: 'Venta Individual',
    });
  });

  it('marca INDIVIDUAL cuando el producto no tiene id (null, undefined o vacío)', () => {
    expect(resolveListingKind(null)).toEqual({
      listingType: 'INDIVIDUAL',
      listingLabel: 'Venta Individual',
    });
    expect(resolveListingKind(undefined)).toEqual({
      listingType: 'INDIVIDUAL',
      listingLabel: 'Venta Individual',
    });
    expect(resolveListingKind('')).toEqual({
      listingType: 'INDIVIDUAL',
      listingLabel: 'Venta Individual',
    });
  });
});
