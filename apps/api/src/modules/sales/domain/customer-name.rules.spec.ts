import {
  CUSTOMER_NAME_MISSING_ERROR,
  normalizeCustomerName,
  validateCustomerName,
} from './customer-name.rules';

describe('normalizeCustomerName / validateCustomerName (reglas de nombre del cliente)', () => {
  it('normaliza espacios exteriores e internos', () => {
    expect(normalizeCustomerName('  Ana   Lucía Torres  ')).toBe('Ana Lucía Torres');
    expect(normalizeCustomerName(undefined)).toBe('');
  });

  it('acepta nombres con al menos dos palabras o tres caracteres con letra', () => {
    expect(validateCustomerName('Juan Perez')).toBeNull();
    expect(validateCustomerName('Ana Lucía Torres')).toBeNull();
    expect(validateCustomerName('Ana')).toBeNull();
  });

  it.each([
    ['vacío', ''],
    ['solo dígitos', '12345'],
    ['sin letras', '!!!'],
    ['una palabra corta', 'Ab'],
  ])('rechaza %s con el mensaje exacto del contrato', (_case, value) => {
    expect(validateCustomerName(value)).toBe(CUSTOMER_NAME_MISSING_ERROR);
    expect(CUSTOMER_NAME_MISSING_ERROR).toBe(
      'CLIENT_NAME_MISSING: Ingresa los nombres y apellidos del cliente (mínimo 3 caracteres).',
    );
  });
});
