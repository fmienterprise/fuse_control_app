import { OrderState } from '@fuse/shared-types';
import { BsaleErpAdapter } from '../bsale/bsale-erp.adapter';
import { OfficialDniValidator } from './official-dni.validator';
import {
  DniValidationCachePort,
  DniValidationVerdict,
  DniValidatorPort,
} from '../../ports/dni-validation.port';
import {
  EmitPendingOrdersUseCase,
  EmissionOrder,
} from '../../../modules/sales/application/use-cases/emit-pending-orders.use-case';
import { ADD_ONLY_SCHEMA_DDL, PrismaService } from '../../infrastructure/prisma.service';

const DNI = '71489874';
const OTHER_DNI = '42918336';
const TOKEN = 'tok-secret-9';
const URL = 'https://provider.test/dni/{dni}?token={token}';
const PROFILE = {
  docTypeRecojo: 88,
  docTypeEnvio: 88,
  officeId: 1,
  priceListId: 22,
  paymentTypeId: 1,
  taxId: '[1]',
};

function response(status: number, payload: unknown): any {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: jest.fn().mockResolvedValue(payload),
  };
}

function memoryCache(initial: DniValidationVerdict[] = []) {
  const store = new Map(initial.map((item) => [item.dni, item]));
  const cache: DniValidationCachePort = {
    find: jest.fn(async (dni: string) => store.get(dni) ?? null),
    save: jest.fn(async (verdict: DniValidationVerdict) => {
      store.set(verdict.dni, verdict);
    }),
  };
  return { cache, store };
}

function order(overrides: Partial<EmissionOrder> = {}): EmissionOrder {
  return {
    id: 'order-1',
    shopifyOrderId: 'shopify-1',
    orderNumber: '#1',
    salesId: 'SHOPIFY-1',
    state: OrderState.RECEIVED,
    documentTypeId: 50,
    shippingServiceVariantId: 453,
    bsaleDocumentId: null,
    customerDniRuc: DNI,
    customerName: 'NOMBRE DEL PEDIDO',
    grossTotalPen: '171.00',
    paidAt: new Date('2026-12-16T00:00:00.000Z'),
    lines: [
      {
        id: 'line-1',
        shopifyVariantId: 'variant-1',
        bsaleVariantId: 0,
        quantity: 1,
        shopifyUnitPricePen: '159.00',
        allocatedDiscountPen: '0.00',
      },
    ],
    ...overrides,
  };
}

function emissionHarness(
  adapter: BsaleErpAdapter,
  pendingOrder: EmissionOrder,
): { run: () => Promise<any>; repo: any; audit: any } {
  const repo = {
    findPendingEmission: jest.fn().mockResolvedValue([pendingOrder]),
    findReviewRequired: jest.fn().mockResolvedValue([]),
    resolveBsaleVariantIds: jest.fn().mockResolvedValue({ 'variant-1': 1563 }),
    persistComputedLines: jest.fn().mockResolvedValue(undefined),
    saveContactFields: jest.fn().mockResolvedValue(undefined),
    saveState: jest.fn().mockResolvedValue(undefined),
    listObservations: jest.fn().mockResolvedValue([]),
    isFraudHeld: jest.fn().mockResolvedValue(false),
  };
  const audit = { write: jest.fn().mockResolvedValue({ id: 'audit-1' }) };
  const useCase = new EmitPendingOrdersUseCase(
    adapter as any,
    repo,
    audit as any,
    { resolve: async () => PROFILE },
  );
  return { run: () => useCase.execute(), repo, audit };
}

