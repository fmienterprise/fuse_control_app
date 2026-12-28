import { OLVA_TARIFFS } from './courier-tariffs';
import { BULTOS, courierBultos, OLVA_BULTOS, OLVA_PACKAGES } from './olva-packages';

/**
 * Auditoría L17 hallazgo #6 — tablas de bultos/paquetes de Olva en el
 * DOMINIO: los literales de `apps/web …/sales/view/page.tsx` (BULTOS
 * 377-382, OLVA_BULTOS 385, OLVA_PACKAGES 396-416) son la fuente de verdad y
 * quedan pinneados aquí; la regla de disponibilidad por courier («Olva no
 * sirve Caja M») se deriva de la MISMA tabla de tarifas que cotiza y
 * confirma, así la V2 jamás hardcodea restricciones de paquetes.
 */
describe('olva-packages — tablas de bultos y paquetes (L17 #6, verbatim)', () => {
  it('BULTOS: las 4 etiquetas oficiales de la calculadora', () => {
    expect(BULTOS).toEqual([
      { id: 'sobre', label: 'Sobre / Prenda ligera', note: '~1 kg' },
      { id: 'caja_xs', label: 'Caja XS', note: '1 prenda · hasta 2 kg' },
      { id: 'caja_s', label: 'Caja S', note: 'pack · hasta 5 kg' },
      { id: 'caja_m', label: 'Caja M', note: 'hasta 10 kg' },
    ]);
  });

  it('OLVA_BULTOS: Olva no sirve Caja M (hasta Grande ~5 kg)', () => {
    expect([...OLVA_BULTOS]).toEqual(['sobre', 'caja_xs', 'caja_s']);
    expect(OLVA_BULTOS).not.toContain('caja_m');
  });

  it('OLVA_PACKAGES: los 8 paquetes oficiales con medidas, shipmentType y bultoFallback', () => {
    expect(OLVA_PACKAGES).toEqual([
      {
        id: 'sobre',
        label: 'Sobre',
        note: 'Hasta 0.2 kg',
        shipmentType: '1',
        weightKg: 0.2,
        lengthCm: 0,
        widthCm: 0,
        heightCm: 0,
        bultoFallback: 'sobre',
      },
      {
        id: 'xxs',
        label: 'XXS',
        note: 'Hasta 20×15×10 cm · 0.5 kg',
        shipmentType: '2',
        weightKg: 0.5,
        lengthCm: 20,
        widthCm: 15,
        heightCm: 10,
        bultoFallback: 'caja_xs',
      },
      {
        id: 'xs',
        label: 'XS',
        note: 'Hasta 25×16×15 cm · 1 kg',
        shipmentType: '2',
        weightKg: 1,
        lengthCm: 25,
        widthCm: 16,
        heightCm: 15,
        bultoFallback: 'caja_xs',
      },
      {
        id: 's',
        label: 'S',
        note: 'Hasta 30×25×16 cm · 2 kg',
        shipmentType: '2',
        weightKg: 2,
        lengthCm: 30,
        widthCm: 25,
        heightCm: 16,
        bultoFallback: 'caja_s',
      },
      {
        id: 'm',
        label: 'M',
        note: 'Hasta 35×27×19 cm · 3 kg',
        shipmentType: '2',
        weightKg: 3,
        lengthCm: 35,
        widthCm: 27,
        heightCm: 19,
        bultoFallback: 'caja_s',
      },
      {
        id: 'l',
        label: 'L',
        note: 'Hasta 40×30×25 cm · 5 kg',
        shipmentType: '2',
        weightKg: 5,
        lengthCm: 40,
        widthCm: 30,
        heightCm: 25,
        bultoFallback: 'caja_s',
      },
      {
        id: 'xl',
        label: 'XL',
        note: 'Hasta 45×32×29 cm · 7 kg',
        shipmentType: '2',
        weightKg: 7,
        lengthCm: 45,
        widthCm: 32,
        heightCm: 29,
        bultoFallback: 'caja_s',
      },
      {
        id: 'custom',
        label: 'Medidas personalizadas',
        note: 'Largo · Ancho · Alto · Peso',
        shipmentType: '2',
        weightKg: 1,
        lengthCm: 25,
        widthCm: 16,
        heightCm: 15,
        bultoFallback: 'caja_s',
      },
    ]);
  });

  it('regla de disponibilidad por courier: Olva sin Caja M, Shalom con las 4, resto sin tabla', () => {
    expect(courierBultos('olva')).toEqual(['sobre', 'caja_xs', 'caja_s']);
    expect(courierBultos('shalom')).toEqual(['sobre', 'caja_xs', 'caja_s', 'caja_m']);
    expect(courierBultos('recojo')).toEqual([]);
    expect(courierBultos('dhl')).toEqual([]);
  });

  it('la disponibilidad de Olva nace de la tabla de tarifas (fuente única, sin segunda lista)', () => {
    expect([...OLVA_BULTOS]).toEqual(Object.keys(OLVA_TARIFFS));
    expect([...courierBultos('shalom')]).toEqual(Object.keys(OLVA_TARIFFS).concat('caja_m'));
  });

  it('ningún paquete oficial de Olva cae en un bulto que Olva no sirve', () => {
    const disponibles = new Set<string>(courierBultos('olva'));
    expect(OLVA_PACKAGES.every((p) => disponibles.has(p.bultoFallback))).toBe(true);
  });
});
