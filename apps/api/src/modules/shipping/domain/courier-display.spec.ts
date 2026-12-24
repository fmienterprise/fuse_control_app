import { courierDisplayName, normalizeCarrier } from './courier-display';

describe('domain/courier-display — nombre de negocio del courier', () => {
  it('nombra cada courier como el equipo lo conoce', () => {
    expect(courierDisplayName('olva')).toBe('Olva Courier');
    expect(courierDisplayName('shalom')).toBe('Shalom Pro');
    expect(courierDisplayName('recojo')).toBe('Recojo en Tienda');
  });

  it('courier desconocido → guion honesto (nunca un nombre inventado)', () => {
    expect(courierDisplayName('dhl')).toBe('—');
    expect(courierDisplayName(undefined)).toBe('—');
    expect(courierDisplayName(null)).toBe('—');
  });

  it('normalizeCarrier solo acepta shalom u olva, sin importar mayúsculas/espacios', () => {
    expect(normalizeCarrier(' Shalom ')).toBe('shalom');
    expect(normalizeCarrier('OLVA')).toBe('olva');
    expect(normalizeCarrier('recojo')).toBeNull();
    expect(normalizeCarrier(undefined)).toBeNull();
  });
});
