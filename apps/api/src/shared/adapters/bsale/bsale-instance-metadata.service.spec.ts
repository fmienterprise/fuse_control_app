import { BsaleInstanceMetadataService } from './bsale-instance-metadata.service';
import { BsaleHttpClient } from './bsale-erp.adapter';
import { BsaleConfigError } from './bsale-emission-profile';

/**
 * Descubrimiento dinámico de metadatos: los ids los decide la INSTANCIA
 * configurada por criterio de nombre/código (directiva del usuario); el
 * entorno interviene solo como último recurso.
 */

function httpWith(collections: Record<string, any[]>, env: NodeJS.ProcessEnv = {}) {
  const get = jest.fn(async (path: string) => {
    const [base] = path.split('?');
    if (base in collections) {
      return { count: collections[base].length, items: collections[base] };
    }
    // GET simple de validación de id (settings() de los scripts)
    if (/^\/[a-z_]+\/\d+\.json$/.test(base)) {
      const id = Number(base.match(/\/(\d+)\.json$/)![1]);
      return { id, state: 0 };
    }
    throw new Error(`BSALE_HTTP_ERROR: 404 Not Found | {"error":"not found"}`);
  });
  return { http: { get } as unknown as jest.Mocked<BsaleHttpClient>, env, get };
}

// Mundo tipo producción FUSE (los identities verificados por shopify_sale.py)
const PRODUCTION = {
  '/document_types.json': [
    { id: 1, name: 'NOTA DE VENTA', state: 0 },
    { id: 49, name: 'VENTA WEB RT LN', state: 0 },
    { id: 50, name: 'VENTA WEB ENVIO', state: 0 },
  ],
  '/offices.json': [
    { id: 1, name: 'Lima', state: 0 },
    { id: 3, name: 'LIMA NORTE', state: 0 },
  ],
  '/payment_types.json': [
    { id: 1, name: 'Efectivo', state: 0 },
    { id: 14, name: 'WEB POS', state: 0 },
  ],
  '/price_lists.json': [
    { id: 4, name: 'Lista Base', state: 0 },
    { id: 22, name: 'Lista Contado', state: 0 },
  ],
  '/taxes.json': [{ id: 1, percentage: 18, code: '1000', state: 0 }],
  '/users.json': [
    { id: 8, firstName: 'VENDEDOR WEB', lastName: 'WEB', state: 0 },
    { id: 9, name: 'OTRO', state: 0 },
  ],
};

// Mundo DEMO (CPN 18618): sin nombres de producción, todo por criterio/único activo
const DEMO = {
  '/document_types.json': [{ id: 88, name: 'BOLETA BSALE PRUEBA', state: 0 }],
  '/offices.json': [
    { id: 1, name: 'Lima', state: 0 },
    { id: 3, name: 'LIMA NORTE', state: 0 },
  ],
  '/payment_types.json': [
    { id: 1, name: 'Efectivo', state: 0 },
    { id: 2, name: 'Yape', state: 0 },
  ],
  '/price_lists.json': [
    { id: 22, name: 'Lista Base', state: 0 },
    { id: 23, name: 'Lista Contado', state: 0 },
  ],
  '/taxes.json': [{ id: 1, percentage: 18, code: '1000', state: 0 }],
  '/users.json': [{ id: 5, firstName: 'ADMIN', lastName: 'DEMO', state: 0 }],
};