describe('official DNI contract (S1-S5)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.DNI_LOOKUP_API_URL;
    delete process.env.DNI_LOOKUP_API_TOKEN;
  });

  it('S1/S4: creates the BSale client with the official name, sends token in query and Bearer header, and emits the document', async () => {
    const { cache } = memoryCache();
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
      response(200, {
        dni: DNI,
        nombres: 'MERY RICSI',
        apellidoPaterno: 'CRUZ',
        apellidoMaterno: 'ESPINOZA',
        codVerifica: '7',
      }),
    );
    const http = {
      get: jest.fn().mockResolvedValue({ items: [] }),
      post: jest.fn(async (path: string) =>
        path === '/clients.json'
          ? { id: 777 }
          : { id: 888, salesId: 'SHOPIFY-1', serialNumber: 'TK08-9999' },
      ),
    };
    const validator = new OfficialDniValidator({ baseUrl: URL, token: TOKEN, cache });
    const adapter = new BsaleErpAdapter(http as any, PROFILE, validator);
    const harness = emissionHarness(adapter, order());

    const result = await harness.run();

    expect(result.emitted).toBe(1);
    expect(http.post).toHaveBeenCalledTimes(2);
    expect(http.post).toHaveBeenNthCalledWith(
      1,
      '/clients.json',
      expect.objectContaining({
        code: DNI,
        firstName: 'MERY RICSI',
        lastName: 'CRUZ ESPINOZA',
      }),
    );
    expect(http.post).toHaveBeenNthCalledWith(
      2,
      '/documents.json',
      expect.objectContaining({ clientId: 777, salesId: 'SHOPIFY-1' }),
    );
    expect(fetchSpy).toHaveBeenCalledWith(
      `https://provider.test/dni/${DNI}?token=${TOKEN}`,
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: `Bearer ${TOKEN}` }),
      }),
    );
  });

  it.each([404, 400, 422])(
    'S2: HTTP %s sends the order to review without client/document and caches the same DNI once',
    async (status) => {
      const { cache, store } = memoryCache();
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(response(status, {}));
      const http = { get: jest.fn().mockResolvedValue({ items: [] }), post: jest.fn() };
      const validator = new OfficialDniValidator({ baseUrl: URL, token: TOKEN, cache });
      const adapter = new BsaleErpAdapter(http as any, PROFILE, validator);
      const harness = emissionHarness(adapter, order());

      const first = await harness.run();
      const second = await harness.run();

      expect(first.reviewRequired).toBe(1);
      expect(first.emitted).toBe(0);
      expect(first.results[0]).toEqual(
        expect.objectContaining({ outcome: 'REVIEW_REQUIRED', error: expect.stringContaining('CLIENT_DNI_UNVERIFIED') }),
      );
      expect(second.results[0].outcome).toBe('REVIEW_REQUIRED');
      expect(http.post).not.toHaveBeenCalled();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(store.get(DNI)?.status).toBe('NOT_FOUND');
    },
  );

  it.each([
    ['HTTP 500', response(500, {})],
    ['HTTP 200 success:false', response(200, { success: false, message: 'token=tok-secret-9' })],
  ])('S3: %s is not cached and a later retry may succeed', async (_label, firstResponse) => {
    const { cache, store } = memoryCache();
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(firstResponse)
      .mockResolvedValueOnce(
        response(200, {
          dni: DNI,
          nombres: 'MERY RICSI',
          apellidoPaterno: 'CRUZ',
          apellidoMaterno: 'ESPINOZA',
        }),
      );
    const validator = new OfficialDniValidator({ baseUrl: URL, token: TOKEN, cache });

    const first = await validator.validate(DNI).then(
      (value) => ({ value, error: null }),
      (error) => ({ value: null, error }),
    );
    expect(first.error).toBeInstanceOf(Error);
    expect(store.size).toBe(0);

    const second = await validator.validate(DNI);
    expect(second.status).toBe('VALID');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('S3: cache is indexed by DNI: the same DNI is free, a different DNI is queried', async () => {
    const { cache } = memoryCache();
    const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async (input: any) => {
      const url = String(input);
      return url.includes(DNI)
        ? response(404, {})
        : response(200, { dni: OTHER_DNI, nombres: 'MERY', apellidoPaterno: 'CRUZ', apellidoMaterno: 'ESPINOZA' });
    });
    const validator = new OfficialDniValidator({ baseUrl: URL, token: TOKEN, cache });

    await validator.validate(DNI);
    await validator.validate(DNI);
    await validator.validate(OTHER_DNI);

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls.map((call) => String(call[0]))).toEqual([
      `https://provider.test/dni/${DNI}?token=${TOKEN}`,
      `https://provider.test/dni/${OTHER_DNI}?token=${TOKEN}`,
    ]);
  });

  it('S3: an existing BSale client does not call the provider', async () => {
    const validate = jest.fn();
    const validator: DniValidatorPort = { isConfigured: () => true, validate };
    const fetchSpy = jest.spyOn(global, 'fetch');
    const http = {
      get: jest.fn().mockResolvedValue({
        items: [{ id: 9012, code: DNI, state: 0, commerciallyBlocked: 0 }],
      }),
      post: jest.fn(),
    };
    const adapter = new BsaleErpAdapter(http as any, PROFILE, validator);

    await expect(adapter.resolveOrCreateClient({ code: DNI, name: 'PEDIDO' })).resolves.toBe(9012);
    expect(validate).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(http.post).not.toHaveBeenCalled();
  });

  it('S2/S3: manualCustomerVerified skips the provider completely and still emits', async () => {
    const validate = jest.fn();
    const validator: DniValidatorPort = { isConfigured: () => true, validate };
    const fetchSpy = jest.spyOn(global, 'fetch');
    const http = {
      get: jest.fn().mockResolvedValue({ items: [] }),
      post: jest.fn(async (path: string) =>
        path === '/clients.json'
          ? { id: 777 }
          : { id: 888, salesId: 'SHOPIFY-1', serialNumber: 'TK08-9999' },
      ),
    };
    const adapter = new BsaleErpAdapter(http as any, PROFILE, validator);
    const harness = emissionHarness(
      adapter,
      order({
        customerName: 'Mateo Quispe Vargas',
        reviewContext: { manualCustomerVerified: true },
      }),
    );

    const result = await harness.run();

    expect(result.emitted).toBe(1);
    expect(validate).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('S4: an echoed raw token is never propagated', async () => {
    const { cache } = memoryCache();
    jest.spyOn(global, 'fetch').mockResolvedValue(
      response(200, { success: false, message: TOKEN }),
    );
    const validator = new OfficialDniValidator({ baseUrl: URL, token: TOKEN, cache });

    const error: any = await validator.validate(DNI).catch((value) => value);

    expect(error.message).toContain('CLIENT_DNI_UNVERIFIED');
    expect(error.message).not.toContain(TOKEN);
  });

  it('S3: malformed HTTP 200 is not a terminal DNI verdict and may be retried', async () => {
    const { cache, store } = memoryCache();
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(response(200, { message: 'schema changed' }))
      .mockResolvedValueOnce(
        response(200, { dni: DNI, nombres: 'MERY', apellidoPaterno: 'CRUZ', apellidoMaterno: 'ESPINOZA' }),
      );
    const validator = new OfficialDniValidator({ baseUrl: URL, token: TOKEN, cache });

    const first = await validator.validate(DNI).then(
      (value) => ({ value, error: null }),
      (error) => ({ value: null, error }),
    );
    const savesAfterFirst = (cache.save as jest.Mock).mock.calls.length;
    const second = await validator.validate(DNI).catch((error) => error);

    expect({
      firstFailed: first.error instanceof Error,
      savesAfterFirst,
      fetchCalls: fetchSpy.mock.calls.length,
      secondStatus: second?.status,
    }).toEqual({
      firstFailed: true,
      savesAfterFirst: 0,
      fetchCalls: 2,
      secondStatus: 'VALID',
    });
    expect(store.size).toBe(1);
  });

  it('S5: empty lookup configuration preserves the fail-closed baseline gate', async () => {
    delete process.env.DNI_LOOKUP_API_URL;
    delete process.env.DNI_LOOKUP_API_TOKEN;
    const fetchSpy = jest.spyOn(global, 'fetch');
    const http = { get: jest.fn().mockResolvedValue({ items: [] }), post: jest.fn() };
    const adapter = new BsaleErpAdapter(http as any, PROFILE);

    await expect(
      adapter.resolveOrCreateClient({ code: DNI, name: 'PEDIDO' }),
    ).rejects.toThrow(
      'CLIENT_DNI_UNVERIFIED: El DNI/RUC «71489874» no existe en BSale. El pedido queda en revisión: verifica los datos del cliente en FUSE Control y confírmalos manualmente antes de emitir.',
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(http.post).not.toHaveBeenCalled();
  });

  it('S3: DDL is add-only and startup is idempotent', async () => {
    const ddl = ADD_ONLY_SCHEMA_DDL.find((statement) =>
      statement.includes('dni_validation_cache'),
    );
    expect(ddl).toBeDefined();
    expect(ddl).toMatch(/CREATE TABLE IF NOT EXISTS dni_validation_cache/i);
    expect(ddl).toMatch(/dni TEXT PRIMARY KEY/i);
    expect(ddl).not.toMatch(/\b(DROP|TRUNCATE|DELETE)\b/i);

    const service = Object.create(PrismaService.prototype) as PrismaService;
    const executed: string[] = [];
    (service as any).logger = { log: jest.fn(), error: jest.fn() };
    (service as any).$executeRawUnsafe = jest.fn(async (sql: string) => {
      executed.push(sql);
      return 0;
    });
    await service.ensureAddOnlySchema();
    await service.ensureAddOnlySchema();
    expect(executed).toEqual([...ADD_ONLY_SCHEMA_DDL, ...ADD_ONLY_SCHEMA_DDL]);
  });
});
