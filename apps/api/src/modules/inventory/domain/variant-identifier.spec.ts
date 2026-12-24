import { PG_INT4_MAX, parseBsaleInt4Id, cleanShopifyVariantId } from './variant-identifier';

describe('parseBsaleInt4Id — IDs enteros de BSale acotados a INT4 de Postgres', () => {
  it('acepta dígitos dentro del rango INT4 positivo', () => {
    expect(parseBsaleInt4Id('146417')).toBe(146417);
    expect(parseBsaleInt4Id('1')).toBe(1);
    expect(parseBsaleInt4Id(String(PG_INT4_MAX))).toBe(PG_INT4_MAX);
  });

  it('rechaza vacío, no numérico, cero y negativos (retorna null, nunca NaN)', () => {
    expect(parseBsaleInt4Id('')).toBeNull();
    expect(parseBsaleInt4Id(undefined as unknown as string)).toBeNull();
    expect(parseBsaleInt4Id('abc')).toBeNull();
    expect(parseBsaleInt4Id('-5')).toBeNull();
    expect(parseBsaleInt4Id('1.5')).toBeNull();
    expect(parseBsaleInt4Id('0')).toBeNull();
  });

  it('rechaza IDs Shopify de 64 bits que exceden INT4 (no deben viajar al WHERE de bsaleVariantId)', () => {
    expect(parseBsaleInt4Id('67917270876260')).toBeNull();
    expect(parseBsaleInt4Id(String(PG_INT4_MAX + 1))).toBeNull();
  });

  it('rechaza enteros fuera del rango seguro de Number', () => {
    expect(parseBsaleInt4Id('99999999999999999999')).toBeNull();
  });
});

describe('cleanShopifyVariantId — normalización del ID de variante de Shopify', () => {
  it('elimina el prefijo gid://shopify/ProductVariant/', () => {
    expect(cleanShopifyVariantId('gid://shopify/ProductVariant/454102231')).toBe('454102231');
  });

  it('conserva el ID ya limpio', () => {
    expect(cleanShopifyVariantId('454102231')).toBe('454102231');
  });

  it('recorta espacios antes de evaluar el prefijo', () => {
    expect(cleanShopifyVariantId('  gid://shopify/ProductVariant/454  ')).toBe('454');
    expect(cleanShopifyVariantId('  454  ')).toBe('454');
  });

  it('retorna string vacío para null/undefined (nunca "null" ni "undefined")', () => {
    expect(cleanShopifyVariantId(null)).toBe('');
    expect(cleanShopifyVariantId(undefined)).toBe('');
  });
});
