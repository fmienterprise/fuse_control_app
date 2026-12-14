import { OlvaRegistryClient, resolveUbigeoFromCatalog } from './olva-registry.client';

/**
 * T28 — resolución HONESTA del ubigeo de destino en la emisión Olva.
 *
 * Bug vivo: `POST /shipping/shipments/#1731/emit-guide {carrier:'olva'}`
 * fallaba con `OLVA_GEO_NO_UBIGEO: la geocodificación no devolvió ubigeo`
 * para un destino real (SAN ANTONIO · Moquegua): la geocodificación no
 * siempre devuelve ubigeo y el flujo se quedaba sin destino.
 *
 * Regla: el ubigeo sale SIEMPRE de datos reales —
 *   1) la geocodificación oficial de Olva (como hasta ahora), o
 *   2) el CATÁLOGO REAL de ubigeos de Olva (`/v1/shipping-records/ubigeos`,
 *      1876 distritos) cruzado con la ciudad/provincia REALES de la orden;
 * si ninguno resuelve de forma única → error honesto que nombra lo que falta.
 * Jamás se inventa un ubigeo.
 */

/** Catálogo real de Olva (extracto verificado en vivo, 2026-11-24). */
const REAL_CATALOG = [
  { ubigeo_code: '180101', department: 'MOQUEGUA', province: 'MARISCAL NIETO', district: 'MOQUEGUA', ubigeo_id: '1648' },
  { ubigeo_code: '180106', department: 'MOQUEGUA', province: 'MARISCAL NIETO', district: 'TORATA', ubigeo_id: '1653' },
  { ubigeo_code: '180301', department: 'MOQUEGUA', province: 'ILO', district: 'ILO', ubigeo_id: '1667' },
  { ubigeo_code: '150513', department: 'LIMA', province: 'CAÑETE', district: 'SAN ANTONIO', ubigeo_id: '1468' },
  { ubigeo_code: '150716', department: 'LIMA', province: 'HUAROCHIRI', district: 'SAN ANTONIO', ubigeo_id: '1501' },
  { ubigeo_code: '210113', department: 'PUNO', province: 'PUNO', district: 'SAN ANTONIO', ubigeo_id: '1789' },
  { ubigeo_code: '140101', department: 'LAMBAYEQUE', province: 'CHICLAYO', district: 'CHICLAYO', ubigeo_id: '1236' },
  { ubigeo_code: '150119', department: 'LIMA', province: 'LIMA', district: 'LURIN', ubigeo_id: '1410' },
  { ubigeo_code: '150117', department: 'LIMA', province: 'LIMA', district: 'LOS OLIVOS', ubigeo_id: '1408' },
  { ubigeo_code: '150103', department: 'LIMA', province: 'LIMA', district: 'ATE', ubigeo_id: '1394' },
  { ubigeo_code: '150140', department: 'LIMA', province: 'LIMA', district: 'SANTIAGO DE SURCO', ubigeo_id: '1431' },
  { ubigeo_code: '150101', department: 'LIMA', province: 'LIMA', district: 'LIMA', ubigeo_id: '1392' },
  { ubigeo_code: '150125', department: 'LIMA', province: 'LIMA', district: 'PUENTE PIEDRA', ubigeo_id: '1416' },
  { ubigeo_code: '180209', department: 'MOQUEGUA', province: 'GENERAL SANCHEZ CERRO', district: 'PUQUINA', ubigeo_id: '1662' },
];

