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

  describe('comma-separated, multi-segment, and parenthesized BSale locations', () => {
    it.each([
      ['Abancay, Apurímac', 'Abancay', 'Apurímac'],
      ['Concepción, Junín', 'Concepción', 'Junín'],
      ['Tacna, Tacna', 'Tacna', 'Tacna'],
      ['Sullana, Piura', 'Sullana', 'Piura'],
      ['Marcona, Nazca, Ica', 'Marcona, Nazca', 'Ica'],
      ['Santiago de Surco, Lima', 'Santiago de Surco', 'Lima'],
      ['( Ayacucho -Huamanga )', 'Huamanga', 'Ayacucho'],
      ['Wanchaq - cusco', 'Wanchaq', 'cusco'],
    ])('parses "%s" -> district="%s", province="%s" and preserves districtRaw', (raw, district, province) => {
      const parts = resolveBsaleAddress({ address: 'Av. Principal 100', district: raw });

      expect(parts.districtRaw).toBe(raw);
      expect(parts.district).toBe(district);
      expect(parts.province).toBe(province);
      expect(parts.street).toBe('Av. Principal 100');
    });

    it('parses multi-slash paths without duplicating the matched region', () => {
      const laLibertad = resolveBsaleAddress({
        address: 'Jr. Progreso 210',
        district: 'La Libertad / Virú / Chao / Chao',
      });
      expect(laLibertad.districtRaw).toBe('La Libertad / Virú / Chao / Chao');
      expect(laLibertad.province).toBe('La Libertad');
      expect(laLibertad.district).toBe('Virú, Chao');
      expect(laLibertad.district?.toUpperCase()).not.toContain('LA LIBERTAD');

      const ate = resolveBsaleAddress({
        address: 'Mz. C Lt. 8',
        district: 'Lima / Lima / Ate-vitarte / Urb Santa Elvira',
      });
      expect(ate.districtRaw).toBe('Lima / Lima / Ate-vitarte / Urb Santa Elvira');
      expect(ate.province).toBe('Lima');
      expect(ate.district).toBe('Ate-vitarte, Urb Santa Elvira');
    });

    it('does not falsely swap structured location paths like Pueblo Libre, Lima or multi-slash Urb paths into street', () => {
      const puebloLibre = resolveBsaleAddress({
        address: 'Condominio Sol 302',
        district: 'Pueblo Libre, Lima',
      });
      expect(puebloLibre.street).toBe('Condominio Sol 302');
      expect(puebloLibre.districtRaw).toBe('Pueblo Libre, Lima');
      expect(puebloLibre.district).toBe('Pueblo Libre');
      expect(puebloLibre.province).toBe('Lima');

      const multiSlashWithDigit = resolveBsaleAddress({
        address: 'Frente al parque',
        district: 'Lima / Lima / Ate-vitarte / Urb Santa Elvira 2da Etapa',
      });
      expect(multiSlashWithDigit.street).toBe('Frente al parque');
      expect(multiSlashWithDigit.province).toBe('Lima');
      expect(multiSlashWithDigit.district).toBe('Ate-vitarte, Urb Santa Elvira 2da Etapa');
    });
  });

  describe('Lima Provincias vs Lima Metropolitana and Callao', () => {
    it.each([
      ['Barranca, Lima', 'Barranca'],
      ['Lima / Huaura / Huaura / Huaura', 'Huaura'],
      ['Huacho, Lima', 'Huacho'],
      ['Huaral, Lima', 'Huaral'],
      ['Chancay, Lima', 'Chancay'],
      ['Cañete, Lima', 'Cañete'],
      ['San Vicente de Cañete, Lima', 'San Vicente de Cañete'],
      ['Imperial, Cañete, Lima', 'Imperial, Cañete'],
      ['Mala, Lima', 'Mala'],
      ['Asia, Lima', 'Asia'],
      ['Canta, Lima', 'Canta'],
      ['Huarochirí, Lima', 'Huarochirí'],
      ['Matucana, Lima', 'Matucana'],
      ['Yauyos, Lima', 'Yauyos'],
      ['Oyón, Lima', 'Oyón'],
      ['Cajatambo, Lima', 'Cajatambo'],
      ['Paramonga, Lima', 'Paramonga'],
      ['Pativilca, Lima', 'Pativilca'],
      ['Supe, Lima', 'Supe'],
    ])('classifies "%s" as province="Lima Provincias" while keeping districtRaw', (raw, expectedDistrict) => {
      const parts = resolveBsaleAddress({ address: 'Av. Grau 50', district: raw });

      expect(parts.districtRaw).toBe(raw);
      expect(parts.district).toBe(expectedDistrict);
      expect(parts.province).toBe('Lima Provincias');
    });

    it.each([
      ['Lima / Los Olivos', 'Los Olivos', 'Lima'],
      ['Lima - Cercado de Lima', 'Cercado de Lima', 'Lima'],
      ['Santiago de Surco, Lima', 'Santiago de Surco', 'Lima'],
      ['Barranco, Lima', 'Barranco', 'Lima'],
      ['Lima / Lima / Ate-vitarte / Urb Santa Elvira', 'Ate-vitarte, Urb Santa Elvira', 'Lima'],
      [
        'Lima / Lima / San Martín de Porres / Urb Canta Callao',
        'San Martín de Porres, Urb Canta Callao',
        'Lima',
      ],
      ['Bellavista, Callao', 'Bellavista', 'Callao'],
      ['Callao / Ventanilla', 'Ventanilla', 'Callao'],
    ])('keeps Lima Metropolitana and Callao "%s" out of Lima Provincias', (raw, district, province) => {
      const parts = resolveBsaleAddress({ address: 'Jr. Central 10', district: raw });

      expect(parts.districtRaw).toBe(raw);
      expect(parts.district).toBe(district);
      expect(parts.province).toBe(province);
    });
  });
});
