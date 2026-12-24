import {
  OLVA_TARIFFS,
  RECOJO_TARIFF,
  SHALOM_TARIFFS,
  officialTariff,
  officialTariffsFor,
} from './courier-tariffs';

/**
 * F5 hallazgo #2 — la tabla de tarifas vive en el DOMINIO del backend
 * (antes estaba hardcodeada en apps/web …/sales/view/page.tsx). Este spec
 * fija CADA valor: cualquier cambio de tarifa es un cambio de contrato
 * visible aquí. Fuente de los números: analisis/flujos-envios-recojos-
 * tarifas.md §4 (tarifario oficial Shalom/Olva, nov 2026), portado
 * verbatim — incluido el guion largo «–» (U+2013) de los rangos.
 */
describe('courier-tariffs — tablas oficiales de flete (fuente única de verdad)', () => {
  it('fija cada valor de la tabla Shalom (agencia → agencia desde Lima)', () => {
    expect(SHALOM_TARIFFS).toEqual({
      sobre: 'S/ 8.00', // Sobre A4 / XXS ~1 kg
      caja_xs: 'S/ 12.00', // Paquete S hasta 2 kg
      caja_s: 'S/ 13.00 – 18.00', // Paquete M hasta 5 kg
      caja_m: 'S/ 18.00 – 25.00', // Paquete L hasta 10 kg
    });
  });

  it('fija cada valor de la tabla Olva (zona Lima/Callao y provincia cercana–lejana combinada)', () => {
    expect(OLVA_TARIFFS).toEqual({
      sobre: { lima: 'S/ 9.90', provincia: 'S/ 12.00 – 20.00' },
      caja_xs: { lima: 'S/ 13.00 – 16.00', provincia: 'S/ 18.00 – 28.00' },
      caja_s: { lima: 'S/ 18.00 – 22.00', provincia: 'S/ 25.00 – 35.00' },
    });
  });

  it('fija el flete del recojo en tienda (doc 49) en S/ 0.00', () => {
    expect(RECOJO_TARIFF).toBe('S/ 0.00');
  });

  it('Shalom: resuelve la tarifa por bulto (sin dimensión de zona)', () => {
    expect(officialTariff('shalom', 'sobre', 'lima')).toBe('S/ 8.00');
    expect(officialTariff('shalom', 'sobre', 'provincia')).toBe('S/ 8.00');
    expect(officialTariff('shalom', 'caja_xs', 'lima')).toBe('S/ 12.00');
    expect(officialTariff('shalom', 'caja_xs', 'provincia')).toBe('S/ 12.00');
    expect(officialTariff('shalom', 'caja_s', 'lima')).toBe('S/ 13.00 – 18.00');
    expect(officialTariff('shalom', 'caja_s', 'provincia')).toBe('S/ 13.00 – 18.00');
    expect(officialTariff('shalom', 'caja_m', 'lima')).toBe('S/ 18.00 – 25.00');
    expect(officialTariff('shalom', 'caja_m', 'provincia')).toBe('S/ 18.00 – 25.00');
  });

  it('Olva: resuelve la tarifa por bulto y zona', () => {
    expect(officialTariff('olva', 'sobre', 'lima')).toBe('S/ 9.90');
    expect(officialTariff('olva', 'sobre', 'provincia')).toBe('S/ 12.00 – 20.00');
    expect(officialTariff('olva', 'caja_xs', 'lima')).toBe('S/ 13.00 – 16.00');
    expect(officialTariff('olva', 'caja_xs', 'provincia')).toBe('S/ 18.00 – 28.00');
    expect(officialTariff('olva', 'caja_s', 'lima')).toBe('S/ 18.00 – 22.00');
    expect(officialTariff('olva', 'caja_s', 'provincia')).toBe('S/ 25.00 – 35.00');
  });

  it('devuelve null cuando courier/bulto/zona no existen en la tabla (FUSE jamás inventa tarifas)', () => {
    expect(officialTariff('olva', 'caja_m', 'lima')).toBeNull(); // Olva no publica Caja M
    expect(officialTariff('olva', 'sobre', 'nacional')).toBeNull();
    expect(officialTariff('shalom', 'paquete', 'lima')).toBeNull();
    expect(officialTariff('fedex', 'sobre', 'lima')).toBeNull();
    expect(officialTariff('recojo', 'recojo', 'lima')).toBeNull(); // el recojo no es courier
  });

  it('lista las tarifas oficiales publicadas de un courier/bulto (para validar lo que envía el cliente)', () => {
    expect(officialTariffsFor('shalom', 'caja_s')).toEqual(['S/ 13.00 – 18.00']);
    expect(officialTariffsFor('shalom', 'sobre')).toEqual(['S/ 8.00']);
    expect(officialTariffsFor('olva', 'caja_s')).toEqual(['S/ 18.00 – 22.00', 'S/ 25.00 – 35.00']);
    expect(officialTariffsFor('olva', 'sobre')).toEqual(['S/ 9.90', 'S/ 12.00 – 20.00']);
    expect(officialTariffsFor('olva', 'caja_m')).toEqual([]);
    expect(officialTariffsFor('fedex', 'sobre')).toEqual([]);
    expect(officialTariffsFor('recojo', 'recojo')).toEqual([]);
  });
});