describe('resolveUbigeoFromCatalog — ubigeo REAL del catálogo de Olva (nunca inventado)', () => {
  it('«SAN ANTONIO · MOQUEGUA» → 180101 (MOQUEGUA): el distrito homónimo de OTRA región queda descartado por el cruce', () => {
    const hit = resolveUbigeoFromCatalog(REAL_CATALOG, {
      city: 'SAN ANTONIO',
      province: 'Moquegua',
    });

    expect(hit?.ubigeo_code).toBe('180101');
    expect(hit?.ubigeo_id).toBe('1648');
    expect(hit?.department).toBe('MOQUEGUA');
  });

  it('«CHICLAYO · CHICLAYO» → 140101 (coincidencia única de distrito)', () => {
    const hit = resolveUbigeoFromCatalog(REAL_CATALOG, {
      city: 'Chiclayo',
      province: 'Chiclayo',
    });

    expect(hit?.ubigeo_code).toBe('140101');
  });

  it('sin ciudad ni provincia → null (no se adivina ningún destino)', () => {
    expect(resolveUbigeoFromCatalog(REAL_CATALOG, {})).toBeNull();
    expect(resolveUbigeoFromCatalog(REAL_CATALOG, { city: '  ', province: null })).toBeNull();
  });

  it('destino que no está en el catálogo → null (jamás un ubigeo inventado)', () => {
    expect(
      resolveUbigeoFromCatalog(REAL_CATALOG, { city: 'Ciudad de Narnia', province: 'Narnia' }),
    ).toBeNull();
    // «SAN ANTONIO» solo, con una provincia que no está en el catálogo →
    // hay 3 distritos homónimos y ninguno se puede descartar → null.
    expect(
      resolveUbigeoFromCatalog(REAL_CATALOG, { city: 'SAN ANTONIO', province: 'Atlántida' }),
    ).toBeNull();
  });

  it('«Ate Santa Clara · Lima (provincia)» (#1747) → 150103 (ATE / LIMA / LIMA)', () => {
    const hit = resolveUbigeoFromCatalog(REAL_CATALOG, {
      city: 'Ate Santa Clara',
      province: 'Lima (provincia)',
    });

    expect(hit?.ubigeo_code).toBe('150103');
    expect(hit?.district).toBe('ATE');
    expect(hit?.province).toBe('LIMA');
  });

  it('«Surco Monterrico · Lima (provincia)» → 150140 (SANTIAGO DE SURCO)', () => {
    const hit = resolveUbigeoFromCatalog(REAL_CATALOG, {
      city: 'Surco Monterrico',
      province: 'Lima (provincia)',
    });

    expect(hit?.ubigeo_code).toBe('150140');
    expect(hit?.district).toBe('SANTIAGO DE SURCO');
  });

  it('«Los Olivos · Lima (provincia)» → 150117 (LOS OLIVOS)', () => {
    const hit = resolveUbigeoFromCatalog(REAL_CATALOG, {
      city: 'Los Olivos',
      province: 'Lima (provincia)',
    });

    expect(hit?.ubigeo_code).toBe('150117');
  });

  it('S9: addressCard con Puente Piedra prevalece sobre customer_district=Lima (#1746)', () => {
    const hit = resolveUbigeoFromCatalog(REAL_CATALOG, {
      addressCard: 'Mz A Lt 5 Urb. El Trebol, Puente Piedra, Lima',
      city: 'Lima',
      province: 'Lima',
    });

    expect(hit?.district).toBe('PUENTE PIEDRA');
    expect(hit?.ubigeo_code).toBe('150125');
    expect(hit?.ubigeo_id).toBe('1416');
  });

  it('S9: addressCard ambigua con dos distritos oficiales devuelve null, nunca uno al azar', () => {
    expect(
      resolveUbigeoFromCatalog(REAL_CATALOG, {
        addressCard: 'Entre Puente Piedra y Los Olivos, Lima',
        city: 'Lima',
        province: 'Lima',
      }),
    ).toBeNull();
  });

  it('S9: conserva el distrito en el segmento final de la dirección REAL #1746', () => {
    const hit = resolveUbigeoFromCatalog(REAL_CATALOG, {
      addressCard: 'Losa Deportiva 2da explanada, Plutón, Puente Piedra 15116 Losa deportiva Puente piedra',
      city: 'Lima',
      province: 'Lima',
    });

    expect(hit?.district).toBe('PUENTE PIEDRA');
    expect(hit?.ubigeo_code).toBe('150125');
  });

  it('S9: una dirección completa sin comas también resuelve su distrito', () => {
    const hit = resolveUbigeoFromCatalog(REAL_CATALOG, {
      addressCard: 'Losa Deportiva Puente Piedra 15116',
      city: 'Lima',
      province: 'Lima',
    });

    expect(hit?.ubigeo_code).toBe('150125');
  });

  it('S9: Lima sin distrito más específico conserva el comportamiento existente', () => {
    const hit = resolveUbigeoFromCatalog(REAL_CATALOG, {
      addressCard: 'Cercado de Lima, Lima',
      city: 'Lima',
      province: 'Lima',
    });

    expect(hit?.district).toBe('LIMA');
    expect(hit?.ubigeo_code).toBe('150101');
  });

  it('calle «El Pedregal» en SJL resuelve a San Juan de Lurigancho, jamás al distrito El Pedregal de Caylloma', () => {
    const catalog = [
      ...REAL_CATALOG,
      { ubigeo_code: '040520', department: 'AREQUIPA', province: 'CAYLLOMA', district: 'EL PEDREGAL', ubigeo_id: '9991' },
      { ubigeo_code: '150132', department: 'LIMA', province: 'LIMA', district: 'SAN JUAN DE LURIGANCHO', ubigeo_id: '9992' },
    ];

    const hit = resolveUbigeoFromCatalog(catalog, {
      addressCard: 'Jiron El Pedregal 459 Estacion Sancarlos, SJL',
      city: 'SJL',
    });

    expect(hit?.district).toBe('SAN JUAN DE LURIGANCHO');
    expect(hit?.ubigeo_code).toBe('150132');
  });

  it('city ambigua sin provincia + calle homónima a un distrito → null (jamás búsqueda nacional por la calle)', () => {
    const catalog = [
      ...REAL_CATALOG,
      { ubigeo_code: '040520', department: 'AREQUIPA', province: 'CAYLLOMA', district: 'EL PEDREGAL', ubigeo_id: '9991' },
    ];

    expect(
      resolveUbigeoFromCatalog(catalog, {
        addressCard: 'Jiron El Pedregal 459',
        city: 'SAN ANTONIO',
      }),
    ).toBeNull();
  });
});

