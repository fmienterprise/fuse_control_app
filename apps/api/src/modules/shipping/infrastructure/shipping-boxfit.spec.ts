import { ShippingController } from './shipping.controller';
import { ShalomPackageFitService } from './shalom-package-fit.service';
import { ListShipmentsUseCase } from '../application/list-shipments.use-case';
import { ShalomProductsUseCase } from '../application/shalom-products.use-case';
import { PrismaShippingDataAdapter } from './prisma-shipping-data.adapter';

const TEST_SETTINGS = {
  shalomProductId: () => null as string | null,
  shalomOriginAgencyId: () => 532,
  senderDocument: () => null as string | null,
  senderPhone: () => null as string | null,
  shopifyConfigured: () => false,
};

/**
 * T26 — la ADVERTENCIA de ruta en la superficie que el equipo YA ve:
 *   · cotización: `GET /shipping/couriers/shalom-products` (+ `?bulto=`);
 *   · listado:    `GET /shipping/shipments` → `boxFit` / `packageTier` por ficha.
 *
 * Ruta REAL documentada 175 (Los Olivos) → 8 (Ica): el destino solo admite
 * hasta «Caja M» → con el bulto por defecto (25 × 8 × 30 cm) NO cabe y el
 * veredicto manda la decisión al EQUIPO (FUSE jamás cambia agencia/courier).
 */
const catalog = [
  { id: 3, title: 'Sobre', content: 'Documentos', measurements: { width: 0.15, height: 0.1, length: 0.1, weight: 0.25 } },
  { id: 1096, title: 'Caja Paquete XXS', content: '15 x 10 x 10', measurements: { width: 0.15, height: 0.1, length: 0.1, weight: 0.25 } },
  { id: 1090, title: 'Caja Paquete XS', content: '15 x 20 x 20', measurements: { width: 0.15, height: 0.2, length: 0.2, weight: 0.5 } },
  { id: 5, title: 'Caja Paquete S', content: '20 x 30 x 12', measurements: { width: 0.2, height: 0.3, length: 0.12, weight: 2 } },
  { id: 1093, title: 'Caja Paquete M', content: '24 x 30 x 20', measurements: { width: 0.24, height: 0.3, length: 0.2, weight: 5 } },
  { id: 2, title: 'Caja Paquete L', content: '42 x 30 x 23', measurements: { width: 0.42, height: 0.3, length: 0.23, weight: 10 } },
  { id: 4, title: 'Otra medida', content: '', measurements: { width: 0, height: 0, length: 0, weight: 0 } },
];

const restrictions = {
  '175': {
    envia: { nombre: 'PAQUETES', desde: { kg: 0, m3: 0 }, hasta: { kg: 30, m3: 1 } },
    paquetes: { envia: [3, 1096, 1090, 5, 1093, 2, 1105, 4, 1, 6] },
    dimensiones: {},
  },
  '8': {
    recibe: { nombre: 'HASTA PAQUETE M', desde: { kg: 0, m3: 0 }, hasta: { kg: 5, m3: 0.15 } },
    paquetes: { recibe: [3, 1096, 1090, 5, 1093] },
    dimensiones: {},
  },
};

const shalomPort = {
  getProductCatalog: jest.fn().mockResolvedValue({ success: true, products: catalog }),
  getAgencyRestrictions: jest.fn().mockResolvedValue(restrictions),
};

