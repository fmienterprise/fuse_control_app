import { shalomClaveFormatError, shalomPinRuleError } from './shalom-clave';

describe('domain/shalom-clave — clave manual Shalom (T29 / S25)', () => {
  it('formato: exactamente 4 dígitos numéricos', () => {
    expect(shalomClaveFormatError('4827')).toBeNull();
    expect(shalomClaveFormatError('')).toBe(
      'SHALOM_CLAVE_INVALID: la clave Shalom debe tener exactamente 4 dígitos numéricos.',
    );
    expect(shalomClaveFormatError('123')).toBe(
      'SHALOM_CLAVE_INVALID: la clave Shalom debe tener exactamente 4 dígitos numéricos.',
    );
    expect(shalomClaveFormatError('12345')).toBe(
      'SHALOM_CLAVE_INVALID: la clave Shalom debe tener exactamente 4 dígitos numéricos.',
    );
    expect(shalomClaveFormatError('abcd')).toBe(
      'SHALOM_CLAVE_INVALID: la clave Shalom debe tener exactamente 4 dígitos numéricos.',
    );
  });

  it('regla real de Shalom: no todos iguales, no consecutivos, no año 1900-2100', () => {
    expect(shalomPinRuleError('4827')).toBeNull();
    expect(shalomPinRuleError('0000')).toContain('SHALOM_CLAVE_INVALID');
    expect(shalomPinRuleError('1234')).toContain('SHALOM_CLAVE_INVALID');
    expect(shalomPinRuleError('4321')).toContain('SHALOM_CLAVE_INVALID');
    expect(shalomPinRuleError('1999')).toContain('SHALOM_CLAVE_INVALID');
    expect(shalomPinRuleError('1999')).toBe(
      'SHALOM_CLAVE_INVALID: la clave «1999» no cumple la regla de Shalom (4 dígitos, no todos iguales, no consecutivos, no año 1900-2100).',
    );
  });
});
