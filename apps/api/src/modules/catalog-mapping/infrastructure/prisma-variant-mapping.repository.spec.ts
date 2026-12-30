import { PrismaVariantMappingRepository } from './prisma-variant-mapping.repository';

function makePrisma() {
  return {
    variantMapping: { findMany: jest.fn().mockResolvedValue([]) },
  } as any;
}

/**
 * B5 (T58) — `findAll` era `variantMapping.findMany()` SIN where ni take:
 * cargaba la tabla completa en memoria. Ahora corre con una ventana acotada
 * y orden determinista (mismo patrón documentado que T41/R2.23 en el listado
 * de pedidos). TRADEOFF: con más de 1000 mapeos, `SyncCatalogUseCase` (único
 * consumidor de `findAll`) reconcilia sólo la ventana alfabética.
 */
describe('PrismaVariantMappingRepository — B5 (T58): findAll acotado', () => {
  it('findAll: findMany con take acotado y orderBy determinista (nunca sin límite)', async () => {
    const prisma = makePrisma();

    await new PrismaVariantMappingRepository(prisma).findAll();

    expect(prisma.variantMapping.findMany).toHaveBeenCalledTimes(1);
    const args = prisma.variantMapping.findMany.mock.calls[0][0];
    expect(args).toBeDefined();
    expect(typeof args.take).toBe('number');
    expect(args.take).toBeGreaterThan(0);
    expect(args.take).toBeLessThanOrEqual(1000);
    expect(args.orderBy).toEqual({ productName: 'asc' });
  });

  it('findAll: sigue devolviendo las filas recibidas con matchStatus tipado (comportamiento previo)', async () => {
    const prisma = makePrisma();
    prisma.variantMapping.findMany.mockResolvedValue([
      {
        id: 'map-1',
        shopifyVariantId: 'v1',
        productName: 'Hoodie A',
        matchStatus: 'MATCH_CONFIRMADO',
      },
    ]);

    const rows = await new PrismaVariantMappingRepository(prisma).findAll();

    expect(rows).toEqual([
      {
        id: 'map-1',
        shopifyVariantId: 'v1',
        productName: 'Hoodie A',
        matchStatus: 'MATCH_CONFIRMADO',
      },
    ]);
  });
});
