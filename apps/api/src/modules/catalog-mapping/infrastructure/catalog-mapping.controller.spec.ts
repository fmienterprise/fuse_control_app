import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@fuse/shared-types';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/infrastructure/guards/roles.guard';
import { ROLES_KEY } from '../../auth/infrastructure/decorators/roles.decorator';
import { CatalogMappingController } from './catalog-mapping.controller';
import { PrismaVariantMappingRepository } from './prisma-variant-mapping.repository';
import { ListMappingsUseCase } from '../application/list-mappings.use-case';
import { GetMappingReportUseCase } from '../application/get-mapping-report.use-case';
import { SyncCatalogUseCase } from '../application/sync-catalog.use-case';
import {
  BsaleCatalogDiscoveryPort,
  ShopifyCatalogDiscoveryPort,
} from '../application/ports/catalog-discovery.port';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { MatchStatus } from '@fuse/shared-types';

describe('CatalogMappingController (Homologación real de SKUs sin drop simulado)', () => {
  let controller: CatalogMappingController;
  let mockPrisma: {
    variantMapping: {
      findMany: jest.Mock;
      count: jest.Mock;
      upsert: jest.Mock;
      delete: jest.Mock;
      deleteMany: jest.Mock;
    };
  };
  let mockBsaleDiscovery: jest.Mocked<BsaleCatalogDiscoveryPort>;
  let mockShopifyDiscovery: jest.Mocked<ShopifyCatalogDiscoveryPort>;

  const verifiedAtFixed = new Date('2026-11-10T14:30:00.000Z');

  beforeEach(() => {
    mockPrisma = {
      variantMapping: {
        findMany: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
        upsert: jest.fn(async ({ create, update }) => ({ ...create, ...update })),
        delete: jest.fn(),
        deleteMany: jest.fn(),
      },
    };

    mockBsaleDiscovery = {
      fetchActiveVariants: jest.fn(),
    };

    mockShopifyDiscovery = {
      fetchCatalogVariants: jest.fn(),
    };

    // El controlador es fino: la persistencia entra por el adaptador Prisma y
    // la orquestación por los casos de uso (G-04 / G-01).
    const repository = new PrismaVariantMappingRepository(mockPrisma as unknown as PrismaService);
    controller = new CatalogMappingController(
      new ListMappingsUseCase(repository),
      new GetMappingReportUseCase(repository),
      new SyncCatalogUseCase(repository, mockShopifyDiscovery, mockBsaleDiscovery),
    );
  });

  describe('POST /api/catalog-mappings/sync-catalog', () => {
    it('lee el catálogo real de Shopify y de BSale (force) antes de resolver', async () => {
      mockPrisma.variantMapping.findMany.mockResolvedValue([]);
      mockShopifyDiscovery.fetchCatalogVariants.mockResolvedValue([]);
      mockBsaleDiscovery.fetchActiveVariants.mockResolvedValue([]);

      const response = await controller.syncCatalog();

      expect(mockShopifyDiscovery.fetchCatalogVariants).toHaveBeenCalledTimes(1);
      expect(mockBsaleDiscovery.fetchActiveVariants).toHaveBeenCalledWith(true);
      expect(response.syncedCount).toBe(0);
      expect(response.orphans).toEqual([]);
    });

    it('produce AUTO_SKU, MATCH_CONFIRMADO (conservando verifiedAt) y REVIEW_REQUIRED según las reglas', async () => {
      // Filas existentes en DB: una ya verificada (MATCH_CONFIRMADO) y una con SKU desactualizado
      mockPrisma.variantMapping.findMany.mockResolvedValue([
        {
          id: 'row-verified-1',
          shopifyVariantId: '49085196468324',
          shopifyProductId: '8552196931684',
          shopifySku: '78787913533550',
          bsaleProductId: 701,
          bsaleVariantId: 1534,
          bsaleSku: '78787913533550',
          productName: 'REVERSIBLE JACKET TWOFACE BROWN HOUNDSTOOTH',
          size: 'S',
          imageUrl: 'https://cdn.shopify.com/jacket.jpg',
          matchStatus: MatchStatus.MATCH_CONFIRMADO,
          verifiedAt: verifiedAtFixed,
        },
        {
          id: 'row-missing-sku',
          shopifyVariantId: '67917189054564',
          shopifyProductId: '15462824116324',
          shopifySku: null,
          bsaleProductId: 702,
          bsaleVariantId: 1540,
          bsaleSku: '787879154001',
          productName: 'Pant Baggy Ghotwood Ash',
          size: 'M',
          imageUrl: null,
          matchStatus: MatchStatus.MATCH_CONFIRMADO,
          verifiedAt: verifiedAtFixed,
        },
      ]);

      // Catálogo real de Shopify:
      // 1) Variante ya verificada con SKU equivalente (con guiones/espacios -> normaliza igual)
      // 2) Variante nueva (nunca verificada) cuyo SKU coincide con BSale -> AUTO_SKU
      // 3) Variante con sku: null -> REVIEW_REQUIRED
      // 4) Variante con SKU distinto al de BSale -> REVIEW_REQUIRED
      mockShopifyDiscovery.fetchCatalogVariants.mockResolvedValue([
        {
          shopifyVariantId: '49085196468324',
          shopifyProductId: '8552196931684',
          shopifyInventoryItemId: '51228954722404',
          productTitle: 'REVERSIBLE JACKET TWOFACE BROWN HOUNDSTOOTH',
          title: 'S',
          sku: ' 7878-7913 533550 ',
          imageUrl: 'https://cdn.shopify.com/jacket.jpg',
        },
        {
          shopifyVariantId: '49085999111222',
          shopifyProductId: '8552199999999',
          productTitle: 'HOODIE BLACKROOT BURGUNDY',
          title: 'L',
          sku: '7873-5301722510',
          imageUrl: 'https://cdn.shopify.com/hoodie.jpg',
        },
        {
          shopifyVariantId: '67917189054564',
          shopifyProductId: '15462824116324',
          productTitle: 'Pant Baggy Ghotwood Ash',
          title: 'M',
          sku: null,
          imageUrl: null,
        },
        {
          shopifyVariantId: '67917189099999',
          shopifyProductId: '15462824116324',
          productTitle: 'Pant Baggy Ghotwood Ash',
          title: 'L',
          sku: 'SKU-SOLO-EN-WEB',
          imageUrl: null,
        },
      ]);

      // Catálogo real de BSale
      mockBsaleDiscovery.fetchActiveVariants.mockResolvedValue([
        {
          bsaleVariantId: 1534,
          bsaleProductId: 701,
          productName: 'REVERSIBLE JACKET TWOFACE BROWN HOUNDSTOOTH',
          code: '78787913533550',
          description: 'S',
        },
        {
          bsaleVariantId: 146419,
          bsaleProductId: 200,
          productName: 'HOODIE BLACKROOT BURGUNDY',
          code: '78735301722510',
          description: 'L',
        },
        {
          bsaleVariantId: 1540,
          bsaleProductId: 702,
          productName: 'Pant Baggy Ghotwood Ash',
          code: '787879154001',
          description: 'M',
        },
      ]);

      const response = await controller.syncCatalog();

      expect(response.confirmedCount).toBe(1);
      expect(response.autoSkuCount).toBe(1);
      expect(response.reviewRequiredCount).toBe(2);
      expect(response.orphans).toEqual([]);
      expect(mockPrisma.variantMapping.upsert).toHaveBeenCalledTimes(4);

      // 1) MATCH_CONFIRMADO conserva verifiedAt original
      expect(mockPrisma.variantMapping.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { shopifyVariantId: '49085196468324' },
          update: expect.objectContaining({
            matchStatus: MatchStatus.MATCH_CONFIRMADO,
            verifiedAt: verifiedAtFixed,
            bsaleVariantId: 1534,
            shopifyInventoryItemId: '51228954722404',
          }),
        }),
      );

      // 2) AUTO_SKU para variante nunca verificada con códigos iguales
      expect(mockPrisma.variantMapping.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { shopifyVariantId: '49085999111222' },
          create: expect.objectContaining({
            matchStatus: MatchStatus.AUTO_SKU,
            verifiedAt: null,
            bsaleVariantId: 146419,
            bsaleSku: '78735301722510',
          }),
        }),
      );

      // 3) REVIEW_REQUIRED para variante con SKU ausente en Shopify
      expect(mockPrisma.variantMapping.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { shopifyVariantId: '67917189054564' },
          update: expect.objectContaining({
            matchStatus: MatchStatus.REVIEW_REQUIRED,
            shopifySku: null,
            bsaleVariantId: 1540,
          }),
        }),
      );

      // 4) REVIEW_REQUIRED para variante con códigos distintos
      expect(mockPrisma.variantMapping.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { shopifyVariantId: '67917189099999' },
          update: expect.objectContaining({
            matchStatus: MatchStatus.REVIEW_REQUIRED,
            shopifySku: 'SKU-SOLO-EN-WEB',
          }),
        }),
      );
    });

    it('NO crea filas para variantes inexistentes en las fuentes reales y reporta orphans sin borrar datos', async () => {
      // Base de datos contiene una variante real y dos variantes ficticias del antiguo drop simulado
      mockPrisma.variantMapping.findMany.mockResolvedValue([
        {
          id: 'real-row-1',
          shopifyVariantId: '49085196468324',
          shopifyProductId: '8552196931684',
          shopifySku: '78787913533550',
          bsaleProductId: 701,
          bsaleVariantId: 1534,
          bsaleSku: '78787913533550',
          productName: 'REVERSIBLE JACKET TWOFACE BROWN HOUNDSTOOTH',
          size: 'S',
          matchStatus: MatchStatus.MATCH_CONFIRMADO,
          verifiedAt: verifiedAtFixed,
        },
        {
          id: 'fake-drop-1',
          shopifyVariantId: 'sh-drop-1556',
          shopifyProductId: '15462847152228',
          shopifySku: '787879155601',
          bsaleProductId: 709,
          bsaleVariantId: 1556,
          bsaleSku: '787879155601',
          productName: 'Long Sleeve Angelus',
          size: 'S',
          matchStatus: MatchStatus.AUTO_SKU,
          verifiedAt: verifiedAtFixed,
        },
        {
          id: 'fake-drop-2',
          shopifyVariantId: 'sh-drop-1553',
          shopifyProductId: '15462843940964',
          shopifySku: '787879155301',
          bsaleProductId: 708,
          bsaleVariantId: 1553,
          bsaleSku: '787879155301',
          productName: 'Long Sleeve Raglan Triple Skull',
          size: 'S',
          matchStatus: MatchStatus.AUTO_SKU,
          verifiedAt: verifiedAtFixed,
        },
      ]);

      // Shopify real solo devuelve la variante real
      mockShopifyDiscovery.fetchCatalogVariants.mockResolvedValue([
        {
          shopifyVariantId: '49085196468324',
          shopifyProductId: '8552196931684',
          productTitle: 'REVERSIBLE JACKET TWOFACE BROWN HOUNDSTOOTH',
          title: 'S',
          sku: '78787913533550',
          imageUrl: null,
        },
      ]);

      // BSale real solo devuelve la variante real (más otra en BSale que no existe en Shopify)
      mockBsaleDiscovery.fetchActiveVariants.mockResolvedValue([
        {
          bsaleVariantId: 1534,
          bsaleProductId: 701,
          productName: 'REVERSIBLE JACKET TWOFACE BROWN HOUNDSTOOTH',
          code: '78787913533550',
          description: 'S',
        },
        {
          bsaleVariantId: 9999,
          bsaleProductId: 888,
          productName: 'Producto Solo ERP',
          code: 'ERP-ONLY-9999',
          description: 'M',
        },
      ]);

      const response = await controller.syncCatalog();

      // Solo se hace upsert de la única variante presente en Shopify real
      expect(mockPrisma.variantMapping.upsert).toHaveBeenCalledTimes(1);
      expect(mockPrisma.variantMapping.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { shopifyVariantId: '49085196468324' },
        }),
      );

      // No se borra ninguna fila automáticamente
      expect(mockPrisma.variantMapping.delete).not.toHaveBeenCalled();
      expect(mockPrisma.variantMapping.deleteMany).not.toHaveBeenCalled();

      // Las filas ficticias/huérfanas se reportan en orphans con sus ids y producto
      expect(response.orphans).toHaveLength(2);
      expect(response.orphans).toEqual([
        expect.objectContaining({
          id: 'fake-drop-1',
          shopifyVariantId: 'sh-drop-1556',
          bsaleProductId: 709,
          bsaleVariantId: 1556,
          productName: 'Long Sleeve Angelus',
        }),
        expect.objectContaining({
          id: 'fake-drop-2',
          shopifyVariantId: 'sh-drop-1553',
          bsaleProductId: 708,
          bsaleVariantId: 1553,
          productName: 'Long Sleeve Raglan Triple Skull',
        }),
      ]);
    });
  });

  describe('GET /api/catalog-mappings', () => {
    it('propaga el parámetro search como condición OR insensible a mayúsculas', async () => {
      mockPrisma.variantMapping.findMany.mockResolvedValue([]);
      mockPrisma.variantMapping.count.mockResolvedValue(0);

      await controller.getMappings(undefined, 'jacket');

      expect(mockPrisma.variantMapping.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            OR: [
              { productName: { contains: 'jacket', mode: 'insensitive' } },
              { bsaleSku: { contains: 'jacket', mode: 'insensitive' } },
              { shopifySku: { contains: 'jacket', mode: 'insensitive' } },
            ],
          },
        }),
      );
    });

    it('filtra shopifySku nulo cuando status=MISSING_SKU y devuelve todos los campos requeridos por la vista', async () => {
      mockPrisma.variantMapping.findMany.mockResolvedValue([
        {
          id: 'map-missing-1',
          shopifyProductId: '15462824116324',
          bsaleProductId: 702,
          bsaleVariantId: 1540,
          shopifyVariantId: '67917189054564',
          verifiedAt: null,
          productName: 'Pant Baggy Ghotwood Ash',
          size: 'M',
          shopifySku: null,
          bsaleSku: '787879154001',
          matchStatus: MatchStatus.REVIEW_REQUIRED,
          imageUrl: 'https://cdn.shopify.com/pant.jpg',
        },
      ]);
      mockPrisma.variantMapping.count
        .mockResolvedValueOnce(214) // total
        .mockResolvedValueOnce(180) // confirmed
        .mockResolvedValueOnce(10) // autoSku
        .mockResolvedValueOnce(24) // reviewReq
        .mockResolvedValueOnce(12); // missingSku

      const res = await controller.getMappings('MISSING_SKU', '');

      expect(mockPrisma.variantMapping.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { shopifySku: null },
        }),
      );
      expect(res.metrics.missingSku).toBe(12);
      expect(res.items).toHaveLength(1);
      expect(res.items[0]).toEqual(
        expect.objectContaining({
          shopifyProductId: '15462824116324',
          bsaleProductId: 702,
          bsaleVariantId: 1540,
          shopifyVariantId: '67917189054564',
          verifiedAt: null,
          productName: 'Pant Baggy Ghotwood Ash',
          size: 'M',
          shopifySku: null,
          bsaleSku: '787879154001',
          matchStatus: MatchStatus.REVIEW_REQUIRED,
          imageUrl: 'https://cdn.shopify.com/pant.jpg',
          listingType: 'INDIVIDUAL',
          listingLabel: 'Venta Individual',
        }),
      );
    });

    it('marca listingType=CREA_TU_PACK y listingLabel=Crea Tu Pack cuando el producto es un pack', async () => {
      mockPrisma.variantMapping.findMany.mockResolvedValue([
        {
          id: 'map-pack-1',
          shopifyProductId: '8552196931684',
          bsaleProductId: 701,
          bsaleVariantId: 1534,
          shopifyVariantId: '49085196468324',
          verifiedAt: verifiedAtFixed,
          productName: 'Pack Polos Boxy',
          size: 'S',
          shopifySku: 'PACK-S',
          bsaleSku: 'PACK-S',
          matchStatus: MatchStatus.MATCH_CONFIRMADO,
          imageUrl: null,
        },
      ]);
      mockPrisma.variantMapping.count.mockResolvedValue(1);

      const res = await controller.getMappings('ALL', '');

      expect(res.items[0]).toEqual(
        expect.objectContaining({
          shopifyProductId: '8552196931684',
          listingType: 'CREA_TU_PACK',
          listingLabel: 'Crea Tu Pack',
        }),
      );
    });
  });

  describe('GET /api/catalog-mappings/report', () => {
    it('devuelve CSV UTF-8 con BOM, Content-Disposition attachment, bloque Resumen y columnas acordadas', async () => {
      mockPrisma.variantMapping.findMany.mockResolvedValue([
        {
          id: 'r-1',
          productName: 'Hoodie Blackroot Burgundy',
          size: 'S',
          bsaleSku: '78735298820682',
          shopifySku: '78735298820682',
          matchStatus: MatchStatus.MATCH_CONFIRMADO,
          shopifyVariantId: '49085207412836',
        },
        {
          id: 'r-2',
          productName: 'Hoodie Blackroot Burgundy',
          size: 'M',
          bsaleSku: '78735298820683',
          shopifySku: '78735298820683',
          matchStatus: MatchStatus.AUTO_SKU,
          shopifyVariantId: '49085207412837',
        },
        {
          id: 'r-3',
          productName: 'Pant Baggy Ghotwood Ash',
          size: 'L',
          bsaleSku: '787879154002',
          shopifySku: null,
          matchStatus: MatchStatus.REVIEW_REQUIRED,
          shopifyVariantId: '67917189054565',
        },
      ]);

      const headers: Record<string, string> = {};
      const mockRes = {
        setHeader: jest.fn((k: string, v: string) => {
          headers[k] = v;
        }),
      } as any;

      const csv = await controller.getReport(mockRes);

      // UTF-8 BOM al inicio
      expect(csv.startsWith('\uFEFF')).toBe(true);
      expect(headers['Content-Type']).toContain('text/csv');
      expect(headers['Content-Disposition']).toMatch(
        /^attachment; filename="homologacion-sku-\d{4}-\d{2}-\d{2}\.csv"$/,
      );

      // Bloque Resumen con conteos exactos (2 homologadas al 100 %, 1 faltante/discrepancia)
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
        'Pant Baggy Ghotwood Ash,L,787879154002,,Sin código en la web,67917189054565',
      );
    });

    it('sin res (passthrough) devuelve el CSV sin intentar fijar cabeceras', async () => {
      mockPrisma.variantMapping.findMany.mockResolvedValue([]);

      const csv = await controller.getReport(undefined);

      expect(csv.startsWith('\uFEFF')).toBe(true);
      expect(csv).toContain('Variantes homologadas al 100 %,0');
    });
  });
});

