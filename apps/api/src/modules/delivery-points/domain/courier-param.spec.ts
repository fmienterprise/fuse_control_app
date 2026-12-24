import {
  InvalidCourierParamError,
  normalizeCourierParam,
} from './courier-param';

describe('P1 — regla de negocio del parámetro courier', () => {
  it('acepta los couriers válidos y devuelve el valor normalizado', () => {
    expect(normalizeCourierParam('shalom')).toBe('shalom');
    expect(normalizeCourierParam('olva')).toBe('olva');
  });

  it('normaliza espacios y mayúsculas (trim + toLowerCase)', () => {
    expect(normalizeCourierParam(' Shalom ')).toBe('shalom');
    expect(normalizeCourierParam('OLVA')).toBe('olva');
    expect(normalizeCourierParam('  ShAlOm  ')).toBe('shalom');
  });

  it('rechaza un courier inválido con el mensaje exacto del contrato público', () => {
    expect(() => normalizeCourierParam('dhl')).toThrow(InvalidCourierParamError);
    expect(() => normalizeCourierParam('dhl')).toThrow(
      'Parámetro courier inválido: "dhl". Valores aceptados: shalom, olva.',
    );
    // El mensaje cita el valor CRUDO tal cual llegó (sin normalizar).
    expect(() => normalizeCourierParam('  dhl  ')).toThrow(
      'Parámetro courier inválido: "  dhl  ". Valores aceptados: shalom, olva.',
    );
    expect(() => normalizeCourierParam('Shalom Express')).toThrow(
      InvalidCourierParamError,
    );
  });

  it('un error de courier es un Error de dominio (sin dependencias de framework)', () => {
    let caught: unknown;
    try {
      normalizeCourierParam('dhl');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(InvalidCourierParamError);
    expect(caught).toBeInstanceOf(Error);
    expect((caught as InvalidCourierParamError).name).toBe(
      'InvalidCourierParamError',
    );
  });

  it('parámetro ausente o vacío significa "ambos couriers" (valor vacío, sin error)', () => {
    expect(normalizeCourierParam(undefined)).toBe('');
    expect(normalizeCourierParam(null)).toBe('');
    expect(normalizeCourierParam('')).toBe('');
    expect(normalizeCourierParam('   ')).toBe('');
    expect(normalizeCourierParam(' \t ')).toBe('');
  });
});