describe('BsaleInstanceMetadataService (descubrimiento por criterio)', () => {
  it('producción: resuelve los ids de los scripts por NOMBRE verificado', async () => {
    const { http, env } = httpWith(PRODUCTION);
    const service = new BsaleInstanceMetadataService(http, env);

    const profile = await service.resolve();

    expect(profile).toEqual({
      docTypeRecojo: 49,
      docTypeEnvio: 50,
      officeId: 3,
      sellerId: 8,
      priceListId: 4,
      paymentTypeId: 14,
      taxId: '[1]',
    });
    expect(service.lastSources.officeId).toContain('LIMA NORTE');
    expect(service.lastSources.paymentTypeId).toContain('WEB POS');
  });

  it('DEMO: resuelve por criterio (BOLETA BSALE PRUEBA / Lista Base / Efectivo no adivinando ids)', async () => {
    const { http, env } = httpWith(DEMO);
    const service = new BsaleInstanceMetadataService(http, env);

    const profile = await service.resolve();

    expect(profile.docTypeRecojo).toBe(88);
    expect(profile.docTypeEnvio).toBe(88);
    expect(profile.officeId).toBe(3); // criterio LIMA NORTE
    expect(profile.priceListId).toBe(22); // criterio LISTA BASE
    expect(profile.paymentTypeId).toBe(1); // criterio EFECTIVO
    expect(profile.taxId).toBe('[1]');
    expect(profile.sellerId).toBeUndefined(); // sin vendedor por nombre → se omite
  });

  it('el entorno participa solo como ÚLTIMO recurso y siempre validado contra la instancia', async () => {
    const sinNombres = {
      '/document_types.json': [
        { id: 7, name: 'X', state: 0 },
        { id: 8, name: 'Y', state: 0 },
      ],
      '/offices.json': [
        { id: 2, name: 'Sur', state: 0 },
        { id: 3, name: 'Norte', state: 0 },
      ],
      '/payment_types.json': [
        { id: 5, name: 'Efectivo', state: 0 },
        { id: 14, name: 'WEB POS', state: 0 },
      ],
      '/price_lists.json': [
        { id: 4, name: 'A', state: 0 },
        { id: 22, name: 'B', state: 0 },
      ],
      '/taxes.json': [{ id: 1, percentage: 18, code: '1000', state: 0 }],
      '/users.json': [{ id: 8, firstName: 'VENDEDOR WEB', lastName: 'WEB', state: 0 }],
    };
    const { http, env } = httpWith(sinNombres, {
      BSALE_DOC_TYPE_RECOJO_NAME: 'X',
      BSALE_DOC_TYPE_ENVIO_NAME: 'Y',
      BSALE_OFFICE_ID: '3',
      BSALE_PAYMENT_TYPE_ID: '14',
      BSALE_PRICE_LIST_ID: '4',
    } as NodeJS.ProcessEnv);
    const service = new BsaleInstanceMetadataService(http, env);

    const profile = await service.resolve();

    expect(profile.docTypeRecojo).toBe(7); // por nombre configurado
    expect(profile.docTypeEnvio).toBe(8);
    expect(profile.officeId).toBe(3); // env validado (2 queda fuera: no es el id pedido)
    expect(profile.paymentTypeId).toBe(14);
    expect(profile.priceListId).toBe(4);
  });

  it('sin coincidencia posible lanza BsaleConfigError: nunca adivina un id', async () => {
    const multiples = {
      '/document_types.json': [
        { id: 7, name: 'A', state: 0 },
        { id: 8, name: 'B', state: 0 },
      ],
      '/offices.json': [
        { id: 2, name: 'Sur', state: 0 },
        { id: 3, name: 'Norte', state: 0 },
      ],
      '/payment_types.json': [
        { id: 5, name: 'Yape', state: 0 },
        { id: 6, name: 'Plin', state: 0 },
      ],
      '/price_lists.json': [
        { id: 4, name: 'A', state: 0 },
        { id: 22, name: 'B', state: 0 },
      ],
      '/taxes.json': [{ id: 1, percentage: 18, code: '1000', state: 0 }],
      '/users.json': [],
    };
    const { http, env } = httpWith(multiples);
    const service = new BsaleInstanceMetadataService(http, env);

    await expect(service.resolve()).rejects.toThrow(BsaleConfigError);
    await expect(service.resolve()).rejects.toThrow('BSALE_CONFIG_UNRESOLVED');
  });

  it('si la colección no existe (404) valida el id de entorno por GET simple; sin id o con id inexistente → error honesto', async () => {
    const { http, env } = httpWith(
      { '/document_types.json': [{ id: 88, name: 'BOLETA BSALE PRUEBA', state: 0 }] },
      { BSALE_OFFICE_ID: '3', BSALE_PRICE_LIST_ID: '22', BSALE_PAYMENT_TYPE_ID: '1' } as NodeJS.ProcessEnv,
    );
    const service = new BsaleInstanceMetadataService(http, env);

    const profile = await service.resolve();
    expect(profile.officeId).toBe(3);
    expect(profile.priceListId).toBe(22);
    expect(profile.paymentTypeId).toBe(1);

    // Id de entorno que la instancia NO tiene (GET simple 404) → nunca se emite a ciegas
    const failingHttp = {
      get: jest.fn(async (path: string) => {
        if (path.startsWith('/document_types.json')) {
          return { count: 1, items: [{ id: 88, name: 'BOLETA BSALE PRUEBA', state: 0 }] };
        }
        throw new Error('BSALE_HTTP_ERROR: 404 Not Found | {"error":"not found"}');
      }),
    } as unknown as jest.Mocked<BsaleHttpClient>;
    const bad = new BsaleInstanceMetadataService(failingHttp, {
      BSALE_OFFICE_ID: '999',
    } as NodeJS.ProcessEnv);
    await expect(bad.resolve()).rejects.toThrow('no existe/activo');

    const sinEnv = new BsaleInstanceMetadataService(http, {});
    await expect(sinEnv.resolve()).rejects.toThrow('BSALE_CONFIG_UNRESOLVED');
  });

  it('cachea el perfil resuelto (una sola tanda de lecturas por corrida)', async () => {
    const { http, env, get } = httpWith(PRODUCTION);
    const service = new BsaleInstanceMetadataService(http, env);

    await service.resolve();
    const callsAfterFirst = get.mock.calls.length;
    await service.resolve();

    expect(get.mock.calls.length).toBe(callsAfterFirst);
  });
});
