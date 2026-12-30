import { PrismaInventoryMappingRepository } from './prisma-inventory-mapping.repository';

function makePrisma() {
  return {
    variantMapping: { findMany: jest.fn().mockResolvedValue([]) },
  } as any;
}

/**
 * Las 4 queries de `variantMapping` que antes vivían en el controlador:
 * este adaptador debe reconstruir EXACTAMENTE el where/include/orderBy
 * originales para que el JSON de las rutas no cambie (contrato G-04).
 *
 * T58 (A): `searchSnapshots` y `searchPrices` suman una VENTANA acotada
 * (`take: 1000`) — la página de inventario pide el listado completo y
 * pagina/filtra en cliente; con la ventana la API nunca devuelve más de
 * 1000 filas. `findForHistory`/`findForResolution` (puntual por sku/id)
 * quedan intactos.
 */
describe('PrismaInventoryMappingRepository — queries exactas del contrato', () => {
  it('searchSnapshots: búsqueda libre por nombre/sku + include snapshot/sharedGroup + orden por nombre + ventana acotada', async () => {
    const prisma = makePrisma();
    const repo = new PrismaInventoryMappingRepository(prisma);

    await repo.searchSnapshots('Blackroot');

    expect(prisma.variantMapping.findMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { productName: { contains: 'Blackroot', mode: 'insensitive' } },
          { bsaleSku: { contains: 'Blackroot', mode: 'insensitive' } },
          { shopifySku: { contains: 'Blackroot', mode: 'insensitive' } },
        ],
      },
      include: { snapshot: true, sharedGroup: true },
      orderBy: { productName: 'asc' },
      take: 1000,
    });
  });

  it('searchSnapshots sin término: where undefined (nunca un OR vacío) + ventana acotada', async () => {
    const prisma = makePrisma();
    const repo = new PrismaInventoryMappingRepository(prisma);

    await repo.searchSnapshots(undefined);

    expect(prisma.variantMapping.findMany).toHaveBeenCalledWith({
      where: undefined,
      include: { snapshot: true, sharedGroup: true },
      orderBy: { productName: 'asc' },
      take: 1000,
    });
  });

  it('searchPrices: mismo where de búsqueda libre pero SIN include (solo lectura de precios) + ventana acotada', async () => {
    const prisma = makePrisma();
    const repo = new PrismaInventoryMappingRepository(prisma);

    await repo.searchPrices('hoodie');

    expect(prisma.variantMapping.findMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { productName: { contains: 'hoodie', mode: 'insensitive' } },
          { bsaleSku: { contains: 'hoodie', mode: 'insensitive' } },
          { shopifySku: { contains: 'hoodie', mode: 'insensitive' } },
        ],
      },
      orderBy: { productName: 'asc' },
      take: 1000,
    });
  });

  it('findForHistory: igualdad exacta de sku + id Shopify crudo y limpio + bsaleVariantId solo con id numérico', async () => {
    const prisma = makePrisma();
    const repo = new PrismaInventoryMappingRepository(prisma);

    await repo.findForHistory({
      sku: 'BCK-BURG-S',
      variantId: '454102231',
      numericVariantId: 146417,
    });

    expect(prisma.variantMapping.findMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { bsaleSku: { equals: 'BCK-BURG-S', mode: 'insensitive' } },
          { shopifySku: { equals: 'BCK-BURG-S', mode: 'insensitive' } },
          { shopifyVariantId: '454102231' },
          { shopifyVariantId: '454102231' },
          { bsaleVariantId: 146417 },
        ],
      },
      orderBy: { productName: 'asc' },
    });
  });

  it('findForHistory sin id numérico INT4: NUNCA agrega la cláusula bsaleVariantId al WHERE', async () => {
    const prisma = makePrisma();
    const repo = new PrismaInventoryMappingRepository(prisma);

    await repo.findForHistory({
      sku: '',
      variantId: '67917270876260',
      numericVariantId: null,
    });

    const orClauses = prisma.variantMapping.findMany.mock.calls[0][0].where.OR;
    expect(orClauses).toEqual([
      { shopifyVariantId: '67917270876260' },
      { shopifyVariantId: '67917270876260' },
    ]);
    expect(orClauses.some((c: Record<string, unknown>) => 'bsaleVariantId' in c)).toBe(false);
  });

  it('findForResolution: contains insensible a mayúsculas + include snapshot/sharedGroup', async () => {
    const prisma = makePrisma();
    const repo = new PrismaInventoryMappingRepository(prisma);

    await repo.findForResolution({
      sku: 'BCK-BURG-L',
      variantId: '',
      numericVariantId: null,
    });

    expect(prisma.variantMapping.findMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { bsaleSku: { contains: 'BCK-BURG-L', mode: 'insensitive' } },
          { shopifySku: { contains: 'BCK-BURG-L', mode: 'insensitive' } },
        ],
      },
      include: { snapshot: true, sharedGroup: true },
      orderBy: { productName: 'asc' },
    });
  });
});
