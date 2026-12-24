import { MatchStatus } from '@fuse/shared-types';
import { GetMappingReportUseCase } from './get-mapping-report.use-case';
import {
  VariantMappingRecord,
  VariantMappingRepositoryPort,
} from './ports/variant-mapping.port';

describe('GetMappingReportUseCase — reporte CSV de homologación (GET /catalog-mappings/report)', () => {
  let repository: jest.Mocked<VariantMappingRepositoryPort>;
  let useCase: GetMappingReportUseCase;

  const ROWS: VariantMappingRecord[] = [
    {
      id: 'r-1',
      productName: 'Hoodie Blackroot Burgundy',
      size: 'S',
      bsaleProductId: 200,
      bsaleVariantId: 146417,
      bsaleSku: '78735298820682',
      shopifySku: '78735298820682',
      matchStatus: MatchStatus.MATCH_CONFIRMADO,
      shopifyVariantId: '49085207412836',
    },
    {
      id: 'r-2',
      productName: 'Hoodie Blackroot Burgundy',
      size: 'M',
      bsaleProductId: 200,
      bsaleVariantId: 146418,
      bsaleSku: '78735298820683',
      shopifySku: '78735298820683',
      matchStatus: MatchStatus.AUTO_SKU,
      shopifyVariantId: '49085207412837',
    },
    {
      id: 'r-3',
      productName: 'Pant Baggy Ghotwood Ash',
      size: 'L',
      bsaleProductId: 702,
      bsaleVariantId: 1540,
      bsaleSku: '787879154002',
      shopifySku: null,
      matchStatus: MatchStatus.REVIEW_REQUIRED,
      shopifyVariantId: '67917189054565',
    },
  ];

  beforeEach(() => {
    repository = {
      findManyByFilter: jest.fn().mockResolvedValue([]),
      countMetrics: jest.fn().mockResolvedValue({ total: 0, confirmed: 0, autoSku: 0, reviewReq: 0, missingSku: 0 }),
      findAllOrderedByProductName: jest.fn().mockResolvedValue(ROWS),
      findAll: jest.fn().mockResolvedValue([]),
      upsertByShopifyVariantId: jest.fn().mockResolvedValue(undefined),
    };
    useCase = new GetMappingReportUseCase(repository);
  });

  it('arma el CSV UTF-8 con BOM, bloque Resumen y columnas acordadas', async () => {
    const { csv, filename } = await useCase.execute();

    expect(repository.findAllOrderedByProductName).toHaveBeenCalledTimes(1);

    // UTF-8 BOM al inicio y cierre con salto de línea
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv.endsWith('\n')).toBe(true);

    // Bloque Resumen con conteos exactos (2 homologadas al 100 %, 1 faltante/discrepancia)
    expect(csv).toContain('Resumen,Conteo');
    expect(csv).toContain('Variantes homologadas al 100 %,2');
    expect(csv).toContain('Variantes con código faltante o con discrepancia,1');

    // Línea en blanco y bloque detalle con las columnas acordadas
    expect(csv).toContain(
      '\n\nProducto,Talla,Código BSale,Código web,Estado,Variante web (id)\n',
    );
    expect(csv).toContain(
      'Hoodie Blackroot Burgundy,S,78735298820682,78735298820682,Homologada,49085207412836',
    );
    expect(csv).toContain(
      'Hoodie Blackroot Burgundy,M,78735298820683,78735298820683,Emparejada por SKU,49085207412837',
    );
    expect(csv).toContain(
      'Pant Baggy Ghotwood Ash,L,787879154002,,Sin código en la web,67917189054565',
    );

    expect(filename).toMatch(/^homologacion-sku-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  it('escapa comillas, comas y saltos de línea de las celdas', async () => {
    repository.findAllOrderedByProductName.mockResolvedValue([
      {
        id: 'r-4',
        productName: 'Pack, "Edición" especial',
        size: 'S',
        bsaleProductId: 1,
        bsaleVariantId: 1,
        bsaleSku: 'X1',
        shopifySku: 'X1',
        matchStatus: MatchStatus.MATCH_CONFIRMADO,
        shopifyVariantId: 'v-4',
      },
    ]);

    const { csv } = await useCase.execute();

    expect(csv).toContain('"Pack, ""Edición"" especial",S,X1,X1,Homologada,v-4');
  });

  it('propaga el error del repositorio sin ocultarlo', async () => {
    repository.findAllOrderedByProductName.mockRejectedValue(new Error('DB_DOWN: reporte'));

    await expect(useCase.execute()).rejects.toThrow('DB_DOWN: reporte');
  });
});
