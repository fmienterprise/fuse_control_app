import {
  BsaleErpAdapter,
  BsaleHttpClient,
  BSALE_READ_MIN_INTERVAL_MS,
} from './bsale-erp.adapter';
import { BsaleEmissionProfile } from './bsale-emission-profile';
import { DniValidatorPort } from '../../ports/dni-validation.port';

// Perfil de instancia para las pruebas (los ids los decide el descubrimiento;
// aquí se inyecta el perfil de un mundo donde ya se emitió con éxito).
const DEMO_PROFILE: BsaleEmissionProfile = {
  docTypeRecojo: 88,
  docTypeEnvio: 88,
  officeId: 1,
  sellerId: undefined,
  priceListId: 22,
  paymentTypeId: 1,
  taxId: '[1]',
};

describe('BsaleErpAdapter (TDD Suite — Paginación limit=50 & Oficina 3)', () => {
  let adapter: BsaleErpAdapter;
  let mockHttpClient: jest.Mocked<BsaleHttpClient>;

  beforeEach(() => {
    mockHttpClient = {
      get: jest.fn(),
      post: jest.fn(),
    };
    adapter = new BsaleErpAdapter(mockHttpClient, DEMO_PROFILE);
  });

  it('debe paginar correctamente con limit=50 cuando el catálogo supera 50 registros', async () => {
    // Página 1: 50 items (del 1 al 50)
    const page1Items = Array.from({ length: 50 }, (_, i) => ({
      variant: { id: i + 1 },
      quantity: 10,
      quantityReserved: 2,
      quantityAvailable: 8,
    }));

    // Página 2: 20 items (del 51 al 70)
    const page2Items = Array.from({ length: 20 }, (_, i) => ({
      variant: { id: i + 51 },
      quantity: 5,
      quantityReserved: 1,
      quantityAvailable: 4,
    }));

    mockHttpClient.get
      .mockResolvedValueOnce({ items: page1Items, count: 70 })
      .mockResolvedValueOnce({ items: page2Items, count: 70 });

    const stocks = await adapter.fetchOfficeStocks(3);

    expect(stocks).toHaveLength(70);
    expect(mockHttpClient.get).toHaveBeenCalledTimes(2);
    expect(mockHttpClient.get).toHaveBeenNthCalledWith(
      1,
      '/stocks.json?officeid=3&limit=50&offset=0',
    );
    expect(mockHttpClient.get).toHaveBeenNthCalledWith(
      2,
      '/stocks.json?officeid=3&limit=50&offset=50',
    );
    expect(stocks[0].variantId).toBe(1);
    expect(stocks[0].quantityAvailable).toBe(8);
    expect(stocks[69].variantId).toBe(70);
    expect(stocks[69].quantityAvailable).toBe(4);
  });

  it('debe excluir variantes no comerciales de servicio de envío (453 y 454)', async () => {
    mockHttpClient.get.mockResolvedValueOnce({
      items: [
        { variant: { id: 1563 }, quantity: 14, quantityReserved: 0, quantityAvailable: 14 },
        { variant: { id: 453 }, quantity: 999, quantityReserved: 0, quantityAvailable: 999 }, // Flete Lima
        { variant: { id: 454 }, quantity: 999, quantityReserved: 0, quantityAvailable: 999 }, // Flete Prov
      ],
      count: 3,
    });

    const stocks = await adapter.fetchOfficeStocks(3);

    expect(stocks).toHaveLength(1);
    expect(stocks[0].variantId).toBe(1563);
  });

  it('debe calcular quantityAvailable = quantity - quantityReserved si el endpoint lo omite', async () => {
    mockHttpClient.get.mockResolvedValueOnce({
      items: [
        { variant: { id: 1140 }, quantity: 5, quantityReserved: 2 }, // Sin quantityAvailable explícito
      ],
      count: 1,
    });

    const stocks = await adapter.fetchOfficeStocks(3);

    expect(stocks[0].quantityAvailable).toBe(3); // 5 - 2 = 3
  });

  describe('Emisión de Documentos de Venta (emitSalesDocument)', () => {
    // Perfil DEMO por defecto (CPN 18618): mismos ids que
    // scripts/run-sandbox-verification.ts TAREA 3.
    const validPayload = {
      documentTypeId: 88, // BOLETA BSALE PRUEBA (DEMO)
      officeId: 1,        // Lima
      priceListId: 22,    // Lista Base
      paymentTypeId: 1,   // Efectivo (script DEMO)
      dispatch: 0,        // dispatch=0
      salesId: 'SHOPIFY-6190482190',
      clientId: 9012,
      details: [
        { variantId: 1563, quantity: 1, netUnitValue: 134.745762711864, discount: 0, taxId: '[1]' },
        { variantId: 453, quantity: 1, netUnitValue: 10.169491525424, discount: 0, taxId: '[1]' },
      ],
      totalAmountPen: 171.0,
    };

    it('debe emitir exitosamente el documento a POST /v1/documents.json cuando cumple el scope estricto', async () => {
      mockHttpClient.post.mockResolvedValueOnce({
        id: 89412,
        salesId: 'SHOPIFY-6190482190',
        serialNumber: 'TK08-1066',
      });

      const res = await adapter.emitSalesDocument(validPayload as any);

      expect(res.documentId).toBe(89412);
      expect(res.salesId).toBe('SHOPIFY-6190482190');
      expect(res.serialNumber).toBe('TK08-1066');
      expect(mockHttpClient.post).toHaveBeenCalledWith(
        '/documents.json',
        expect.objectContaining({
          documentTypeId: 88,
          officeId: 1,
          priceListId: 22,
          dispatch: 0,
          salesId: 'SHOPIFY-6190482190',
          declareSii: 0,
        }),
      );
      // El DEMO no envía sellerId (el script de verificación lo omite)
      expect(mockHttpClient.post.mock.calls[0][1].sellerId).toBeUndefined();
    });

    it.each([
      'SHOPIFY-6190482190-R1',
      'SHOPIFY-6190482190-R2',
      'SHOPIFY-6190482190-R10',
      'BSALE-18076-R1',
      'BSALE-18197-R10',
    ])(
      'S10: acepta el salesId de reemisión %s sin cambiar el resto del payload',
      async (salesId) => {
        mockHttpClient.post.mockResolvedValueOnce({ id: 89413, salesId });

        const res = await adapter.emitSalesDocument({ ...validPayload, salesId } as any);

        expect(res.salesId).toBe(salesId);
        expect(mockHttpClient.post).toHaveBeenCalledWith(
          '/documents.json',
          expect.objectContaining({ salesId }),
        );
      },
    );

    it.each([
      'SHOPIFY-6190482190-R0',
      'SHOPIFY-6190482190-R01',
      'SHOPIFY-6190482190-R-1',
      'SHOPIFY-6190482190-R1-R2',
      'SHOPIFY-6190482190-R1x',
      'SHOPIFY-6190482190-r1',
      'SHOPIFY-6190482190-R',
      'SHOPIFY-0-R1',
      'BSALE-0-R1',
      'BSALE-18076-R01',
    ])('S10: rechaza el salesId malformado %s sin hacer POST', async (salesId) => {
      await expect(
        adapter.emitSalesDocument({ ...validPayload, salesId } as any),
      ).rejects.toThrow('WRITE_SCOPE_VIOLATION');
      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    it('debe rechazar con WRITE_SCOPE_VIOLATION cualquier id fuera del perfil DEMO configurado', async () => {
      await expect(
        adapter.emitSalesDocument({ ...validPayload, officeId: 9 } as any),
      ).rejects.toThrow('WRITE_SCOPE_VIOLATION');

      await expect(
        adapter.emitSalesDocument({ ...validPayload, priceListId: 4 } as any), // lista de producción
      ).rejects.toThrow('WRITE_SCOPE_VIOLATION');

      await expect(
        adapter.emitSalesDocument({ ...validPayload, paymentTypeId: 14 } as any), // pago producción
      ).rejects.toThrow('WRITE_SCOPE_VIOLATION');

      await expect(
        adapter.emitSalesDocument({ ...validPayload, documentTypeId: 50 } as any), // doc producción
      ).rejects.toThrow('WRITE_SCOPE_VIOLATION');

      await expect(
        adapter.emitSalesDocument({ ...validPayload, sellerId: 8 } as any), // vendedor sin configurar
      ).rejects.toThrow('WRITE_SCOPE_VIOLATION');

      await expect(
        adapter.emitSalesDocument({ ...validPayload, dispatch: 1 } as any),
      ).rejects.toThrow('WRITE_SCOPE_VIOLATION');

      await expect(
        adapter.emitSalesDocument({ ...validPayload, salesId: 'INVALID-ID' } as any),
      ).rejects.toThrow('WRITE_SCOPE_VIOLATION');
    });

    it('acepta los ids internos de Samir (49/50, oficina 3, vendedor 8, lista 4, pago 14) con perfil de producción', async () => {
      const productionAdapter = new BsaleErpAdapter(mockHttpClient, {
        docTypeRecojo: 49,
        docTypeEnvio: 50,
        officeId: 3,
        sellerId: 8,
        priceListId: 4,
        paymentTypeId: 14,
        taxId: '[1]',
      });
      mockHttpClient.post.mockResolvedValueOnce({ id: 90001 });

      const res = await productionAdapter.emitSalesDocument({
        ...validPayload,
        documentTypeId: 49,
        officeId: 3,
        sellerId: 8,
        priceListId: 4,
        paymentTypeId: 14,
      } as any);

      expect(res.documentId).toBe(90001);
      expect(mockHttpClient.post).toHaveBeenCalledWith(
        '/documents.json',
        expect.objectContaining({
          documentTypeId: 49,
          officeId: 3,
          sellerId: 8,
          priceListId: 4,
          payments: [expect.objectContaining({ paymentTypeId: 14 })],
        }),
      );
    });

    it('corrige SOLO la lista de precios deshabilitada reintentando sin priceListId (400 = sin documento creado)', async () => {
      mockHttpClient.post
        .mockRejectedValueOnce(
          new Error(
            'BSALE_HTTP_ERROR: 400  | {"error":"disabled price list. this is not allowed when creating new documents","errorCode":null}',
          ),
        )
        .mockResolvedValueOnce({ id: 89413 });

      const res = await adapter.emitSalesDocument(validPayload);

      expect(res.documentId).toBe(89413);
      expect(mockHttpClient.post).toHaveBeenCalledTimes(2);
      expect(mockHttpClient.post.mock.calls[1][1]).not.toHaveProperty('priceListId');
      expect(mockHttpClient.post.mock.calls[1][1]).toHaveProperty('documentTypeId', 88);
    });

    it('NO reintenta ante otros rechazos 400: el POST a BSale sigue siendo único', async () => {
      mockHttpClient.post.mockRejectedValueOnce(
        new Error('BSALE_HTTP_ERROR: 400  | {"error":"invalid variant","errorCode":null}'),
      );

      await expect(adapter.emitSalesDocument(validPayload)).rejects.toThrow('POST_AMBIGUOUS');
      expect(mockHttpClient.post).toHaveBeenCalledTimes(1);
    });

    // ── Boleta/ticket limpio: nunca imprime observaciones en `details[].comment` ──
    it('NO incluye `comment` en `details` ni en la raíz aunque el input traiga observaciones (boleta limpia)', async () => {
      mockHttpClient.post.mockResolvedValueOnce({ id: 89412 });

      await adapter.emitSalesDocument({
        ...validPayload,
        comment: 'OBSERVACIONES: Unir 1724 con 1725 — Samir (Dirección FUSE) 23/11/2026',
      } as any);

      const posted = mockHttpClient.post.mock.calls[0][1];
      posted.details.forEach((d: any) => expect(d).not.toHaveProperty('comment'));
      expect(Object.keys(posted).sort()).not.toContain('comment');
    });

    it('NO agrega la clave `comment` al detalle cuando el pedido no tiene observaciones', async () => {
      mockHttpClient.post.mockResolvedValueOnce({ id: 89412 });

      await adapter.emitSalesDocument(validPayload as any);

      const posted = mockHttpClient.post.mock.calls[0][1];
      posted.details.forEach((d: any) => expect(d).not.toHaveProperty('comment'));
    });
  });

  describe('Resolución de cliente BSale (resolveOrCreateClient)', () => {
    it('debe devolver el cliente existente buscando por código DNI/RUC (sin crear)', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        items: [{ id: 9012, code: '60749888', state: 0, commerciallyBlocked: 0 }],
      });

      const clientId = await adapter.resolveOrCreateClient({
        code: '60749888',
        name: 'María Fernanda Ríos',
      });

      expect(clientId).toBe(9012);
      expect(mockHttpClient.get).toHaveBeenCalledWith('/clients.json?code=60749888');
      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    it('S1: no crea el cliente cuando el DNI/RUC no existe en BSale y nadie lo validó (manda a revisión)', async () => {
      mockHttpClient.get.mockResolvedValueOnce({ items: [] });

      await expect(
        adapter.resolveOrCreateClient({
          code: '72471355',
          name: 'Jair Guissephy Puekas',
        }),
      ).rejects.toThrow('CLIENT_DNI_UNVERIFIED');

      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    it('S1: crea el cliente solo cuando el operador confirmó manualmente los datos (skipDniLookup)', async () => {
      mockHttpClient.get.mockResolvedValueOnce({ items: [] });
      mockHttpClient.post.mockResolvedValueOnce({ id: 4242 });

      const clientId = await adapter.resolveOrCreateClient({
        code: '72471355',
        name: 'Jair Guissephy Puekas',
        skipDniLookup: true,
      });

      expect(clientId).toBe(4242);
      expect(mockHttpClient.post).toHaveBeenCalledWith('/clients.json',
        expect.objectContaining({ code: '72471355', firstName: 'Jair Guissephy', lastName: 'Puekas' }));
    });

    it('debe rechazar sin tocar BSale si el pedido no tiene DNI/RUC válido', async () => {
      await expect(
        adapter.resolveOrCreateClient({ code: '', name: 'Sin documento' }),
      ).rejects.toThrow('CLIENT_DNI_INVALID');

      expect(mockHttpClient.get).not.toHaveBeenCalled();
      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    it('resolveOrCreateClient lanza AMBIGUOUS_CLIENT con dos clientes del mismo codigo y NO hace POST de alta', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        items: [
          { id: 9012, code: '72849102', state: 0, commerciallyBlocked: 0 },
          { id: 9099, code: '72849102', state: 0, commerciallyBlocked: 0 },
        ],
      });

      await expect(
        adapter.resolveOrCreateClient({
          code: '72849102',
          name: 'Cliente Duplicado',
        }),
      ).rejects.toThrow('AMBIGUOUS_CLIENT');

      expect(mockHttpClient.get).toHaveBeenCalledTimes(1);
      expect(mockHttpClient.get).toHaveBeenCalledWith('/clients.json?code=72849102');
      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    it('resolveOrCreateClient rechaza el DNI 00000000 con CLIENT_DNI_INVALID y NO consulta ni crea cliente', async () => {
      await expect(
        adapter.resolveOrCreateClient({
          code: '00000000',
          name: 'DNI Invalido Placeholder',
        }),
      ).rejects.toThrow('CLIENT_DNI_INVALID');

      expect(mockHttpClient.get).not.toHaveBeenCalled();
      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    it('S1: coincidencias parciales no cuentan como DNI verificado: no hay alta y el pedido va a revisión', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        items: [{ id: 9001, code: '72849102999', state: 0, commerciallyBlocked: 0 }],
      });

      await expect(
        adapter.resolveOrCreateClient({
          code: '72849102',
          name: 'Carlos Ramirez',
        }),
      ).rejects.toThrow('CLIENT_DNI_UNVERIFIED');

      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    it('resolveOrCreateClient selecciona la unica coincidencia exacta cuando BSale mezcla otros codigos en items', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        items: [
          { id: 9001, code: '2055566677799', state: 0, commerciallyBlocked: 0 },
          { id: 9055, code: ' 20555666777 ', state: 0, commerciallyBlocked: 0 },
        ],
      });

      const clientId = await adapter.resolveOrCreateClient({
        code: '20555666777',
        name: 'Comercial Andina SAC',
      });

      expect(clientId).toBe(9055);
      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    it('no-regresion SHOPIFY: items no-arreglo se tratan como 0 coincidencias y NO se da de alta sin validación', async () => {
      mockHttpClient.get.mockResolvedValueOnce({ items: null as any });

      await expect(
        adapter.resolveOrCreateClient({
          code: '74125896',
          name: 'Lucia Paredes',
        }),
      ).rejects.toThrow('CLIENT_DNI_UNVERIFIED');

      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    it('no-regresion SHOPIFY: resolveOrCreateClient rechaza con CLIENT_INACTIVE cuando la coincidencia exacta esta bloqueada o inactiva', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        items: [{ id: 9012, code: '60749888', state: 1, commerciallyBlocked: 0 }],
      });

      await expect(
        adapter.resolveOrCreateClient({ code: '60749888', name: 'Cliente Inactivo' }),
      ).rejects.toThrow('CLIENT_INACTIVE');
      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    it('no-regresion SHOPIFY: resolveOrCreateClient propaga CLIENT_LOOKUP_FAILED ante fallo HTTP sin intentar alta', async () => {
      mockHttpClient.get.mockRejectedValueOnce(
        new Error('BSALE_HTTP_ERROR: 502 Bad Gateway | upstream error'),
      );

      await expect(
        adapter.resolveOrCreateClient({ code: '60749888', name: 'Cliente Red Caida' }),
      ).rejects.toThrow('CLIENT_LOOKUP_FAILED');
      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    it('S5: cuando DNI_LOOKUP_API_URL está configurado y RENIEC encuentra al cliente, usa el nombre oficial al crear en BSale', async () => {
      const prevUrl = process.env.DNI_LOOKUP_API_URL;
      const prevToken = process.env.DNI_LOOKUP_API_TOKEN;
      process.env.DNI_LOOKUP_API_URL = 'https://api.reniec.test/v1/dni?numero={dni}';
      process.env.DNI_LOOKUP_API_TOKEN = 'secret-reniec-token';
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            nombres: 'MARIA FERNANDA',
            apellidoPaterno: 'RIOS',
            apellidoMaterno: 'PEREZ',
          },
        }),
      } as any);

      try {
        mockHttpClient.get.mockResolvedValueOnce({ items: [] });
        mockHttpClient.post.mockResolvedValueOnce({ id: 7777 });

        const clientId = await adapter.resolveOrCreateClient({
          code: '72471355',
          name: 'mafer shopify',
        });

        expect(clientId).toBe(7777);
        expect(fetchSpy).toHaveBeenCalledWith(
          'https://api.reniec.test/v1/dni?numero=72471355',
          expect.objectContaining({
            method: 'GET',
            headers: expect.objectContaining({
              Accept: 'application/json',
              Authorization: 'Bearer secret-reniec-token',
            }),
          }),
        );
        expect(mockHttpClient.post).toHaveBeenCalledWith(
          '/clients.json',
          expect.objectContaining({
            code: '72471355',
            firstName: 'MARIA FERNANDA',
            lastName: 'RIOS PEREZ',
            state: 0,
          }),
        );
      } finally {
        fetchSpy.mockRestore();
        if (prevUrl === undefined) delete process.env.DNI_LOOKUP_API_URL;
        else process.env.DNI_LOOKUP_API_URL = prevUrl;
        if (prevToken === undefined) delete process.env.DNI_LOOKUP_API_TOKEN;
        else process.env.DNI_LOOKUP_API_TOKEN = prevToken;
      }
    });

    it('S5: cuando RENIEC responde 404 (menor o DNI inexistente), lanza CLIENT_DNI_UNVERIFIED y NO crea cliente en BSale', async () => {
      const prevUrl = process.env.DNI_LOOKUP_API_URL;
      process.env.DNI_LOOKUP_API_URL = 'https://api.reniec.test/v1/dni/';
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({ message: 'not found' }),
      } as any);

      try {
        mockHttpClient.get.mockResolvedValueOnce({ items: [] });

        await expect(
          adapter.resolveOrCreateClient({
            code: '78901234',
            name: 'Cliente Menor',
          }),
        ).rejects.toThrow('CLIENT_DNI_UNVERIFIED');

        expect(fetchSpy).toHaveBeenCalledWith(
          'https://api.reniec.test/v1/dni/78901234',
          expect.anything(),
        );
        expect(mockHttpClient.post).not.toHaveBeenCalled();
      } finally {
        fetchSpy.mockRestore();
        if (prevUrl === undefined) delete process.env.DNI_LOOKUP_API_URL;
        else process.env.DNI_LOOKUP_API_URL = prevUrl;
      }
    });

    it('S1: con verificador oficial configurado y veredicto VALID, crea el cliente en BSale con el nombre oficial', async () => {
      const validator: DniValidatorPort = {
        isConfigured: () => true,
        validate: jest.fn(async () => ({
          dni: '42918336',
          status: 'VALID' as const,
          payload: {
            nombres: 'MERY RICSI',
            apellidoPaterno: 'CRUZ',
            apellidoMaterno: 'ESPINOZA',
          },
          source: 'test',
          checkedAt: '2026-12-16T00:00:00.000Z',
        })),
      };
      const adapterWithValidator = new BsaleErpAdapter(mockHttpClient, undefined, validator);
      mockHttpClient.get.mockResolvedValueOnce({ items: [] });
      mockHttpClient.post.mockResolvedValueOnce({ id: 9911 });

      const clientId = await adapterWithValidator.resolveOrCreateClient({
        code: '42918336',
        name: 'mery shopper',
      });

      expect(clientId).toBe(9911);
      expect(mockHttpClient.post).toHaveBeenCalledWith(
        '/clients.json',
        expect.objectContaining({
          code: '42918336',
          firstName: 'MERY RICSI',
          lastName: 'CRUZ ESPINOZA',
          state: 0,
        }),
      );
    });

    it('S2: veredicto NOT_FOUND (menor de edad o DNI inexistente) → CLIENT_DNI_UNVERIFIED y NO crea cliente', async () => {
      const validator: DniValidatorPort = {
        isConfigured: () => true,
        validate: jest.fn(async () => ({
          dni: '61906826',
          status: 'NOT_FOUND' as const,
          payload: null,
          source: 'test',
          checkedAt: '2026-12-16T00:00:00.000Z',
        })),
      };
      const adapterWithValidator = new BsaleErpAdapter(mockHttpClient, undefined, validator);
      mockHttpClient.get.mockResolvedValueOnce({ items: [] });

      await expect(
        adapterWithValidator.resolveOrCreateClient({ code: '61906826', name: 'Dilan Contreras' }),
      ).rejects.toThrow('CLIENT_DNI_UNVERIFIED');
      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    it('S3: un veredicto cacheado se reutiliza sin volver a consultar al registro oficial', async () => {
      const validator: DniValidatorPort = {
        isConfigured: () => true,
        validate: jest.fn(async () => ({
          dni: '42918336',
          status: 'VALID' as const,
          payload: {
            nombres: 'MERY RICSI',
            apellidoPaterno: 'CRUZ',
            apellidoMaterno: 'ESPINOZA',
          },
          source: 'cache',
          checkedAt: '2026-12-16T00:00:00.000Z',
        })),
      };
      const fetchSpy = jest.spyOn(global, 'fetch');
      const adapterWithValidator = new BsaleErpAdapter(mockHttpClient, undefined, validator);
      mockHttpClient.get.mockResolvedValueOnce({ items: [] });
      mockHttpClient.post.mockResolvedValueOnce({ id: 9912 });

      try {
        await adapterWithValidator.resolveOrCreateClient({
          code: '42918336',
          name: 'mery shopper',
        });

        expect(fetchSpy).not.toHaveBeenCalled();
        expect(mockHttpClient.post).toHaveBeenCalledWith(
          '/clients.json',
          expect.objectContaining({ firstName: 'MERY RICSI', lastName: 'CRUZ ESPINOZA' }),
        );
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('S5: skipDniLookup=true omite la consulta RENIEC para override manual y crea el cliente con el nombre verificado', async () => {
      const prevUrl = process.env.DNI_LOOKUP_API_URL;
      process.env.DNI_LOOKUP_API_URL = 'https://api.reniec.test/v1/dni/';
      const fetchSpy = jest.spyOn(global, 'fetch');

      try {
        mockHttpClient.get.mockResolvedValueOnce({ items: [] });
        mockHttpClient.post.mockResolvedValueOnce({ id: 8888 });

        const clientId = await adapter.resolveOrCreateClient({
          code: '78901234',
          name: 'Mateo Quispe Vargas',
          skipDniLookup: true,
        });

        expect(clientId).toBe(8888);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(mockHttpClient.post).toHaveBeenCalledWith(
          '/clients.json',
          expect.objectContaining({
            code: '78901234',
            firstName: 'Mateo Quispe',
            lastName: 'Vargas',
            state: 0,
          }),
        );
      } finally {
        fetchSpy.mockRestore();
        if (prevUrl === undefined) delete process.env.DNI_LOOKUP_API_URL;
        else process.env.DNI_LOOKUP_API_URL = prevUrl;
      }
    });

    it('S5: rechaza con CLIENT_NAME_MISSING si el nombre está vacío o es solo numérico y NO crea cliente', async () => {
      mockHttpClient.get.mockResolvedValueOnce({ items: [] });
      await expect(
        adapter.resolveOrCreateClient({ code: '72471355', name: '   ', skipDniLookup: true }),
      ).rejects.toThrow('CLIENT_NAME_MISSING');

      mockHttpClient.get.mockResolvedValueOnce({ items: [] });
      await expect(
        adapter.resolveOrCreateClient({ code: '72471355', name: '123456', skipDniLookup: true }),
      ).rejects.toThrow('CLIENT_NAME_MISSING');

      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    it('T24: resolveOrCreateClientWithName retorna el nombre real de BSale cuando el cliente ya existe', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        items: [
          {
            id: 9012,
            code: '60749888',
            firstName: 'MARIA FERNANDA',
            lastName: 'RIOS PEREZ',
            state: 0,
          },
        ],
      });

      const res = await (adapter as any).resolveOrCreateClientWithName({
        code: '60749888',
        name: 'mafer shopify',
      });

      expect(res).toEqual({
        clientId: 9012,
        resolvedName: 'MARIA FERNANDA RIOS PEREZ',
      });
      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    it('T24: resolveOrCreateClientWithName retorna el nombre validado por RENIEC cuando crea el cliente', async () => {
      const prevUrl = process.env.DNI_LOOKUP_API_URL;
      process.env.DNI_LOOKUP_API_URL = 'https://api.reniec.test/v1/dni/';
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            nombres: 'CARLOS ALBERTO',
            apellidoPaterno: 'MENDOZA',
            apellidoMaterno: 'QUISPE',
          },
        }),
      } as any);

      try {
        mockHttpClient.get.mockResolvedValueOnce({ items: [] });
        mockHttpClient.post.mockResolvedValueOnce({ id: 7788 });

        const res = await (adapter as any).resolveOrCreateClientWithName({
          code: '72471355',
          name: 'carlos shopify',
        });

        expect(res).toEqual({
          clientId: 7788,
          resolvedName: 'CARLOS ALBERTO MENDOZA QUISPE',
        });
      } finally {
        fetchSpy.mockRestore();
        if (prevUrl === undefined) delete process.env.DNI_LOOKUP_API_URL;
        else process.env.DNI_LOOKUP_API_URL = prevUrl;
      }
    });

    it('T25: resolveOrCreateClientWithName lanza CLIENT_DNI_UNVERIFIED si RENIEC responde 404 y no crea cliente', async () => {
      const prevUrl = process.env.DNI_LOOKUP_API_URL;
      process.env.DNI_LOOKUP_API_URL = 'https://api.reniec.test/v1/dni/';
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({ message: 'not found' }),
      } as any);

      try {
        mockHttpClient.get.mockResolvedValueOnce({ items: [] });

        await expect(
          (adapter as any).resolveOrCreateClientWithName({
            code: '78901234',
            name: 'Cliente Inexistente',
          }),
        ).rejects.toThrow('CLIENT_DNI_UNVERIFIED');
        expect(mockHttpClient.post).not.toHaveBeenCalled();
      } finally {
        fetchSpy.mockRestore();
        if (prevUrl === undefined) delete process.env.DNI_LOOKUP_API_URL;
        else process.env.DNI_LOOKUP_API_URL = prevUrl;
      }
    });
  });

  describe('Espejo de observaciones al documento (addDocumentComment)', () => {
    it('debe escribir el comentario vía PUT /documents/:id.json con el cuerpo actual fusionado (RES-CLI-002)', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        id: 65773,
        number: 329,
        token: '1dab2d91f96d',
        document_type: { id: 88 },
        office: { id: 1 },
        client: { id: 9012 },
        priceList: { id: 22 },
        salesId: 'SHOPIFY-19007617106020',
        declareSii: 0,
        dispatch: 0,
        details: {
          href: 'https://api.bsale.io/v1/documents/65773/details.json',
        },
        payments: {
          href: 'https://api.bsale.io/v1/documents/65773/payments.json',
        },
      });
      mockHttpClient.put = jest.fn().mockResolvedValueOnce({ id: 65773, comment: 'ok' });

      await adapter.addDocumentComment(65773, 'Unir con el pedido 1725');

      expect(mockHttpClient.put).toHaveBeenCalledWith('/documents/65773.json',
        expect.objectContaining({
          comment: 'Unir con el pedido 1725',
          // Contrato verificado en vivo (BSale 18618): el PUT exige
          // `documentToken` + `number`; sin `documentToken` responde
          // 400 "In data there is no document token or number".
          documentToken: '1dab2d91f96d',
          // El API exige token o number en el body (RES-CLI-002)
          token: '1dab2d91f96d',
          number: 329,
          officeId: 1,
          clientId: 9012,
          priceListId: 22,
          salesId: 'SHOPIFY-19007617106020',
        }),
      );
      // details/payments del GET son sub-recursos (objeto href), no se reenvían
      expect((mockHttpClient.put as jest.Mock).mock.calls[0][1]).not.toHaveProperty('details');
      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    it('cae al atributo dinámico POST /documents/:id/attributes.json si el PUT es rechazado (RES-CLI-002)', async () => {
      mockHttpClient.get.mockResolvedValueOnce({ id: 65773 });
      mockHttpClient.put = jest.fn().mockRejectedValueOnce(
        new Error('BSALE_HTTP_ERROR: 400  | {"error":"bad request"}'),
      );
      mockHttpClient.post.mockResolvedValueOnce({
        id: 12,
        name: 'OBSERVACION_FUSE',
        value: 'Cliente pide factura',
      });

      await adapter.addDocumentComment(65773, 'Cliente pide factura');

      // El PUT es SIEMPRE el primer intento; el atributo es el respaldo.
      expect(mockHttpClient.put).toHaveBeenCalledTimes(1);
      expect(mockHttpClient.post).toHaveBeenCalledWith('/documents/65773/attributes.json', {
        name: 'OBSERVACION_FUSE',
        value: 'Cliente pide factura',
      });
    });

    it('NO llama al atributo dinámico cuando el PUT es aceptado', async () => {
      mockHttpClient.get.mockResolvedValueOnce({ id: 65773, token: 'abc', number: 7 });
      mockHttpClient.put = jest.fn().mockResolvedValueOnce({ id: 65773 });

      await adapter.addDocumentComment(65773, 'Solo PUT');

      expect(mockHttpClient.put).toHaveBeenCalledTimes(1);
      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    it('debe fallar con COMMENT_MIRROR_FAILED detallando cada intento', async () => {
      mockHttpClient.get.mockResolvedValue({ id: 65773 });
      mockHttpClient.put = jest.fn().mockRejectedValue(
        new Error('BSALE_HTTP_ERROR: 405 Method Not Allowed | '),
      );
      mockHttpClient.post.mockRejectedValue(new Error('BSALE_HTTP_ERROR: 404 Not Found | '));

      await expect(adapter.addDocumentComment(65773, 'Texto')).rejects.toThrow(
        'COMMENT_MIRROR_FAILED',
      );
      await expect(adapter.addDocumentComment(65773, 'Texto')).rejects.toThrow(
        'PUT /documents/65773.json',
      );
      await expect(adapter.addDocumentComment(65773, 'Texto')).rejects.toThrow(
        'POST /documents/65773/attributes.json',
      );
      await expect(adapter.addDocumentComment(65773, 'Texto')).rejects.toThrow(
        'OBSERVACION_FUSE',
      );
    });

    it('debe ignorar comentarios vacíos sin llamar a BSale', async () => {
      await adapter.addDocumentComment(65773, '   ');
      expect(mockHttpClient.get).not.toHaveBeenCalled();
      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });
  });

  /**
   * T24 — Espejo al REGISTRO DEL CLIENTE (respaldo post-emisión).
   * Regla real de BSale: los documentos emitidos no son editables
   * (400 «The requested document is not editable», verificado en vivo), así
   * que la traza de observaciones de una orden YA emitida vive en el `note`
   * del cliente vía `PUT /v1/clients/{id}.json` (fetch-merge, RES-CLI-002).
   */
  describe('Espejo de observaciones al cliente (addClientNote — T24)', () => {
    it('resuelve el cliente por código exacto, fusiona el note y hace PUT /clients/:id.json', async () => {
      mockHttpClient.get
        .mockResolvedValueOnce({
          items: [
            { id: 9013, code: '721889440' },
            { id: 9012, code: '72188944' },
          ],
        })
        .mockResolvedValueOnce({
          id: 9012,
          firstName: 'George',
          lastName: 'Ccapa Chambi',
          code: '72188944',
          company: 'Particular',
          phone: '999999999',
          note: 'Nota previa del cliente',
          state: 0,
        });
      mockHttpClient.put = jest.fn().mockResolvedValueOnce({ id: 9012 });

      const res = await adapter.addClientNote('72188944', 'Observación de prueba T24');

      expect(mockHttpClient.get).toHaveBeenNthCalledWith(1, '/clients.json?code=72188944');
      expect(mockHttpClient.get).toHaveBeenNthCalledWith(2, '/clients/9012.json');
      expect(mockHttpClient.put).toHaveBeenCalledTimes(1);
      expect(mockHttpClient.put).toHaveBeenCalledWith('/clients/9012.json',
        expect.objectContaining({
          id: 9012,
          code: '72188944',
          firstName: 'George',
          lastName: 'Ccapa Chambi',
          // fetch-merge: la nota previa se conserva y la nueva se APENDA
          note: expect.stringMatching(
            /^Nota previa del cliente\n\[FUSE \d{2}\/\d{2}\/\d{4}\] Observación de prueba T24$/,
          ),
        }),
      );
      expect(res.clientId).toBe(9012);
      expect(res.note).toContain('Nota previa del cliente');
      expect(res.note).toContain('Observación de prueba T24');
    });

    it('sin nota previa el acumulado empieza con la entrada [FUSE fecha]', async () => {
      mockHttpClient.get
        .mockResolvedValueOnce({ items: [{ id: 9012, code: '72188944' }] })
        .mockResolvedValueOnce({ id: 9012, code: '72188944', note: '' });
      mockHttpClient.put = jest.fn().mockResolvedValueOnce({ id: 9012 });

      const res = await adapter.addClientNote('72188944', 'Primera observación');

      expect(res.note).toMatch(/^\[FUSE \d{2}\/\d{2}\/\d{4}\] Primera observación$/);
      expect(mockHttpClient.put.mock.calls[0][1].note).toBe(res.note);
    });

    it('si el PUT falla lanza COMMENT_MIRROR_FAILED con el intento detallado', async () => {
      mockHttpClient.get
        .mockResolvedValueOnce({ items: [{ id: 9012, code: '72188944' }] })
        .mockResolvedValueOnce({ id: 9012, code: '72188944', note: '' });
      mockHttpClient.put = jest.fn().mockRejectedValueOnce(
        new Error('BSALE_HTTP_ERROR: 400  | {"code":400,"errors":"bad request"}'),
      );

      const err: any = await adapter.addClientNote('72188944', 'Texto').catch((e) => e);

      expect(err.message).toContain('COMMENT_MIRROR_FAILED');
      expect(err.message).toContain('PUT /clients/9012.json');
      expect(mockHttpClient.put).toHaveBeenCalledTimes(1);
    });

    it('si ningún cliente coincide EXACTAMENTE con el código → error sin PUT', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        items: [{ id: 9013, code: '721889440' }],
      });
      mockHttpClient.put = jest.fn();

      const err: any = await adapter.addClientNote('72188944', 'Texto').catch((e) => e);

      expect(err.message).toContain('COMMENT_MIRROR_FAILED');
      expect(err.message).toContain('CLIENT_NOT_FOUND');
      expect(mockHttpClient.put).not.toHaveBeenCalled();
    });

    it('acota el note acumulado (el espejo nunca crece sin límite)', async () => {
      mockHttpClient.get
        .mockResolvedValueOnce({ items: [{ id: 9012, code: '72188944' }] })
        .mockResolvedValueOnce({ id: 9012, code: '72188944', note: 'y'.repeat(5000) });
      mockHttpClient.put = jest.fn().mockResolvedValueOnce({ id: 9012 });

      const res = await adapter.addClientNote('72188944', 'Nueva observación');

      expect(res.note.length).toBeLessThanOrEqual(2000);
      expect(res.note.endsWith('Nueva observación')).toBe(true);
    });

    it('ignora el texto vacío sin llamar a BSale', async () => {
      await expect(adapter.addClientNote('72188944', '   ')).rejects.toThrow(
        'COMMENT_MIRROR_FAILED',
      );
      expect(mockHttpClient.get).not.toHaveBeenCalled();
      expect(mockHttpClient.put).toBeUndefined();
    });
  });
});

