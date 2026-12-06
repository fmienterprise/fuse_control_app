import { BsaleCatalogDiscoveryService } from './bsale-catalog-discovery.service';
import { BsaleHttpClient } from '../../../shared/adapters/bsale/bsale-erp.adapter';

/**
 * Catálogo vivo desde la instancia configurada + persistencia en
 * variant_mappings (la capa de equivalencias existente):
 * ids obsoletos se corrigen por SKU; SKUs ausentes → REVIEW_REQUIRED.
 */

const PRODUCTS = [
  { id: 100, name: 'ENVIO LIMA', stockControl: 0, state: 0 },
  { id: 101, name: 'ENVIO PROVINCIA', stockControl: 0, state: 0 },
  { id: 200, name: 'HOODIE BLACKROOT BURGUNDY', stockControl: 1, state: 0 },
];

const VARIANTS = [
  { id: 453, code: 'ENV-LIMA', description: '', state: 0, product: { id: 100, href: 'x' } },
  { id: 454, code: 'ENV-PROV', description: '', state: 0, product: { id: 101, href: 'x' } },
  { id: 146419, code: '78735301722510', description: 'L', state: 0, product: { id: 200, href: 'x' } },
  { id: 999999, code: 'SKU-INACTIVO', description: 'M', state: 1, product: { id: 200, href: 'x' } },
];

function makePrisma(rows: any[]) {
  return {
    variantMapping: {
      findMany: jest.fn(async () => rows),
      update: jest.fn(async () => ({})),
    },
  } as any;
}

function makeHttp(): jest.Mocked<BsaleHttpClient> {
  return {
    get: jest.fn(async (path: string) => {
      const [base, query = ''] = path.split('?');
      const items = base === '/products.json' ? PRODUCTS : base === '/variants.json' ? VARIANTS : [];
      const params = new URLSearchParams(query);
      const offset = Number(params.get('offset') || 0);
      const limit = Number(params.get('limit') || 50);
      const page = items.slice(offset, offset + limit);
      return { count: items.length, items: page };
    }),
    post: jest.fn(),
  } as any;
}

describe('BsaleCatalogDiscoveryService (catálogo vivo de la instancia)', () => {
  it('lee products/variants paginados y persiste la corrección de ids obsoletos por SKU', async () => {
    const prisma = makePrisma([
      {
        id: 'row-1',
        bsaleSku: '78735301722510',
        bsaleVariantId: 1519, // id obsoleto (otra instancia)
        bsaleProductId: 696,
        matchStatus: 'MATCH_CONFIRMADO',
      },
    ]);
    const service = new BsaleCatalogDiscoveryService(prisma, makeHttp());

    const summary = await service.refreshVariantMappings();

    expect(summary.scanned).toBe(1);
    expect(summary.updated).toBe(1);
    expect(prisma.variantMapping.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'row-1' },
        data: expect.objectContaining({ bsaleVariantId: 146419, bsaleProductId: 200 }),
      }),
    );
  });

  it('marca REVIEW_REQUIRED los SKUs que la instancia NO tiene (nunca inventa ids)', async () => {
    const prisma = makePrisma([
      { id: 'row-2', bsaleSku: 'SKU-QUE-NO-EXISTE', bsaleVariantId: 42, bsaleProductId: 7, matchStatus: 'MATCH_CONFIRMADO' },
      { id: 'row-3', bsaleSku: 'SKU-INACTIVO', bsaleVariantId: 999999, bsaleProductId: 7, matchStatus: 'MATCH_CONFIRMADO' },
    ]);
    const service = new BsaleCatalogDiscoveryService(prisma, makeHttp());

    const summary = await service.refreshVariantMappings();

    // La variante inactiva tampoco es vendible: cuenta como ausente.
    expect(summary.unknownSku).toBe(2);
    expect(summary.unknownSkus).toEqual(expect.arrayContaining(['SKU-QUE-NO-EXISTE', 'SKU-INACTIVO']));
    expect(prisma.variantMapping.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'row-2' },
        data: { matchStatus: 'REVIEW_REQUIRED' },
      }),
    );
  });

  it('descubre el flete por NOMBRE de producto (ENVIO LIMA / ENVIO PROVINCIA)', async () => {
    const prisma = makePrisma([]);
    const service = new BsaleCatalogDiscoveryService(prisma, makeHttp());

    await expect(service.resolveShippingServiceVariant('LIMA')).resolves.toBe(453);
    await expect(service.resolveShippingServiceVariant('PROVINCIA')).resolves.toBe(454);
  });

  it('si el flete no existe de forma unívoca devuelve undefined (fallback al id del pedido)', async () => {
    const http = makeHttp();
    http.get = jest.fn(async (path: string) => {
      if (path.startsWith('/products.json')) return { count: 0, items: [] };
      if (path.startsWith('/variants.json')) return { count: 0, items: [] };
      throw new Error('unexpected');
    }) as any;
    const service = new BsaleCatalogDiscoveryService(makePrisma([]), http);

    await expect(service.resolveShippingServiceVariant('LIMA')).resolves.toBeUndefined();
  });

  it('throttla el refresco: dos llamadas seguidas hacen UNA sola tanda de lecturas', async () => {
    const prisma = makePrisma([]);
    const http = makeHttp();
    const service = new BsaleCatalogDiscoveryService(prisma, http);

    await service.refreshVariantMappings();
    const callsAfterFirst = (http.get as jest.Mock).mock.calls.length;
    await service.refreshVariantMappings();

    expect((http.get as jest.Mock).mock.calls.length).toBe(callsAfterFirst);
  });

  it('propaga errores de BSale (fase 0 puede abortar con honestidad)', async () => {
    const http = makeHttp();
    http.get = jest.fn(async () => {
      throw new Error('BSALE_HTTP_ERROR: 401 Unauthorized | auth');
    }) as any;
    const service = new BsaleCatalogDiscoveryService(makePrisma([]), http);

    await expect(service.refreshVariantMappings()).rejects.toThrow('BSALE_HTTP_ERROR: 401');
  });
});