describe('OlvaRegistryClient.quoteViaRegistry — parámetros reales de cotización', () => {
  it('conserva shipmentType=1 en whatSend y elimina el carrito temporal', async () => {
    const client = Object.create(OlvaRegistryClient.prototype) as OlvaRegistryClient;
    const addItem = jest.fn().mockResolvedValue({ pricing: { amount: 7.5 } });
    const deleteCart = jest.fn().mockResolvedValue(undefined);
    Object.assign(client, {
      ubigeos: jest.fn().mockResolvedValue({ data: REAL_CATALOG }),
      createCart: jest.fn().mockResolvedValue({ session_id: 'quote-cart' }),
      setOrigin: jest.fn().mockResolvedValue(undefined),
      setWhoPays: jest.fn().mockResolvedValue(undefined),
      addItem,
      deleteCart,
    });

    const result = await client.quoteViaRegistry({
      originUbigeo: '150112',
      destinationUbigeo: '150125',
      destinationUbigeoId: '1416',
      shipmentType: '1',
      weightKg: 0.2,
      lengthCm: 0,
      widthCm: 0,
      heightCm: 0,
    });

    expect(result.amountPen).toBe(7.5);
    expect(addItem.mock.calls[0][1].whatSend.shipmentType).toBe(1);
    expect(deleteCart).toHaveBeenCalledWith('quote-cart');
  });
});

