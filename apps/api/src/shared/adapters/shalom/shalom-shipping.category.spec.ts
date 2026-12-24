import { ShalomShippingAdapter } from './shalom-shipping.adapter';
import { applySenderEnv, clearSenderEnv, createMockHttpClient } from './shalom-shipping.harness';

beforeEach(() => applySenderEnv());
afterEach(() => clearSenderEnv());

/**
 * T21 — Selección de categoría del catálogo /envia_ya/products.
 *
 * Regla viva del bug: el paquete FUSE real mide 25 × 8 × 30 cm y pesa 0.8 kg,
 * y la emisión se caía con «Supera las dimensiones de la categoría de la
 * agencia» porque la selección elegía (o hacía caer en) una categoría que NO
 * contiene el paquete. Regla correcta: la categoría más pequeña cuyos límites
 * CONTIENEN el paquete; si ninguna lo contiene → error honesto con las
 * dimensiones del paquete vs. los límites del catálogo (jamás una categoría
 * que el portal rechazará).
 */
describe('Selección de categoría del catálogo Shalom (T21)', () => {
  let adapter: ShalomShippingAdapter;
  let mockHttpClient: ReturnType<typeof createMockHttpClient>;

  /** Medidas en METROS (forma real capturada del portal, ver catálogo HAR). */
  const catalogInMeters = () => [
    { id: 3, title: 'Sobre', content: 'Documentos simples en sobre manila', measurements: { width: 0.15, height: 0.1, length: 0.1, weight: 0.25 } },
    { id: 1096, title: 'Caja Paquete XXS', content: '15 x 10 x 10', measurements: { width: 0.15, height: 0.1, length: 0.1, weight: 0.25 } },
    { id: 1090, title: 'Caja Paquete XS', content: '15 x 20 x 12', measurements: { width: 0.15, height: 0.2, length: 0.12, weight: 0.5 } },
    { id: 1091, title: 'Caja Paquete S', content: '25 x 20 x 20', measurements: { width: 0.25, height: 0.2, length: 0.2, weight: 2 } },
    { id: 1093, title: 'Caja Paquete M', content: '40 x 30 x 30', measurements: { width: 0.4, height: 0.3, length: 0.3, weight: 5 } },
    { id: 1094, title: 'Caja Paquete L', content: '60 x 40 x 40', measurements: { width: 0.6, height: 0.4, length: 0.4, weight: 10 } },
    { id: 4, title: 'Otra medida', content: '', measurements: { width: 1, height: 1, length: 1, weight: 30 } },
  ];

  const INPUT = {
    senderDocument: '00000000000',
    senderPhone: '000000000',
    receiverDocument: '72471355',
    receiverFullName: 'Renzo Fabian Huacan Mogrovejo',
    receiverPhone: '987654321',
    originAgencyId: 175,
    destinationAgencyId: 102,
    contentDescription: 'Prenda FUSE',
    declaredValuePen: 126.65,
    packageCount: 1,
    pickupCode: '7135',
  };

  beforeEach(() => {
    mockHttpClient = createMockHttpClient();
    adapter = new ShalomShippingAdapter(mockHttpClient as any);
    delete process.env.SHALOM_PRODUCT_ID;
  });

  afterEach(() => {
    delete process.env.SHALOM_PRODUCT_ID;
  });

  /** Stub del flujo completo con el catálogo indicado. */
  const stubFlow = (products: any[]) => {
    mockHttpClient.post.mockImplementation(async (path: string) => {
      if (path === '/service-orders/recipients/search') {
        return { success: true, data: { uuid: 'recipient-uuid-9' } };
      }
      if (path === '/envia_ya/products') {
        return { success: true, message: '', data: { success: true, message: '', data: products } };
      }
      if (path === '/envia_ya/tariff/calculate') {
        return { success: true, data: { tariff: { cajapaquetem: 15, sobre: 8 }, price: 15 } };
      }
      if (path === '/envia_ya/service_order/save') {
        return { success: true, data: { guia: 103149077, codigo: 'HC7N', serie: 'V207', ose_id: 106620694, precio: 15 } };
      }
      return { success: false, message: `endpoint inesperado: ${path}` };
    });
  };

  const savePayload = () => {
    const call = mockHttpClient.post.mock.calls.find((c) => c[0] === '/envia_ya/service_order/save');
    return call ? call[1] : undefined;
  };

  it('elige la categoría MÁS PEQUEÑA que contiene el paquete real (25×8×30 cm / 0.8 kg), nunca la última de la lista', async () => {
    stubFlow(catalogInMeters());

    const result = await adapter.createShipment(INPUT);

    expect(result.success).toBe(true);
    const payload = savePayload();
    expect(payload).toBeTruthy();
    // S (25×20×20 cm) no contiene 30×25×8 → M (40×30×30) es la más pequeña que sí
    expect(payload.tipo_producto).toBe(1093);
    // jamás una categoría que NO contiene el paquete (Sobre/XXS/XS/S ni «Otra medida»)
    expect([3, 1096, 1090, 1091, 4]).not.toContain(payload.tipo_producto);
  });

  it('lee los límites del catálogo en METROS aunque superen 1 m (la regla vieja «máx < 1 → ×100» los trataba como cm y elegía otra categoría)', async () => {
    stubFlow([
      // 150 × 120 × 100 cm (expresados en metros): ES la categoría correcta
      { id: 900, title: 'Caja Paquete XL', content: '100 x 120 x 150', measurements: { width: 1.5, height: 1.2, length: 1, weight: 25 } },
      // 50 × 50 × 5 cm: NO contiene el paquete (5 cm de alto < 8 cm) pero es
      // la de MAYOR peso del catálogo → la vieja regla caía aquí por fallback
      { id: 901, title: 'Caja Paquete Plana', content: '50 x 50 x 5', measurements: { width: 0.5, height: 0.5, length: 0.05, weight: 30 } },
    ]);

    const result = await adapter.createShipment(INPUT);

    expect(result.success).toBe(true);
    expect(savePayload()?.tipo_producto).toBe(900);
    expect(savePayload()?.tipo_producto).not.toBe(901);
  });

  it('orienta el bulto real a los ejes de la categoría elegida (mismo paquete girado): el portal valida ancho/alto/largo POR EJE', async () => {
    // Catálogo con la FORMA REAL capturada del portal (medidas en metros).
    // La única categoría que contiene 25×8×30 cm es L (42×30×23) y su eje
    // «largo» mide 23 cm < 30 cm: sin girar el bulto el portal responde
    // «Supera las dimensiones de la categoría de la agencia».
    stubFlow([
      { id: 3, title: 'Sobre', content: 'A4', measurements: { width: 0.15, height: 0.1, length: 0.1, weight: 0.25 } },
      { id: 1090, title: 'Caja Paquete XS', content: '15 x 20 x 12', measurements: { width: 0.15, height: 0.2, length: 0.2, weight: 0.5 } },
      { id: 5, title: 'Caja Paquete S', content: '20 x 30 x 12', measurements: { width: 0.2, height: 0.3, length: 0.12, weight: 2 } },
      { id: 1093, title: 'Caja Paquete M', content: '24 x 30 x 20', measurements: { width: 0.24, height: 0.3, length: 0.2, weight: 5 } },
      { id: 2, title: 'Caja Paquete L', content: '42 x 30 x 23', measurements: { width: 0.42, height: 0.3, length: 0.23, weight: 10 } },
    ]);

    const result = await adapter.createShipment(INPUT);

    expect(result.success).toBe(true);
    const payload = savePayload();
    expect(payload.tipo_producto).toBe(2); // Caja Paquete L
    // Cada eje declarado DENTRO del límite del eje correspondiente
    expect(payload.ancho).toBeLessThanOrEqual(0.42 + 1e-9);
    expect(payload.alto).toBeLessThanOrEqual(0.30 + 1e-9);
    expect(payload.largo).toBeLessThanOrEqual(0.23 + 1e-9);
    // …y sigue siendo el MISMO bulto (permutación de 0.25 / 0.08 / 0.30 m)
    const dims = [payload.ancho, payload.alto, payload.largo].map((v: number) => Math.round(v * 100)).sort((a: number, b: number) => b - a);
    expect(dims).toEqual([30, 25, 8]);
    expect(payload.peso).toBe(0.8);
  });

  it('si la categoría que contiene el paquete NO está permitida por las agencias de la ruta → 400 honesto y NO llama a service_order/save', async () => {
    // Forma real de GET /envia_ya/service_order/restricciones-categorias:
    // claves = id de agencia; paquetes.envia/recibe = ids que la sucursal admite.
    const restrictions = {
      '175': {
        envia: { nombre: 'HASTA PAQUETE S', desde: { kg: 0, m3: 0 }, hasta: { kg: 2, m3: 0.2 } },
        // NO admite 1093 (M) ni 1094 (L): las dos categorías que SÍ contienen el paquete
        paquetes: { envia: [3, 1096, 1090, 5] },
        dimensiones: {},
      },
      '102': {
        recibe: { nombre: 'HASTA PAQUETE S', desde: { kg: 0, m3: 0 }, hasta: { kg: 2, m3: 0.2 } },
        paquetes: { recibe: [3, 1096, 1090, 5] },
        dimensiones: {},
      },
    };
    mockHttpClient.get.mockImplementation(async (path: string) => {
      if (path === '/envia_ya/service_order/restricciones-categorias') {
        return { success: true, data: { success: true, data: restrictions } };
      }
      return { success: false, message: `GET inesperado: ${path}` };
    });
    stubFlow(catalogInMeters());

    const result = await adapter.createShipment(INPUT);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/SHALOM_CATEGORY_NOT_ALLOWED/);
    // nombra el paquete real y lo que la ruta SÍ admite
    expect(result.error).toContain('25');
    expect(result.error).toContain('Las agencias de la ruta admiten: 3, 1096, 1090, 5');
    expect(result.error).toContain('Caja Paquete M'); // una categoría que sí contiene el paquete
    expect(savePayload()).toBeUndefined();
  });

  it('elige la categoría más pequeña que contiene el paquete Y que las agencias de la ruta admiten', async () => {
    const restrictions = {
      '175': {
        envia: { nombre: 'PAQUETES', desde: { kg: 0, m3: 0 }, hasta: { kg: 30, m3: 1 } },
        paquetes: { envia: [3, 1096, 1090, 5, 1093, 2] },
        dimensiones: {},
      },
      '102': {
        recibe: { nombre: 'PAQUETES', desde: { kg: 0, m3: 0 }, hasta: { kg: 30, m3: 1 } },
        paquetes: { recibe: [3, 1096, 1090, 5, 1093, 2] },
        dimensiones: {},
      },
    };
    mockHttpClient.get.mockImplementation(async (path: string) => {
      if (path === '/envia_ya/service_order/restricciones-categorias') {
        return { success: true, data: { success: true, data: restrictions } };
      }
      return { success: false, message: `GET inesperado: ${path}` };
    });
    stubFlow(catalogInMeters());

    const result = await adapter.createShipment(INPUT);

    expect(result.success).toBe(true);
    expect(savePayload()?.tipo_producto).toBe(1093); // la más pequeña que contiene Y está permitida
  });

  it('si NINGUNA categoría contiene el paquete → error honesto con el paquete vs. los límites del catálogo y NO llama a service_order/save', async () => {
    stubFlow(catalogInMeters().slice(0, 3)); // Sobre, XXS, XS: ninguno contiene 30×25×8

    const result = await adapter.createShipment(INPUT);

    expect(result.success).toBe(false);
    expect(result.guideNumber).toBe('');
    expect(result.error).toMatch(/SHALOM_PACKAGE_EXCEEDS_CATALOG/);
    // nombra el paquete real…
    expect(result.error).toContain('25');
    expect(result.error).toContain('0.8');
    expect(result.error).toContain('30');
    // …y los límites reales del catálogo (nunca una categoría que el portal rechazará)
    expect(result.error).toContain('Sobre');
    expect(savePayload()).toBeUndefined();
  });

  it('SHALOM_PRODUCT_ID fija la categoría cuando existe en el catálogo; si no existe → error honesto (nunca otra categoría)', async () => {
    stubFlow(catalogInMeters());

    process.env.SHALOM_PRODUCT_ID = '1094';
    const forced = await adapter.createShipment(INPUT);
    expect(forced.success).toBe(true);
    expect(savePayload()?.tipo_producto).toBe(1094);

    mockHttpClient.post.mockClear();
    stubFlow(catalogInMeters());
    process.env.SHALOM_PRODUCT_ID = '999999';
    const unknown = await adapter.createShipment(INPUT);
    expect(unknown.success).toBe(false);
    expect(unknown.error).toMatch(/SHALOM_PRODUCT_ID/);
    expect(savePayload()).toBeUndefined();
  });
});
