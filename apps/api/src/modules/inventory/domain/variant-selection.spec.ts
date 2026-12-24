import {
  findHistoryMapping,
  selectResolutionMapping,
  SelectableMapping,
} from './variant-selection';

const mapping = (
  overrides: Partial<SelectableMapping> & { shopifyVariantId: string },
): SelectableMapping => ({
  bsaleSku: null,
  shopifySku: null,
  bsaleVariantId: 0,
  size: null,
  ...overrides,
});

describe('findHistoryMapping — selección de variante para GET history (dominio)', () => {
  it('empareja por SKU normalizado (mayúsculas y guiones ignorados)', () => {
    const candidates = [
      mapping({ shopifyVariantId: '454102231', bsaleSku: 'BCK-BURG-S', bsaleVariantId: 146417 }),
    ];
    expect(
      findHistoryMapping(candidates, {
        sku: 'bck burg s',
        variantId: '',
        numericVariantId: null,
      }),
    ).toBe(candidates[0]);
  });

  it('empareja por shopifySku cuando el bsaleSku no coincide', () => {
    const candidates = [
      mapping({ shopifyVariantId: '454102231', bsaleSku: 'OTRO', shopifySku: 'SKU-X' }),
    ];
    expect(
      findHistoryMapping(candidates, { sku: 'SKU-X', variantId: '', numericVariantId: null }),
    ).toBe(candidates[0]);
  });

  it('empareja por variantId de Shopify limpio (sin prefijo gid://)', () => {
    const candidates = [mapping({ shopifyVariantId: '4541', bsaleSku: 'OTRO' })];
    expect(
      findHistoryMapping(candidates, {
        sku: '',
        variantId: 'gid://shopify/ProductVariant/4541',
        numericVariantId: null,
      }),
    ).toBe(candidates[0]);
  });

  it('empareja por bsaleVariantId numérico cuando el id crudo no existe en la fila', () => {
    const candidates = [mapping({ shopifyVariantId: '4541', bsaleVariantId: 146417 })];
    expect(
      findHistoryMapping(candidates, {
        sku: '',
        variantId: '999999999999',
        numericVariantId: 146417,
      }),
    ).toBe(candidates[0]);
  });

  it('retorna la primera coincidencia en el orden de los candidatos', () => {
    const candidates = [
      mapping({ shopifyVariantId: 'a', bsaleSku: 'SKU-1' }),
      mapping({ shopifyVariantId: 'b', bsaleSku: 'SKU-1' }),
    ];
    expect(
      findHistoryMapping(candidates, { sku: 'SKU-1', variantId: '', numericVariantId: null }),
    ).toBe(candidates[0]);
  });

  it('retorna undefined cuando ningún candidato coincide', () => {
    const candidates = [mapping({ shopifyVariantId: '4541', bsaleSku: 'SKU-1' })];
    expect(
      findHistoryMapping(candidates, {
        sku: 'NO-EXISTE',
        variantId: '',
        numericVariantId: null,
      }),
    ).toBeUndefined();
  });
});

describe('selectResolutionMapping — cascada de selección para ajustes/publicación (dominio)', () => {
  it('prefiere el candidato que cumple identificador Y talla exacta', () => {
    const candidates = [
      mapping({ shopifyVariantId: 'm', bsaleSku: 'BCK-BURG-M', size: 'M' }),
      mapping({ shopifyVariantId: 'l', bsaleSku: 'BCK-BURG-L', size: 'L' }),
    ];
    expect(
      selectResolutionMapping(candidates, {
        sku: 'BCK-BURG-L',
        variantId: '',
        sizeLabel: 'L',
        numericVariantId: null,
      }),
    ).toBe(candidates[1]);
  });

  it('cae al identificador exacto cuando la talla no coincide con ningún candidato', () => {
    const candidates = [
      mapping({ shopifyVariantId: 'm', bsaleSku: 'BCK-BURG-M', size: 'M' }),
      mapping({ shopifyVariantId: 'l', bsaleSku: 'BCK-BURG-L', size: 'L' }),
    ];
    expect(
      selectResolutionMapping(candidates, {
        sku: 'BCK-BURG-M',
        variantId: '',
        sizeLabel: 'XL',
        numericVariantId: null,
      }),
    ).toBe(candidates[0]);
  });

  it('usa el prefijo del SKU con talla cuando el SKU crudo es un prefijo (SKU base + talla)', () => {
    const candidates = [mapping({ shopifyVariantId: 's', bsaleSku: 'BCK-BURG-S', size: 'S' })];
    expect(
      selectResolutionMapping(candidates, {
        sku: 'BCK-BURG',
        variantId: '',
        sizeLabel: 'S',
        numericVariantId: null,
      }),
    ).toBe(candidates[0]);
  });

  it('cae solo por talla cuando no hay SKU ni variante', () => {
    const candidates = [
      mapping({ shopifyVariantId: 'm', size: 'M' }),
      mapping({ shopifyVariantId: 's', size: 'S' }),
    ];
    expect(
      selectResolutionMapping(candidates, {
        sku: '',
        variantId: '',
        sizeLabel: 'S',
        numericVariantId: null,
      }),
    ).toBe(candidates[1]);
  });

  it('empareja por bsaleVariantId numérico cuando el id crudo no existe en la fila', () => {
    const candidates = [mapping({ shopifyVariantId: '4541', bsaleVariantId: 146417 })];
    expect(
      selectResolutionMapping(candidates, {
        sku: '',
        variantId: '146417',
        sizeLabel: '',
        numericVariantId: 146417,
      }),
    ).toBe(candidates[0]);
  });

  it('retorna el primer candidato cuando hay filas pero ninguna coincide (comportamiento heredado)', () => {
    const candidates = [
      mapping({ shopifyVariantId: 'a', bsaleSku: 'SKU-1' }),
      mapping({ shopifyVariantId: 'b', bsaleSku: 'SKU-2' }),
    ];
    expect(
      selectResolutionMapping(candidates, {
        sku: 'NO-EXISTE',
        variantId: '',
        sizeLabel: '',
        numericVariantId: null,
      }),
    ).toBe(candidates[0]);
  });

  it('retorna undefined sin candidatos (el caso de uso lanza VARIANT_NOT_FOUND)', () => {
    expect(
      selectResolutionMapping([], {
        sku: 'SKU-1',
        variantId: '',
        sizeLabel: '',
        numericVariantId: null,
      }),
    ).toBeUndefined();
  });
});