describe('OlvaRegistryClient.resolveDestination — geocodificación con respaldo real al catálogo', () => {
  const CATALOG_PAYLOAD = { data: REAL_CATALOG };

  interface RouteOptions {
    /** Respuesta de /v1/geo/address: sin `ubigeo` reproduce el bug vivo. */
    geoAddress?: any;
    /** ¿devuelve predicciones el autocompletado? */
    predictions?: any[];
  }

  const makeClient = (options: RouteOptions = {}) => {
    const calls: string[] = [];
    const fetchImpl = jest.fn(async (url: any) => {
      const href = String(url);
      calls.push(href);
      const respond = (body: any) => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => JSON.stringify(body),
        json: async () => body,
      });
      if (href.includes('/v1/token')) {
        return respond({ access_token: 'token-real', expires_in: 900 });
      }
      if (href.includes('/v1/geo/autocomplete')) {
        return respond({
          data: { predictions: options.predictions ?? [{ place_id: 'place-1' }] },
        });
      }
      if (href.includes('/v1/geo/address')) {
        return respond(options.geoAddress ?? { data: {} });
      }
      if (href.includes('/v1/shipping-records/ubigeos')) {
        return respond(CATALOG_PAYLOAD);
      }
      if (href.includes('/v1/shipping-records/destinations')) {
        return respond({ data: [{ ubigeo_code: '180101', cargo_flag: 'CARGA_1' }] });
      }
      return respond({});
    });
    const client = new OlvaRegistryClient(undefined, fetchImpl as any);
    return { client, calls, fetchImpl };
  };

  const REAL_CONTEXT = {
    city: 'SAN ANTONIO',
    province: 'Moquegua',
    addressCard: 'Jr. San Antonio 123, SAN ANTONIO, Moquegua, Perú',
    latitude: -17.2102839,
    longitude: -70.9480949,
  };

  it('la geocodificación NO devuelve ubigeo → resuelve con el CATÁLOGO real (180101 · ubigeo_id 1648)', async () => {
    // Reproduce el bug: predicción encontrada pero /geo/address sin ubigeo
    const { client } = makeClient({ geoAddress: { data: { address: 'JR SAN ANTONIO' } } });

    const resolved = await client.resolveDestination(
      'Jr. San Antonio 123',
      'SAN ANTONIO · Moquegua',
      REAL_CONTEXT,
    );

    expect(resolved.ubigeoId).toBe('1648');
    expect(resolved.addressCard).toBe(REAL_CONTEXT.addressCard);
    expect(resolved.latitude).toBe(-17.2102839);
    expect(resolved.longitude).toBe(-70.9480949);
    // cargo_flag real del catálogo de Olva para ese ubigeo
    expect(resolved.cargoFlag).toBe('CARGA_1');
  });

  it('sin predicción alguna (autocompletado vacío) también puede resolver con el catálogo', async () => {
    const { client } = makeClient({ predictions: [] });

    const resolved = await client.resolveDestination(
      'Jr. San Antonio 123',
      'SAN ANTONIO · Moquegua',
      REAL_CONTEXT,
    );

    expect(resolved.ubigeoId).toBe('1648');
  });

  it('SIN datos reales de destino → error honesto que nombra lo que falta (nunca un ubigeo inventado)', async () => {
    const { client } = makeClient({ geoAddress: { data: { address: 'JR SAN ANTONIO' } } });

    await expect(
      client.resolveDestination('Jr. San Antonio 123', 'referencia cualquiera'),
    ).rejects.toThrow(/ciudad|provincia/i);
  });

  it('destino que ni la geocodificación ni el catálogo resuelven de forma única → error honesto', async () => {
    const { client } = makeClient({ geoAddress: { data: { address: 'ALGO' } } });

    await expect(
      client.resolveDestination('Calle Desconocida 1', 'referencia', {
        city: 'SAN ANTONIO',
        province: 'Atlántida',
      }),
    ).rejects.toThrow(/SAN ANTONIO/);
  });

  it('cuando la geocodificación SÍ devuelve ubigeo, el comportamiento previo se conserva', async () => {
    const { client } = makeClient({
      geoAddress: {
        data: {
          ubigeo: '140101',
          address: 'CHICLAYO, CHICLAYO',
          coordinates: { latitude: -6.7714, longitude: -79.8409 },
          polygon: 'POLYGON((...))',
        },
      },
    });

    const resolved = await client.resolveDestination('Av. Circunvalación 123', 'Chiclayo');

    expect(resolved.ubigeoId).toBe('1236'); // id real de 140101 en el catálogo
    expect(resolved.addressCard).toContain('CHICLAYO');
    expect(resolved.latitude).toBe(-6.7714);
    expect(resolved.polygon).toBe('POLYGON((...))');
    expect(resolved.cargoFlag).toBeUndefined(); // sin destinations para 140101 en el mock
  });

  it('descarta geocodificación en OTRA región (#1747: "Jr. Sanchez Cerro" → Moquegua) y usa ATE / LIMA (1394)', async () => {
    const { client } = makeClient({
      geoAddress: {
        data: {
          ubigeo: '180209',
          address: 'SANTA ROSA DE PUCARA MZ F LT 22',
          coordinates: { latitude: -16.611072, longitude: -71.217979 },
        },
      },
    });

    const resolved = await client.resolveDestination(
      'Jr. Sanchez Cerro Lte 22 Santa Clara Ate - Vitarte Lima 03 Peru',
      'Casa Ate',
      {
        city: 'Ate Santa Clara',
        province: 'Lima (provincia)',
        latitude: -12.0192052,
        longitude: -76.8887893,
      },
    );

    expect(resolved.ubigeoId).toBe('1394'); // ATE / LIMA / LIMA (150103), nunca 1662 (Puquina, Moquegua)
    expect(resolved.latitude).toBe(-12.0192052);
    expect(resolved.longitude).toBe(-76.8887893);
    expect(resolved.addressCard).toContain('Jr. Sanchez Cerro');
  });
});
