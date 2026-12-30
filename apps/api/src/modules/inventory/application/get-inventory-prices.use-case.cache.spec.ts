import { GetInventoryPricesUseCase } from './get-inventory-prices.use-case';
import { InventoryMappingReadPort, VariantMappingPriceRow } from './inventory.ports';
import { IErpPort } from '../../../shared/ports/erp.port';
import { IShopifyPort } from '../../../shared/ports/shopify.port';

/**
 * T57 (S1) — `GET /api/inventory/prices` ya NO dispara llamadas en vivo a
 * BSale + Shopify en CADA request: caché en memoria con TTL de 60 s +
 * single-flight (requests idénticas concurrentes comparten UNA promesa) y
 * memoria acotada (máx. 8 argument-sets, evictados por orden de inserción).
 *
 * Las respuestas degradadas (fuente caída → `ok:false`) TAMBIÉN se cachean:
 * si no, un BSale caído seguiría golpeándose en cada request (justo el
 * defecto que este cambio cierra). Los errores lanzados (p. ej. Prisma) jamás
 * se cachean: no envenenan la caché.
 */
const PRICES_TTL_MS = 60_000;
const PRICES_MAX_ENTRIES = 8;

const MAPPING: VariantMappingPriceRow = {
  shopifyVariantId: '454102231',
  shopifyProductId: '8552196931684',
  bsaleSku: 'BCK-BURG-S',
  shopifySku: 'BCK-BURG-S',
  bsaleVariantId: 146417,
  productName: 'Hoodie Blackroot Burgundy',
  size: 'S',
};

function buildUseCase(overrides: {
  searchPrices?: jest.Mock;
  erpPrices?: jest.Mock;
  shopifyPrices?: jest.Mock;
} = {}) {
  const mappings: jest.Mocked<InventoryMappingReadPort> = {
    searchSnapshots: jest.fn(),
    searchPrices: overrides.searchPrices ?? jest.fn().mockResolvedValue([MAPPING]),
    findForHistory: jest.fn(),
    findForResolution: jest.fn(),
  } as unknown as jest.Mocked<InventoryMappingReadPort>;

  const erpPort = {
    fetchVariantPrices:
      overrides.erpPrices ??
      jest.fn().mockResolvedValue([
        {
          variantId: 146417,
          productId: 200,
          productName: 'Hoodie Blackroot Burgundy',
          sku: 'BCK-BURG-S',
          description: 'S',
          price: 89,
          netPrice: 75.42,
        },
      ]),
  } as unknown as IErpPort;

  const shopifyPort = {
    fetchVariantPrices:
      overrides.shopifyPrices ??
      jest
        .fn()
        .mockResolvedValue([{ variantId: '454102231', sku: 'BCK-BURG-S', price: 89, compareAtPrice: null }]),
  } as unknown as IShopifyPort;

  const useCase = new GetInventoryPricesUseCase(mappings, erpPort, shopifyPort);
  return {
    useCase,
    mappings,
    erp: erpPort.fetchVariantPrices as jest.Mock,
    shopify: shopifyPort.fetchVariantPrices as jest.Mock,
  };
}

describe('GetInventoryPricesUseCase — T57: caché 60 s + single-flight', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('dos requests idénticas CONCURRENTES golpean los puertos externos UNA sola vez (single-flight)', async () => {
    const { useCase, mappings, erp, shopify } = buildUseCase();

    const [first, second] = await Promise.all([
      useCase.execute('hoodie'),
      useCase.execute('hoodie'),
    ]);

    expect(erp).toHaveBeenCalledTimes(1);
    expect(shopify).toHaveBeenCalledTimes(1);
    expect(mappings.searchPrices).toHaveBeenCalledTimes(1);
    expect(first).toEqual(second);
    expect(first.ok).toBe(true);
    expect(first.items[0]).toMatchObject({ sku: 'BCK-BURG-S', parity: { aligned: true, difference: 0 } });
  });

  it('una segunda request idéntica DENTRO del TTL de 60 s reutiliza la caché (cero llamadas)', async () => {
    const { useCase, mappings, erp, shopify } = buildUseCase();

    await useCase.execute(undefined);
    const second = await useCase.execute(undefined);

    expect(erp).toHaveBeenCalledTimes(1);
    expect(shopify).toHaveBeenCalledTimes(1);
    expect(mappings.searchPrices).toHaveBeenCalledTimes(1);
    expect(second.total).toBe(1);
  });

  it('argument-sets distintos se cachean por separado (cada uno una sola llamada)', async () => {
    const { useCase, erp } = buildUseCase();

    await useCase.execute('hoodie');
    await useCase.execute('pantalon');
    await useCase.execute('hoodie');

    expect(erp).toHaveBeenCalledTimes(2);
  });

  it('al vencer los 60 s vuelve a consultar los puertos externos', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-30T10:00:00.000Z'));
    const { useCase, erp, shopify } = buildUseCase();

    await useCase.execute('');
    expect(erp).toHaveBeenCalledTimes(1);

    jest.setSystemTime(new Date('2026-12-30T10:00:59.000Z'));
    await useCase.execute('');
    expect(erp).toHaveBeenCalledTimes(1);
    expect(shopify).toHaveBeenCalledTimes(1);

    jest.setSystemTime(new Date('2026-12-30T10:01:01.000Z'));
    await useCase.execute('');
    expect(erp).toHaveBeenCalledTimes(2);
    expect(shopify).toHaveBeenCalledTimes(2);
  });

  it('un error de lectura NO envenena la caché: el siguiente intento vuelve a consultar', async () => {
    const searchPrices = jest
      .fn()
      .mockRejectedValueOnce(new Error('DB_DOWN: prisma caído'))
      .mockResolvedValue([MAPPING]);
    const { useCase, erp, mappings } = buildUseCase({ searchPrices });

    await expect(useCase.execute('hoodie')).rejects.toThrow('DB_DOWN: prisma caído');
    expect(erp).toHaveBeenCalledTimes(0);

    const recovered = await useCase.execute('hoodie');

    expect(recovered.ok).toBe(true);
    expect(mappings.searchPrices).toHaveBeenCalledTimes(2);
    expect(erp).toHaveBeenCalledTimes(1);
  });

  it('la memoria queda acotada: se conservan máximo 8 argument-sets (el más antiguo se evicta)', async () => {
    const { useCase, erp } = buildUseCase();

    for (let i = 1; i <= PRICES_MAX_ENTRIES + 1; i += 1) {
      await useCase.execute(`sku-${i}`);
    }
    expect(erp).toHaveBeenCalledTimes(PRICES_MAX_ENTRIES + 1);

    // `sku-1` fue evictada → vuelve a consultar.
    await useCase.execute('sku-1');
    expect(erp).toHaveBeenCalledTimes(PRICES_MAX_ENTRIES + 2);

    // `sku-8` (la más reciente del primer lote) sigue cacheada.
    await useCase.execute(`sku-${PRICES_MAX_ENTRIES}`);
    expect(erp).toHaveBeenCalledTimes(PRICES_MAX_ENTRIES + 2);
  });
});