describe('CatalogMappingController — contrato RBAC (A1)', () => {
  const ALL_ROLES = [
    UserRole.OWNER,
    UserRole.SUPER_ADMIN,
    UserRole.OPERATOR,
    UserRole.CATALOG,
  ];
  const ADMIN_ROLES = [UserRole.SUPER_ADMIN, UserRole.OWNER];
  const CATALOG_READ_ROLES = [UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.CATALOG];

  it('clase con JwtAuthGuard + RolesGuard', () => {
    const guards = Reflect.getMetadata('__guards__', CatalogMappingController) || [];
    expect(guards).toContain(JwtAuthGuard);
    expect(guards).toContain(RolesGuard);
  });

  it('GET list → los 4 roles; GET report → sin OPERATOR; sync-catalog → solo ADMIN (sin CATALOG)', () => {
    const proto = CatalogMappingController.prototype as any;

    expect(Reflect.getMetadata('path', CatalogMappingController)).toBe('catalog-mappings');

    expect(Reflect.getMetadata('method', proto.getMappings)).toBe(0); // GET
    expect(Reflect.getMetadata('path', proto.getMappings)).toBe('/'); // @Get() raíz
    expect(Reflect.getMetadata(ROLES_KEY, proto.getMappings)).toEqual(ALL_ROLES);

    expect(Reflect.getMetadata('method', proto.getReport)).toBe(0); // GET
    expect(Reflect.getMetadata('path', proto.getReport)).toBe('report');
    expect(Reflect.getMetadata(ROLES_KEY, proto.getReport)).toEqual(CATALOG_READ_ROLES);

    expect(Reflect.getMetadata('method', proto.syncCatalog)).toBe(1); // POST
    expect(Reflect.getMetadata('path', proto.syncCatalog)).toBe('sync-catalog');
    expect(Reflect.getMetadata(ROLES_KEY, proto.syncCatalog)).toEqual(ADMIN_ROLES);
    expect(Reflect.getMetadata(ROLES_KEY, proto.syncCatalog)).not.toContain(UserRole.CATALOG);
    expect(Reflect.getMetadata(ROLES_KEY, proto.syncCatalog)).not.toContain(UserRole.OPERATOR);
  });

  it('RolesGuard deniega a CATALOG en sync-catalog y permite OWNER/SUPER_ADMIN', () => {
    const guard = new RolesGuard(new Reflector());
    const fn = (CatalogMappingController.prototype as any).syncCatalog;
    const ctx = (role: string) =>
      ({
        getHandler: () => fn,
        getClass: () => ({}),
        switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
      }) as any;

    expect(() => guard.canActivate(ctx(UserRole.CATALOG))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(ctx(UserRole.OPERATOR))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(ctx('SinRol'))).toThrow(ForbiddenException);
    expect(guard.canActivate(ctx(UserRole.OWNER))).toBe(true);
    expect(guard.canActivate(ctx(UserRole.SUPER_ADMIN))).toBe(true);
  });
});