const makePrisma = (tiers: Record<string, string | null>) => {
  // Fase 3 (T5): `quote_bulto` sale de `order_shipments.quote` (tipado);
  // se devuelve por id LEGADO, como lo consume el listado.
  const entries = Object.entries(tiers);
  return {
    orderJournal: {
      findMany: jest
        .fn()
        .mockResolvedValue(entries.map(([id]) => ({ id, salesId: `SALES-${id}` }))),
    },
    order: {
      findMany: jest
        .fn()
        .mockResolvedValue(
          entries.map(([id, quote_bulto]) => ({
            salesId: `SALES-${id}`,
            shipment: { quote: { bulto: quote_bulto } },
          })),
        ),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
};

const makeController = (items: any[], tiers: Record<string, string | null> = {}) => {
  const mapper = { listShipments: jest.fn().mockResolvedValue({ total: items.length, items }) };
  const packageFit = new ShalomPackageFitService(shalomPort as any);
  return new ShippingController(
    {
      listShipments: new ListShipmentsUseCase(
        mapper as any,
        packageFit,
        new PrismaShippingDataAdapter(makePrisma(tiers) as any),
        TEST_SETTINGS as any,
      ),
      shalomProducts: new ShalomProductsUseCase(shalomPort as any, TEST_SETTINGS as any),
    } as any,
    {} as any,
    {} as any,
  );
};

const shipmentItem = (overrides: any = {}) => ({
  id: 'uuid-1732',
  carrier: 'shalom',
  orderNumber: '#1732',
  originAgencyId: 175,
  destinationAgencyId: 8,
  packageType: 'Caja XS Provincia (Shalom)',
  ...overrides,
});

describe('Advertencia de ruta en las superficies que el equipo ve (T26)', () => {
  beforeEach(() => {
    shalomPort.getProductCatalog.mockClear();
    shalomPort.getAgencyRestrictions.mockClear();
    delete process.env.SHALOM_PRODUCT_ID;
  });

  afterEach(() => {
    delete process.env.SHALOM_PRODUCT_ID;
  });

  describe('GET /shipping/couriers/shalom-products (respuesta de cotización)', () => {
    it('con ?bulto=caja_m usa la caja de la tier y dice si esa ruta la admite', async () => {
      const dto = await makeController([]).shalomProducts('175', '8', undefined, 'caja_m');

      expect(dto.packageTier).toBe('Caja M');
      expect(dto.package).toEqual({ width: 20, height: 25, length: 15, weight: 0.8 });
      expect(dto.boxFit.sendable).toBe(true);
      expect(dto.boxFit.box).toEqual({
        width: 20,
        height: 25,
        length: 15,
        weight: 0.8,
        source: 'quoted_tier',
        tier: 'Caja M',
      });
      expect(dto.boxFit.message).toBe('La ruta admite hasta Caja M (24×30×20 cm / 5 kg)');
      expect(dto.boxFit.verdict).toBeNull();
      expect(dto.selection.product?.id).toBe(1093);
    });

    it('sin tier (bulto actual) la ruta NO lo admite: veredicto honesto que deja la decisión al equipo', async () => {
      const dto = await makeController([]).shalomProducts('175', '8');

      expect(dto.packageTier).toBeNull();
      expect(dto.package).toEqual({ width: 25, height: 8, length: 30, weight: 0.8 });
      expect(dto.boxFit.sendable).toBe(false);
      expect(dto.boxFit.box.source).toBe('default_package');
      expect(dto.boxFit.maxCategoryOnRoute.label).toBe('Caja M');
      expect(dto.boxFit.message).toBe('La ruta admite hasta Caja M (24×30×20 cm / 5 kg)');
      expect(dto.boxFit.verdict).toBe(
        'Tu bulto de 25 × 8 × 30 cm no cabe en ninguna categoría que admita esta ruta: ' +
          'decide con tu equipo — otra sucursal, otra courier o registra la guía manualmente',
      );
      // el guard de emisión sigue intacto (última línea): la selección expone su error
      expect(dto.selection.product).toBeNull();
      expect((dto.selection as { error?: string }).error).toMatch(
        /SHALOM_(CATEGORY_NOT_ALLOWED|PACKAGE_EXCEEDS_CATALOG)/,
      );
    });

    it('sin destino (?destiny ausente) no hay juicio: sendable null con motivo', async () => {
      const dto = await makeController([]).shalomProducts('175');

      expect(dto.boxFit.sendable).toBeNull();
      expect(dto.boxFit.reason).toBe('sin_destino_resuelto');
      expect(dto.boxFit.message).toBeNull();
      expect(dto.boxFit.verdict).toBeNull();
    });
  });

  describe('GET /shipping/shipments (listado que ve el equipo)', () => {
    it('decora la ficha Shalom con packageTier + boxFit (tier cotizada y veredicto de la ruta)', async () => {
      const res = await makeController([shipmentItem()], { 'uuid-1732': 'Caja XS' }).listShipments();

      expect(res.total).toBe(1);
      const item = res.items[0];
      expect(item.packageTier).toBe('Caja XS');
      expect(item.boxFit.box).toEqual({
        width: 14,
        height: 16,
        length: 18,
        weight: 0.4,
        source: 'quoted_tier',
        tier: 'Caja XS',
      });
      expect(item.boxFit.sendable).toBe(true);
      expect(item.boxFit.message).toBe('La ruta admite hasta Caja M (24×30×20 cm / 5 kg)');
      expect(item.boxFit.maxCategoryOnRoute.label).toBe('Caja M');
    });

    it('sin tier cotizada expone el bulto actual y su veredicto de NO enviado', async () => {
      const res = await makeController([shipmentItem()], { 'uuid-1732': null }).listShipments();

      const item = res.items[0];
      expect(item.packageTier).toBeNull();
      expect(item.boxFit.box.source).toBe('default_package');
      expect(item.boxFit.sendable).toBe(false);
      expect(item.boxFit.verdict).toContain('Tu bulto de 25 × 8 × 30 cm');
      expect(item.boxFit.verdict).toContain('decide con tu equipo');
      expect(item.boxFit.verdict).not.toMatch(/cambi(o|a) (a |tu )?(courier|agencia)/i);
    });

    it('sin destino Shalom resuelto → sendable null (nunca un veredicto sin datos)', async () => {
      const res = await makeController(
        [shipmentItem({ destinationAgencyId: 0 })],
        { 'uuid-1732': 'Caja M' },
      ).listShipments();

      expect(res.items[0].boxFit.sendable).toBeNull();
      expect(res.items[0].boxFit.reason).toBe('sin_destino_resuelto');
    });

    it('Olva no tiene catálogo de categorías → boxFit null (pero conserva la tier cotizada)', async () => {
      const res = await makeController(
        [shipmentItem({ carrier: 'olva', destinationAgencyId: 0 })],
        { 'uuid-1732': 'Caja S' },
      ).listShipments();

      expect(res.items[0].packageTier).toBe('Caja S');
      expect(res.items[0].boxFit).toBeNull();
      // sin ninguna ficha Shalom no se consulta el portal (cero llamadas de más)
      expect(shalomPort.getProductCatalog).not.toHaveBeenCalled();
    });
  });
});