/**
 * HU-009 CA-1 — Dirección de LECTURA sobre las superficies GET que YA existen
 * en el adaptador (documents/{id}.json + attributes + clients/{id}.json),
 * con el intervalo mínimo de lectura (rate limit de BSale) y errores tipados:
 * BSALE_READ_FAILED (fallo de lectura → hueco honesto) vs CLIENT_NOT_FOUND
 * (fuente sin nada, no es un fallo).
 */
describe('BsaleErpAdapter — HU-009 CA-1 lectura desde BSale', () => {
  let adapter: BsaleErpAdapter;
  let mockHttpClient: jest.Mocked<BsaleHttpClient>;

  beforeEach(() => {
    mockHttpClient = { get: jest.fn(), post: jest.fn() } as any;
    adapter = new BsaleErpAdapter(mockHttpClient, undefined);
  });

  it('lee comment + atributos del documento con GET expandido (inline attributes)', async () => {
    mockHttpClient.get
      .mockResolvedValueOnce({
        comment: 'Cliente llamó para cambiar la dirección',
        attributes: [
          { id: 11, dynamicAttribute: { name: 'OBSERVACIONES' }, value: 'Llamar antes de salir' },
          { id: 12, name: 'CELULAR', value: '987654321' },
        ],
      });

    const result = await adapter.readDocumentObservations(65930);

    expect(mockHttpClient.get).toHaveBeenCalledTimes(1);
    expect(mockHttpClient.get).toHaveBeenCalledWith(
      '/documents/65930.json?expand=[details,payments,attributes,client,sellers,office,documentType]',
    );
    expect(result.comment).toBe('Cliente llamó para cambiar la dirección');
    expect(result.attributes).toEqual([
      { id: 11, name: 'OBSERVACIONES', value: 'Llamar antes de salir' },
      { id: 12, name: 'CELULAR', value: '987654321' },
    ]);
    // Solo lectura: jamás un POST en este camino
    expect(mockHttpClient.post).not.toHaveBeenCalled();
  });

  it('si el sub-recurso de atributos no existe, devuelve el comentario igual (mejor-esfuerzo)', async () => {
    mockHttpClient.get
      .mockResolvedValueOnce({ comment: 'Nota en el documento' })
      .mockRejectedValueOnce(new Error('BSALE_HTTP_ERROR: 404 not found'));

    const result = await adapter.readDocumentObservations(65930);

    expect(result).toEqual({ comment: 'Nota en el documento', attributes: [] });
  });

  it('si el documento no responde → BSALE_READ_FAILED con la ruta y el error original', async () => {
    mockHttpClient.get.mockRejectedValue(new Error('BSALE_HTTP_ERROR: 429 too many requests'));

    await expect(adapter.readDocumentObservations(65930)).rejects.toThrow(
      'BSALE_READ_FAILED: GET /documents/65930.json',
    );
  });

  it('lee la nota del cliente resuelto por igualdad EXACTA de código', async () => {
    mockHttpClient.get
      .mockResolvedValueOnce({
        items: [
          { id: 9000, code: '721889441' },
          { id: 9012, code: '72188944' },
        ],
      })
      .mockResolvedValueOnce({ id: 9012, note: 'Cliente solicita cambio de horario' });

    const result = await adapter.readClientNote('72188944');

    expect(mockHttpClient.get).toHaveBeenNthCalledWith(1, '/clients.json?code=72188944');
    expect(mockHttpClient.get).toHaveBeenNthCalledWith(2, '/clients/9012.json');
    expect(result).toEqual({ clientId: 9012, note: 'Cliente solicita cambio de horario' });
  });

  it('si ningún cliente coincide exactamente → CLIENT_NOT_FOUND (fuente sin nada)', async () => {
    mockHttpClient.get.mockResolvedValueOnce({ items: [{ id: 9000, code: '721889440' }] });

    await expect(adapter.readClientNote('72188944')).rejects.toThrow('CLIENT_NOT_FOUND');
    expect(mockHttpClient.get).toHaveBeenCalledTimes(1);
  });

  it('sin DNI/RUC válido no consulta a BSale y responde BSALE_READ_FAILED', async () => {
    await expect(adapter.readClientNote('12345')).rejects.toThrow('BSALE_READ_FAILED');
    expect(mockHttpClient.get).not.toHaveBeenCalled();
  });

  it('espacia las lecturas GET con el intervalo mínimo (rate limit de BSale)', async () => {
    mockHttpClient.get
      .mockResolvedValueOnce({ comment: null })
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce({ items: [{ id: 9012, code: '72188944' }] })
      .mockResolvedValueOnce({ id: 9012, note: null });

    const started = Date.now();
    await adapter.readDocumentObservations(65930);
    await adapter.readClientNote('72188944');
    const elapsed = Date.now() - started;

    expect(mockHttpClient.get).toHaveBeenCalledTimes(4);
    // 4 lecturas → al menos 2 esperas de intervalo entre ellas
    expect(elapsed).toBeGreaterThanOrEqual(BSALE_READ_MIN_INTERVAL_MS * 2);
  });
});

