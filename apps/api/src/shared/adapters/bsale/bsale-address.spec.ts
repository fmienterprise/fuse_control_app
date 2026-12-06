import { resolveBsaleAddress } from './bsale-address';

/**
 * S3 — BSale DIRECCION + CIUDAD.
 *
 * Real documents can contain reversed values:
 *   DIRECCION = "Lima - Cercado de Lima"          (province - district)
 *   CIUDAD    = "urbanización manzanilla BLOCK F9" (street)
 * The resolver identifies the actual semantics and composes the complete
 * delivery address without inventing or dropping source text.
 */
describe('resolveBsaleAddress — S3 DIRECCION + CIUDAD', () => {
  it('keeps normal semantics: street in DIRECCION and location in CIUDAD', () => {
    const parts = resolveBsaleAddress({
      address: 'Av. Los Olivos 123',
      district: 'Lima / Los Olivos',
    });

    expect(parts.street).toBe('Av. Los Olivos 123');
    expect(parts.districtRaw).toBe('Lima / Los Olivos');
    expect(parts.district).toBe('Los Olivos');
    expect(parts.province).toBe('Lima');
    expect(parts.deliveryAddress).toBe('Av. Los Olivos 123, Los Olivos, Lima');
  });

  it('swaps reversed semantics from the real Olva example', () => {
    const parts = resolveBsaleAddress({
      address: 'Lima - Cercado de Lima',
      district: 'urbanización manzanilla BLOCK F9',
    });

    expect(parts.street).toBe('urbanización manzanilla BLOCK F9');
    expect(parts.districtRaw).toBe('Lima - Cercado de Lima');
    expect(parts.district).toBe('Cercado de Lima');
    expect(parts.province).toBe('Lima');
    expect(parts.deliveryAddress).toBe(
      'urbanización manzanilla BLOCK F9, Cercado de Lima, Lima',
    );
  });

  it('is idempotent when resolving already normalized components again', () => {
    const first = resolveBsaleAddress({
      address: 'Lima - Cercado de Lima',
      district: 'urbanización manzanilla BLOCK F9',
    });
    const second = resolveBsaleAddress({
      address: first.street,
      district: first.districtRaw,
    });

    expect(second.street).toBe(first.street);
    expect(second.districtRaw).toBe(first.districtRaw);
    expect(second.deliveryAddress).toBe(first.deliveryAddress);
  });

  it('keeps a region-only district intact instead of inventing a split', () => {
    const parts = resolveBsaleAddress({ address: 'Mz. B Lt. 5', district: 'Lima' });

    expect(parts.street).toBe('Mz. B Lt. 5');
    expect(parts.districtRaw).toBe('Lima');
    expect(parts.district).toBe('Lima');
    expect(parts.province).toBeNull();
    expect(parts.deliveryAddress).toBe('Mz. B Lt. 5, Lima');
  });

  it('returns null fields when no real address data exists', () => {
    expect(resolveBsaleAddress({ address: null, district: null })).toEqual({
      street: null,
      districtRaw: null,
      district: null,
      province: null,
      deliveryAddress: null,
    });
    expect(resolveBsaleAddress({ address: '   ', district: undefined }).deliveryAddress).toBe(
      null,
    );
  });
});