describe('BsaleErpAdapter — Lectura paginada de precios de variantes (fetchVariantPrices)', () => {
  let adapter: BsaleErpAdapter;
  let mockHttpClient: jest.Mocked<BsaleHttpClient>;

  beforeEach(() => {
    mockHttpClient = { get: jest.fn(), post: jest.fn() };
    adapter = new BsaleErpAdapter(mockHttpClient, DEMO_PROFILE);
  });

  it('lee GET /variants.json paginado con expand=[product,prices]&price_list_id=<priceListId>, excluye servicios 453/454 e inactivas y extrae price y netPrice reales', async () => {
    const page1 = Array.from({ length: 50 }, (_, idx) => ({
      id: 1000 + idx,
      code: `BCK-BURG-${idx}`,
      description: idx % 3 === 0 ? 'S' : idx % 3 === 1 ? 'M' : 'L',
      state: 0,
      finalPrice: 89,
      netPrice: 75.423729,
      product: { id: 200, name: 'Hoodie Blackroot Burgundy', state: 0, stockControl: 1 },
    }));
    const page2 = [
      {
        id: 1563,
        code: '78735301722510',
        description: 'L',
        state: 0,
        salePrices: [{ variantValueWithTaxes: '149.00', variantValue: '126.271186' }],
        product: { id: 201, name: 'Jacket Redline Black', state: 0, stockControl: 1 },
      },
      {
        id: 1564,
        code: 'SIN-PRECIO-BSALE',
        description: 'M',
        state: 0,
        product: { id: 201, name: 'Jacket Redline Black', state: 0, stockControl: 1 },
      },
      {
        id: 453,
        code: 'ENV-LIMA',
        description: 'Servicio',
        state: 0,
        finalPrice: 12,
        product: { id: 100, name: 'ENVIO LIMA', state: 0, stockControl: 0 },
      },
      {
        id: 1999,
        code: 'SKU-INACTIVO',
        description: 'S',
        state: 1,
        finalPrice: 89,
        product: { id: 200, name: 'Hoodie Blackroot Burgundy', state: 0, stockControl: 1 },
      },
    ];

    mockHttpClient.get
      .mockResolvedValueOnce({ count: 54, items: page1 })
      .mockResolvedValueOnce({ count: 54, items: page2 });

    const prices = await adapter.fetchVariantPrices();

    expect(mockHttpClient.get).toHaveBeenCalledTimes(2);
    expect(mockHttpClient.get).toHaveBeenNthCalledWith(
      1,
      '/variants.json?limit=50&offset=0&expand=[product,prices]&price_list_id=22',
    );
    expect(mockHttpClient.get).toHaveBeenNthCalledWith(
      2,
      '/variants.json?limit=50&offset=50&expand=[product,prices]&price_list_id=22',
    );
    expect(mockHttpClient.post).not.toHaveBeenCalled();

    // 50 de la página 1 + 2 activas comerciales de la página 2 (excluye 453 y state=1)
    expect(prices).toHaveLength(52);
    expect(prices[0]).toEqual({
      variantId: 1000,
      productId: 200,
      productName: 'Hoodie Blackroot Burgundy',
      sku: 'BCK-BURG-0',
      description: 'S',
      price: 89,
      netPrice: 75.423729,
    });
    expect(prices[50]).toEqual({
      variantId: 1563,
      productId: 201,
      productName: 'Jacket Redline Black',
      sku: '78735301722510',
      description: 'L',
      price: 149,
      netPrice: 126.271186,
    });
    // Si BSale no trae precio para una variante → null honesto, jamás un precio inventado ni 0
    expect(prices[51]).toEqual({
      variantId: 1564,
      productId: 201,
      productName: 'Jacket Redline Black',
      sku: 'SIN-PRECIO-BSALE',
      description: 'M',
      price: null,
      netPrice: null,
    });
  });

  it('extrae precios reales desde el nodo expandido `prices` de la lista activa (shape oficial docs.bsale.dev) y devuelve null cuando la variante no tiene precio real en la lista', async () => {
    mockHttpClient.get.mockResolvedValueOnce({
      count: 3,
      items: [
        {
          id: 146421,
          code: '78735298820682',
          description: 'S',
          state: 0,
          product: { id: 1201, name: 'HOODIE BLACKROOT BURGUNDY', state: 0, stockControl: 1 },
          prices: [
            {
              href: 'https://api.bsale.io/v1/price_lists/39/details/1420267.json',
              id: 1420267,
              variantValue: 139,
              variantValueWithTaxes: 164.02,
              variant: {
                href: 'https://api.bsale.io/v1/variants/146421.json',
                id: '146421',
              },
            },
          ],
        },
        {
          id: 146534,
          code: '74016865242821',
          description: 'L',
          state: 0,
          product: { id: 1250, name: 'Pieza Secreta Dreamers Island', state: 0, stockControl: 1 },
          prices: [
            {
              href: 'https://api.bsale.io/v1/price_lists/39/details/1420405.json',
              id: 1420405,
              variantValue: 0,
              variantValueWithTaxes: 0,
              variant: {
                href: 'https://api.bsale.io/v1/variants/146534.json',
                id: '146534',
              },
            },
          ],
        },
        {
          id: 146416,
          code: '78735300741782-TEST',
          description: 'M',
          state: 0,
          product: { id: 1200, name: 'TEST_FUSE_HOODIE_BLACKROOT', state: 0, stockControl: 1 },
          prices: [
            {
              href: 'https://api.bsale.io/v1/price_lists/39/details/1420547.json',
              id: 1420547,
              variantValue: 0.8474576271186441,
              variantValueWithTaxes: 1,
              variant: {
                href: 'https://api.bsale.io/v1/variants/146416.json',
                id: '146416',
              },
            },
          ],
        },
      ],
    });

    const prices = await adapter.fetchVariantPrices();

    expect(prices).toEqual([
      {
        variantId: 146421,
        productId: 1201,
        productName: 'HOODIE BLACKROOT BURGUNDY',
        sku: '78735298820682',
        description: 'S',
        price: 139,
        netPrice: 117.79661,
      },
      {
        variantId: 146534,
        productId: 1250,
        productName: 'Pieza Secreta Dreamers Island',
        sku: '74016865242821',
        description: 'L',
        price: null,
        netPrice: null,
      },
      {
        variantId: 146416,
        productId: 1200,
        productName: 'TEST_FUSE_HOODIE_BLACKROOT',
        sku: '78735300741782-TEST',
        description: 'M',
        price: null,
        netPrice: null,
      },
    ]);
  });

  it('reintenta una vez ante fallo transitorio 429/503 y lanza BSALE_READ_FAILED si la fuente sigue caída', async () => {
    mockHttpClient.get.mockRejectedValue(new Error('BSALE_HTTP_ERROR: 503 Service Unavailable'));

    await expect(adapter.fetchVariantPrices()).rejects.toThrow(
      'BSALE_READ_FAILED: GET /variants.json',
    );
  });
});

describe('BsaleErpAdapter — Historial real de movimientos de stock (fetchStockHistory — Unidad 3a)', () => {
  let adapter: BsaleErpAdapter;
  let mockHttpClient: jest.Mocked<BsaleHttpClient>;

  beforeEach(() => {
    mockHttpClient = { get: jest.fn(), post: jest.fn() };
    adapter = new BsaleErpAdapter(mockHttpClient, DEMO_PROFILE);
  });

  it('normaliza recepciones (/stocks/receptions.json) y consumos (/stocks/consumptions.json) reales de BSale ordenados desc, respetando variantStock o balance=null', async () => {
    // 1) GET /stocks/receptions.json?limit=50&offset=0&expand=[office,details]
    // Incluye un item con details como link href (shape real de docs.bsale.dev/PE/stocks)
    // y otro con details.items expandido inline.
    mockHttpClient.get
      .mockResolvedValueOnce({
        href: 'https://api.bsale.io/v1/stocks/receptions.json',
        count: 2,
        limit: 50,
        offset: 0,
        items: [
          {
            href: 'https://api.bsale.io/v1/stocks/receptions/487.json',
            id: 487,
            admissionDate: 1583712000, // 2020-03-09T00:00:00.000Z
            document: 'Sin Documento',
            documentNumber: '',
            note: 'Ajuste de Stock: Soporte bsale',
            updateStock: 1,
            office: { href: 'https://api.bsale.io/v1/offices/1.json', id: '1' },
            details: {
              href: 'https://api.bsale.io/v1/stocks/receptions/487/details.json',
            },
          },
          {
            href: 'https://api.bsale.io/v1/stocks/receptions/492.json',
            id: 492,
            admissionDate: 1584921600, // 2020-03-23T00:00:00.000Z
            document: 'Guía',
            documentNumber: '123',
            note: 'Ingreso lote taller',
            updateStock: 0,
            office: { href: 'https://api.bsale.io/v1/offices/1.json', id: '1' },
            details: {
              href: 'https://api.bsale.io/v1/stocks/receptions/492/details.json',
              items: [
                {
                  href: 'https://api.bsale.io/v1/stocks/receptions/492/details/66.json',
                  id: 66,
                  quantity: 20,
                  cost: 3200,
                  variantStock: 105.55,
                  serialNumber: null,
                  variant: {
                    href: 'https://api.bsale.io/v1/variant/391.json',
                    id: '391',
                  },
                },
              ],
            },
          },
        ],
      })
      // 2) Sub-recurso GET /stocks/receptions/487/details.json (shape verbatim de docs.bsale.dev/PE/stocks)
      .mockResolvedValueOnce({
        href: 'https://api.bsale.io/v1/stocks/receptions/487/details.json',
        count: 2,
        limit: 25,
        offset: 0,
        items: [
          {
            href: 'https://api.bsale.io/v1/stocks/receptions/487/details/65.json',
            id: 65,
            quantity: 32.02,
            cost: 3200,
            variantStock: 85.55,
            serialNumber: null,
            variant: {
              href: 'https://api.bsale.io/v1/variant/391.json',
              id: '391',
            },
          },
          {
            href: 'https://api.bsale.io/v1/stocks/receptions/487/details/67.json',
            id: 67,
            quantity: 14.46,
            cost: 3200,
            variantStock: 107.84,
            serialNumber: null,
            variant: {
              href: 'https://api.bsale.io/v1/variant/393.json',
              id: '393',
            },
          },
        ],
      })
      // 3) GET /stocks/consumptions.json?limit=50&offset=0&expand=[office,details]
      .mockResolvedValueOnce({
        href: 'https://api.bsale.io/v1/stocks/consumptions.json',
        count: 2,
        limit: 50,
        offset: 0,
        items: [
          {
            href: 'https://api.bsale.io/v1/stocks/consumptions/1.json',
            id: 1,
            consumptionDate: 1600646400, // 2020-09-21T00:00:00.000Z
            note: 'traslado',
            updateStock: 0,
            consumptionTypeId: 1,
            office: { href: 'https://api.bsale.io/v1/offices/1.json', id: '1' },
            details: {
              href: 'https://api.bsale.io/v1/stocks/consumptions/1/details.json',
            },
          },
          {
            href: 'https://api.bsale.io/v1/stocks/consumptions/8.json',
            id: 8,
            consumptionDate: 1664841600, // 2022-10-04T00:00:00.000Z
            note: 'Ajuste de Stock: Inventario',
            updateStock: 1,
            consumptionTypeId: 1,
            office: { href: 'https://api.bsale.io/v1/offices/1.json', id: '1' },
            details: {
              items: [
                {
                  id: 99,
                  quantity: 3,
                  cost: 3200,
                  // Sin variantStock en la fuente → balance debe ser null (nunca calculado)
                  variant: {
                    href: 'https://api.bsale.io/v1/variant/391.json',
                    id: '391',
                  },
                },
              ],
            },
          },
        ],
      })
      // 4) Sub-recurso GET /stocks/consumptions/1/details.json
      .mockResolvedValueOnce({
        href: 'https://api.bsale.io/v1/stocks/consumptions/1/details.json',
        count: 2,
        limit: 25,
        offset: 0,
        items: [
          {
            href: 'https://api.bsale.io/v1/stocks/consumptions/1/details/1.json',
            id: 1,
            quantity: 5.55,
            cost: 3200,
            variantStock: 100,
            variant: {
              href: 'https://api.bsale.io/v1/variant/391.json',
              id: '391',
            },
          },
          {
            href: 'https://api.bsale.io/v1/stocks/consumptions/1/details/2.json',
            id: 2,
            quantity: 78.64,
            cost: 1311.08,
            variantStock: 106.56,
            variant: {
              href: 'https://api.bsale.io/v1/variant/388.json',
              id: '388',
            },
          },
        ],
      });

    const history = await adapter.fetchStockHistory({ bsaleVariantId: 391, sku: 'BCK-BURG-S' });

    expect(mockHttpClient.get).toHaveBeenNthCalledWith(
      1,
      '/stocks/receptions.json?limit=50&offset=0&expand=[office,details]',
    );
    expect(mockHttpClient.get).toHaveBeenNthCalledWith(
      2,
      '/stocks/receptions/487/details.json',
    );
    expect(mockHttpClient.get).toHaveBeenNthCalledWith(
      3,
      '/stocks/consumptions.json?limit=50&offset=0&expand=[office,details]',
    );
    expect(mockHttpClient.get).toHaveBeenNthCalledWith(
      4,
      '/stocks/consumptions/1/details.json',
    );
    expect(mockHttpClient.post).not.toHaveBeenCalled();

    // Ordenado descendentemente por fecha (2022-10-04 → 2020-09-21 → 2020-03-23 → 2020-03-09)
    expect(history).toEqual([
      {
        date: '2022-10-04T00:00:00.000Z',
        type: 'ajuste',
        quantityDelta: -3,
        balance: null,
        source: 'BSale',
        detail: 'Ajuste de Stock: Inventario',
      },
      {
        date: '2020-09-21T00:00:00.000Z',
        type: 'salida',
        quantityDelta: -5.55,
        balance: 100,
        source: 'BSale',
        detail: 'traslado',
      },
      {
        date: '2020-03-23T00:00:00.000Z',
        type: 'ingreso',
        quantityDelta: 20,
        balance: 105.55,
        source: 'BSale',
        detail: 'Guía #123 — Ingreso lote taller',
      },
      {
        date: '2020-03-09T00:00:00.000Z',
        type: 'ajuste',
        quantityDelta: 32.02,
        balance: 85.55,
        source: 'BSale',
        detail: 'Sin Documento — Ajuste de Stock: Soporte bsale',
      },
    ]);
  });

  it('lanza BSALE_READ_FAILED si la lectura de recepciones o consumos en BSale cae', async () => {
    mockHttpClient.get.mockRejectedValue(new Error('BSALE_HTTP_ERROR: 503 Service Unavailable'));

    await expect(
      adapter.fetchStockHistory({ bsaleVariantId: 391, sku: 'BCK-BURG-S' }),
    ).rejects.toThrow('BSALE_READ_FAILED: GET /stocks/receptions.json');
  });

  it('test negativo explícito: devuelve lista vacía (cero eventos inventados) cuando BSale no tiene movimientos para la variante', async () => {
    mockHttpClient.get
      .mockResolvedValueOnce({
        count: 1,
        limit: 50,
        offset: 0,
        items: [
          {
            id: 487,
            admissionDate: 1583712000,
            document: 'Guía',
            documentNumber: '999',
            note: 'Otra variante',
            details: {
              items: [
                {
                  id: 67,
                  quantity: 10,
                  variantStock: 50,
                  variant: { id: '999999' },
                },
              ],
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        count: 0,
        limit: 50,
        offset: 0,
        items: [],
      });

    const history = await adapter.fetchStockHistory({ bsaleVariantId: 391, sku: 'BCK-BURG-S' });

    expect(history).toEqual([]);
  });
});

describe('BsaleErpAdapter — No-regresion SHOPIFY — Emision con un solo pago', () => {
  let adapter: BsaleErpAdapter;
  let mockHttpClient: jest.Mocked<BsaleHttpClient>;

  beforeEach(() => {
    mockHttpClient = { get: jest.fn(), post: jest.fn() };
    adapter = new BsaleErpAdapter(mockHttpClient, DEMO_PROFILE);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('no-regresion SHOPIFY: emitSalesDocument conserva un unico pago por el total y salesId SHOPIFY intacto', async () => {
    mockHttpClient.post.mockResolvedValueOnce({
      id: 91234,
      salesId: 'SHOPIFY-7788990011',
    });

    const res = await adapter.emitSalesDocument({
      documentTypeId: 88,
      officeId: 1,
      priceListId: 22,
      paymentTypeId: 1,
      dispatch: 0,
      salesId: 'SHOPIFY-7788990011',
      clientId: 9012,
      details: [
        { variantId: 1563, quantity: 1, netUnitValue: 100, discount: 0, taxId: '[1]' },
      ],
      totalAmountPen: 118,
      paymentRecordDate: 1731066180,
    });

    expect(res).toEqual({ documentId: 91234, salesId: 'SHOPIFY-7788990011' });
    const posted = mockHttpClient.post.mock.calls[0][1];
    expect(posted.payments).toEqual([
      {
        paymentTypeId: 1,
        amount: 118,
        recordDate: 1731066180,
      },
    ]);
  });
});

describe('BsaleErpAdapter — Busqueda paginada y fail-closed de documentos (searchDocuments — S1)', () => {
  let adapter: BsaleErpAdapter;
  let mockHttpClient: jest.Mocked<BsaleHttpClient>;

  beforeEach(() => {
    mockHttpClient = { get: jest.fn(), post: jest.fn() };
    adapter = new BsaleErpAdapter(mockHttpClient, DEMO_PROFILE);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('searchDocuments pagina en bloques de 50 y concatena todas las paginas hasta agotar count', async () => {
    let syntheticNow = 1_700_000_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => {
      syntheticNow += BSALE_READ_MIN_INTERVAL_MS + 5;
      return syntheticNow;
    });

    const page1 = Array.from({ length: 50 }, (_, i) => ({
      id: i + 1,
      salesId: `SHOPIFY-${1000 + i}`,
    }));
    const page2 = Array.from({ length: 50 }, (_, i) => ({
      id: i + 51,
      salesId: `SHOPIFY-${1050 + i}`,
    }));
    const page3 = Array.from({ length: 20 }, (_, i) => ({
      id: i + 101,
      salesId: `SHOPIFY-${1100 + i}`,
    }));

    mockHttpClient.get
      .mockResolvedValueOnce({ count: 120, limit: 50, offset: 0, items: page1 })
      .mockResolvedValueOnce({ count: 120, limit: 50, offset: 50, items: page2 })
      .mockResolvedValueOnce({ count: 120, limit: 50, offset: 100, items: page3 });

    const docs = await adapter.searchDocuments({ state: 0 });

    expect(docs).toHaveLength(120);
    expect(docs[0]).toEqual({ id: 1, salesId: 'SHOPIFY-1000' });
    expect(docs[50]).toEqual({ id: 51, salesId: 'SHOPIFY-1050' });
    expect(docs[119]).toEqual({ id: 120, salesId: 'SHOPIFY-1119' });
    expect(mockHttpClient.get).toHaveBeenCalledTimes(3);
    expect(mockHttpClient.get).toHaveBeenNthCalledWith(
      1,
      '/documents.json?state=0&limit=50&offset=0',
    );
    expect(mockHttpClient.get).toHaveBeenNthCalledWith(
      2,
      '/documents.json?state=0&limit=50&offset=50',
    );
    expect(mockHttpClient.get).toHaveBeenNthCalledWith(
      3,
      '/documents.json?state=0&limit=50&offset=100',
    );
    expect(mockHttpClient.post).not.toHaveBeenCalled();
  });

  it('searchDocuments propaga BSALE_READ_FAILED ante fallo HTTP y NO devuelve arreglo vacio', async () => {
    const httpErr: any = new Error(
      'BSALE_HTTP_ERROR: 503 Service Unavailable | access_token=super-secret-token-999 upstream timeout',
    );
    httpErr.status = 503;
    httpErr.headers = { 'X-Request-ID': 'req-bsale-503-xyz' };
    mockHttpClient.get.mockRejectedValueOnce(httpErr);

    let capturedError: Error | undefined;
    try {
      await adapter.searchDocuments({ state: 0 });
    } catch (err: any) {
      capturedError = err;
    }

    expect(capturedError).toBeDefined();
    expect(capturedError?.message).toContain('BSALE_READ_FAILED');
    expect(capturedError?.message).toContain('503');
    expect(capturedError?.message).toContain('req-bsale-503-xyz');
    expect(capturedError?.message).not.toContain('super-secret-token-999');
  });

  it('searchDocuments lanza BSALE_SEARCH_TRUNCATED al alcanzar el tope de paginas sin agotar count', async () => {
    let syntheticNow = 1_700_000_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => {
      syntheticNow += BSALE_READ_MIN_INTERVAL_MS + 5;
      return syntheticNow;
    });

    mockHttpClient.get.mockImplementation(async (path: string) => {
      const match = path.match(/offset=(\d+)/);
      const offset = match ? Number(match[1]) : 0;
      return {
        count: 25000,
        limit: 50,
        offset,
        items: Array.from({ length: 50 }, (_, idx) => ({ id: offset + idx + 1 })),
      };
    });

    await expect(adapter.searchDocuments({ state: 0 })).rejects.toThrow('BSALE_SEARCH_TRUNCATED');
    expect(mockHttpClient.get).toHaveBeenCalledTimes(400);
    expect(mockHttpClient.get).toHaveBeenNthCalledWith(
      1,
      '/documents.json?state=0&limit=50&offset=0',
    );
    expect(mockHttpClient.get).toHaveBeenNthCalledWith(
      400,
      '/documents.json?state=0&limit=50&offset=19950',
    );
  });

  it('searchDocuments corta por tamano de pagina cuando BSale no envia count y preserva orden estable sin deduplicar', async () => {
    let syntheticNow = 1_700_000_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => {
      syntheticNow += BSALE_READ_MIN_INTERVAL_MS + 5;
      return syntheticNow;
    });

    const page1 = Array.from({ length: 50 }, (_, i) => ({ id: i + 1, salesId: null }));
    const page2 = [
      { id: 51, salesId: null },
      { id: 52, salesId: 'SHOPIFY-999' },
    ];

    mockHttpClient.get
      .mockResolvedValueOnce({ items: page1 })
      .mockResolvedValueOnce({ items: page2 });

    const docs = await adapter.searchDocuments({ state: 1 });

    expect(docs).toHaveLength(52);
    expect(docs[50]).toEqual({ id: 51, salesId: null });
    expect(docs[51]).toEqual({ id: 52, salesId: 'SHOPIFY-999' });
    expect(mockHttpClient.get).toHaveBeenNthCalledWith(
      1,
      '/documents.json?state=1&limit=50&offset=0',
    );
    expect(mockHttpClient.get).toHaveBeenNthCalledWith(
      2,
      '/documents.json?state=1&limit=50&offset=50',
    );
  });

  it('no-regresion SHOPIFY: searchDocuments devuelve arreglo vacio cuando BSale responde 200 con 0 documentos reales', async () => {
    mockHttpClient.get.mockResolvedValueOnce({ count: 0, limit: 50, offset: 0, items: [] });

    const docs = await adapter.searchDocuments({ state: 0 });

    expect(docs).toEqual([]);
    expect(mockHttpClient.get).toHaveBeenCalledTimes(1);
  });
});

describe('BsaleErpAdapter — listDocuments: la ventana emissiondaterange cubre el día de Lima anterior (TK09-1095)', () => {
  let adapter: BsaleErpAdapter;
  let mockHttpClient: jest.Mocked<BsaleHttpClient>;

  beforeEach(() => {
    mockHttpClient = { get: jest.fn(), post: jest.fn() };
    adapter = new BsaleErpAdapter(mockHttpClient, DEMO_PROFILE);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('con since tras medianoche UTC el rango empieza el día UTC anterior, donde BSale guarda el emissionDate de las ventas 19:00–23:59 PET', async () => {
    let syntheticNow = Date.UTC(2026, 11, 12, 0, 45, 0);
    jest.spyOn(Date, 'now').mockImplementation(() => {
      syntheticNow += BSALE_READ_MIN_INTERVAL_MS + 5;
      return syntheticNow;
    });
    mockHttpClient.get.mockResolvedValue({ count: 0, limit: 50, offset: 0, items: [] });

    await adapter.listDocuments({
      officeId: 3,
      documentTypeIds: [51],
      since: new Date('2026-12-12T00:40:00.000Z'),
      limit: 50,
    });

    const path = mockHttpClient.get.mock.calls[0][0] as string;
    // emissionDate real de TK09-1095 en BSale: 1796947200 (2026-12-11T00:00:00Z),
    // aunque generationDate es 2026-12-12T00:41:00Z. Un rango que empieza el
    // 2026-12-12T00:00:00Z la excluye para siempre (bug TK09-1095/TK08-1078).
    expect(path).toContain('emissiondaterange=[1796947200,');
    expect(path).not.toContain('emissiondaterange=[1797033600,');
  });
});

describe('BsaleErpAdapter — anulación de documento (devolución / nota de crédito)', () => {
  let adapter: BsaleErpAdapter;
  let mockHttpClient: jest.Mocked<BsaleHttpClient>;

  beforeEach(() => {
    mockHttpClient = { get: jest.fn(), post: jest.fn() };
    adapter = new BsaleErpAdapter(mockHttpClient, DEMO_PROFILE);
    delete process.env.BSALE_CREDIT_NOTE_DOCUMENT_TYPE_ID;
    delete process.env.BSALE_RETURN_TYPE;
  });

  it('voidDocument es idempotente: si ya existe devolución no crea otra y devuelve la nota de crédito existente', async () => {
    mockHttpClient.get
      .mockResolvedValueOnce({ items: [{ id: 555, credit_note: { id: 66013 } }] })
      .mockResolvedValueOnce({ id: 66013, number: 812 });

    const res = await adapter.voidDocument({ bsaleDocumentId: 66012, reason: 'Anulación' });

    expect(res).toEqual({
      returnId: 555,
      creditNoteDocumentId: 66013,
      creditNoteNumber: 812,
      alreadyVoided: true,
    });
    expect(mockHttpClient.post).not.toHaveBeenCalled();
  });

  it('voidDocument crea la devolución por el total con las líneas reales y un solo type=3', async () => {
    process.env.BSALE_CREDIT_NOTE_DOCUMENT_TYPE_ID = '40';
    mockHttpClient.get
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce({ id: 66012, office: { id: 3 } })
      .mockResolvedValueOnce({
        items: [
          { id: 1, quantity: 2 },
          { id: 2, quantity: 0 },
        ],
      })
      .mockResolvedValueOnce({ id: 66014, number: 813 });
    mockHttpClient.post.mockResolvedValueOnce({
      id: 556,
      credit_note: { id: 66014 },
    });

    const res = await adapter.voidDocument({ bsaleDocumentId: 66012, reason: 'Robo en almacén' });

    expect(mockHttpClient.post).toHaveBeenCalledWith(
      '/returns.json',
      expect.objectContaining({
        documentTypeId: 40,
        officeId: 3,
        referenceDocumentId: 66012,
        type: 3,
        motive: 'Robo en almacén',
        details: [{ documentDetailId: 1, quantity: 2, unitValue: 0 }],
      }),
    );
    expect(res).toEqual({
      returnId: 556,
      creditNoteDocumentId: 66014,
      creditNoteNumber: 813,
      alreadyVoided: false,
    });
  });

  it('voidDocument falla cerrado sin crear devolución si BSale rechaza el POST', async () => {
    process.env.BSALE_CREDIT_NOTE_DOCUMENT_TYPE_ID = '40';
    mockHttpClient.get
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce({ id: 66012, office: { id: 3 } })
      .mockResolvedValueOnce({ items: [{ id: 1, quantity: 1 }] });
    mockHttpClient.post.mockRejectedValueOnce(new Error('400 documento ya anulado'));

    await expect(
      adapter.voidDocument({ bsaleDocumentId: 66012, reason: 'Anulación' }),
    ).rejects.toThrow(/BSALE_VOID_FAILED: BSale rechazó la anulación del documento #66012/);
  });

  it('getDocumentVoidState reconoce state=1 como anulado sin consultar devoluciones', async () => {
    mockHttpClient.get.mockResolvedValueOnce({ id: 66012, state: 1 });

    const state = await adapter.getDocumentVoidState(66012);

    expect(state).toEqual({
      state: 1,
      hasReturn: false,
      creditNoteDocumentId: null,
      creditNoteNumber: null,
    });
    expect(mockHttpClient.get).toHaveBeenCalledTimes(1);
  });

  it('getDocumentVoidState reconoce la devolución existente cuando el documento sigue con state=0', async () => {
    mockHttpClient.get
      .mockResolvedValueOnce({ id: 66012, state: 0 })
      .mockResolvedValueOnce({ items: [{ id: 556, credit_note: { id: 66014 } }] })
      .mockResolvedValueOnce({ id: 66014, number: 813 });

    const state = await adapter.getDocumentVoidState(66012);

    expect(state).toEqual({
      state: 0,
      hasReturn: true,
      creditNoteDocumentId: 66014,
      creditNoteNumber: 813,
    });
  });

  it('getDocumentVoidState devuelve hasReturn=false cuando no está anulado ni tiene devolución', async () => {
    mockHttpClient.get
      .mockResolvedValueOnce({ id: 66012, state: 0 })
      .mockResolvedValueOnce({ items: [] });

    const state = await adapter.getDocumentVoidState(66012);

    expect(state.hasReturn).toBe(false);
    expect(state.state).toBe(0);
  });

  it('readDispatchDocumentBySerial devuelve el PDF solo del correlativo exacto', async () => {
    mockHttpClient.get.mockResolvedValueOnce({
      items: [
        { id: 18206, serialNumber: 'DC01-5157', urlPdf: 'https://bsale.test/DC01-5157.pdf' },
        { id: 99999, serialNumber: 'OTRO-5157', urlPdf: 'https://bsale.test/otro.pdf' },
      ],
    });

    const result = await adapter.readDispatchDocumentBySerial('DC01-5157');

    expect(mockHttpClient.get).toHaveBeenCalledWith(
      '/documents.json?documenttypeid=47&number=5157&limit=10&offset=0',
    );
    expect(result).toEqual({
      id: 18206,
      serialNumber: 'DC01-5157',
      urlPdf: 'https://bsale.test/DC01-5157.pdf',
      urlPublicView: null,
    });
  });

  it('readDispatchDocumentBySerial no adivina cuando el correlativo no coincide', async () => {
    mockHttpClient.get.mockResolvedValueOnce({ items: [{ id: 99999, serialNumber: 'OTRO-5157' }] });

    await expect(adapter.readDispatchDocumentBySerial('DC01-5157')).resolves.toBeNull();
  });

  it('createDocumentShipping relee el DC01 cuando el POST no devuelve la guía expandida', async () => {
    mockHttpClient.get
      .mockResolvedValueOnce({ id: 18201, office: { id: 3 }, client: { id: 77 } })
      .mockResolvedValueOnce({ items: [{ id: 33426, quantity: 1, variant: { id: 1136 } }] })
      .mockResolvedValueOnce({
        id: 11833,
        guide: { id: 18336, number: 5169, serialNumber: 'DC01-5169' },
      });
    // El POST real de BSale devuelve la guía sin `serialNumber`.
    mockHttpClient.post.mockResolvedValueOnce({ id: 11833, guide: { id: 18336, number: 5169 } });

    const res = await adapter.createDocumentShipping({ bsaleDocumentId: 18201 });

    expect(mockHttpClient.get).toHaveBeenNthCalledWith(
      3,
      '/shippings/11833.json?expand=%5Bguide%5D',
    );
    expect(res).toEqual({ shippingId: 11833, guideNumber: 5169, guideSerial: 'DC01-5169' });
  });

  it('createDocumentShipping no falla si la relectura del despacho no está disponible', async () => {
    mockHttpClient.get
      .mockResolvedValueOnce({ id: 18201, office: { id: 3 }, client: { id: 77 } })
      .mockResolvedValueOnce({ items: [{ id: 33426, quantity: 1, variant: { id: 1136 } }] })
      .mockRejectedValueOnce(new Error('404'));
    mockHttpClient.post.mockResolvedValueOnce({ id: 11834, guide: { id: 18337, number: 5170 } });

    const res = await adapter.createDocumentShipping({ bsaleDocumentId: 18202 });

    expect(res).toEqual({ shippingId: 11834, guideNumber: 5170, guideSerial: null });
  });

  it('createDocumentShipping despacha el documento completo, incluido el concepto de envío', async () => {
    mockHttpClient.get
      .mockResolvedValueOnce({ id: 18201, office: { id: 3 }, client: { id: 77 } })
      .mockResolvedValueOnce({
        items: [
          { id: 33434, quantity: 1, variant: { id: 1539 } },
          { id: 33435, quantity: 1, variant: { id: 1510 } },
          { id: 33436, quantity: 1, variant: { id: 453 } },
        ],
      })
      .mockResolvedValueOnce({ id: 11843, guide: { id: 18346, serialNumber: 'DC01-5179' } });
    mockHttpClient.post.mockResolvedValueOnce({ id: 11843, guide: { id: 18346, number: 5179 } });

    await adapter.createDocumentShipping({ bsaleDocumentId: 18201 });

    // Si se excluye la línea del courier, BSale deja el comprobante pendiente
    // de despacho y el operador tiene que despachar dos veces.
    expect(mockHttpClient.post).toHaveBeenCalledWith(
      '/shippings.json',
      expect.objectContaining({
        details: [
          { quantity: 1, detailId: 33434 },
          { quantity: 1, detailId: 33435 },
          { quantity: 1, detailId: 33436 },
        ],
      }),
    );
  });
});
