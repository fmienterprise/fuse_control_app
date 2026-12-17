import { OfficialDniValidator } from './official-dni.validator';
import {
  DniValidationCachePort,
  DniValidationVerdict,
} from '../../ports/dni-validation.port';

describe('OfficialDniValidator (RENIEC/APISPERU + caché de cuota)', () => {
  const DNI = '42918336';

  function cacheStub(initial: DniValidationVerdict[] = []) {
    const store = new Map(initial.map((v) => [v.dni, v]));
    const cache: DniValidationCachePort = {
      find: jest.fn(async (dni: string) => store.get(dni) ?? null),
      save: jest.fn(async (verdict: DniValidationVerdict) => {
        store.set(verdict.dni, verdict);
      }),
    };
    return { cache, store };
  }

  function okResponse(payload: unknown) {
    return { ok: true, status: 200, json: async () => payload } as any;
  }

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.DNI_LOOKUP_API_URL;
    delete process.env.DNI_LOOKUP_API_TOKEN;
  });

  it('S4: resuelve {dni} y {token} en la URL (APISPERU exige el token en el query) y manda también el header Bearer', async () => {
    process.env.DNI_LOOKUP_API_URL = 'https://dniruc.apisperu.com/api/v1/dni/{dni}?token={token}';
    process.env.DNI_LOOKUP_API_TOKEN = 'tok-123';
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
      okResponse({
        dni: DNI,
        nombres: 'MERY RICSI',
        apellidoPaterno: 'CRUZ',
        apellidoMaterno: 'ESPINOZA',
        codVerifica: '7',
      }),
    );
    const { cache } = cacheStub();

    const verdict = await new OfficialDniValidator({ cache }).validate(DNI);

    expect(fetchSpy).toHaveBeenCalledWith(
      `https://dniruc.apisperu.com/api/v1/dni/${DNI}?token=tok-123`,
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({
          Accept: 'application/json',
          Authorization: 'Bearer tok-123',
        }),
      }),
    );
    expect(verdict.status).toBe('VALID');
    expect(verdict.dni).toBe(DNI);
    expect(verdict.payload).toMatchObject({ nombres: 'MERY RICSI' });
  });

  it('S2: 404 (menor de edad o DNI inexistente) → NOT_FOUND y el veredicto queda cacheado', async () => {
    process.env.DNI_LOOKUP_API_URL = 'https://dniruc.apisperu.com/api/v1/dni/{dni}?token={token}';
    process.env.DNI_LOOKUP_API_TOKEN = 'tok-123';
    jest.spyOn(global, 'fetch').mockResolvedValueOnce({
      ok: false,
      status: 404,
      json: async () => ({ success: false, message: 'no encontrado' }),
    } as any);
    const { cache, store } = cacheStub();

    const verdict = await new OfficialDniValidator({ cache }).validate(DNI);

    expect(verdict.status).toBe('NOT_FOUND');
    expect(cache.save).toHaveBeenCalledWith(expect.objectContaining({ dni: DNI, status: 'NOT_FOUND' }));
    expect(store.get(DNI)?.status).toBe('NOT_FOUND');
  });

  it('S2: 200 con success:false y "No se encontraron resultados." → NOT_FOUND cacheado (forma real de APISPERU)', async () => {
    process.env.DNI_LOOKUP_API_URL = 'https://dniruc.apisperu.com/api/v1/dni/{dni}?token={token}';
    process.env.DNI_LOOKUP_API_TOKEN = 'tok-123';
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
      okResponse({ success: false, message: 'No se encontraron resultados.' }),
    );
    const { cache, store } = cacheStub();
    const validator = new OfficialDniValidator({ cache });

    const first = await validator.validate('61906826');
    const second = await validator.validate('61906826');

    expect(first.status).toBe('NOT_FOUND');
    expect(second.status).toBe('NOT_FOUND');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(store.get('61906826')?.status).toBe('NOT_FOUND');
  });

  it('S3: un veredicto cacheado NO vuelve a consultar al proveedor (cuesta de la cuota)', async () => {
    process.env.DNI_LOOKUP_API_URL = 'https://dniruc.apisperu.com/api/v1/dni/{dni}?token={token}';
    process.env.DNI_LOOKUP_API_TOKEN = 'tok-123';
    const fetchSpy = jest.spyOn(global, 'fetch');
    const cached: DniValidationVerdict = {
      dni: DNI,
      status: 'NOT_FOUND',
      payload: null,
      source: 'cache',
      checkedAt: '2026-12-16T00:00:00.000Z',
    };
    const { cache } = cacheStub([cached]);

    const verdict = await new OfficialDniValidator({ cache }).validate(DNI);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(verdict.status).toBe('NOT_FOUND');
    expect(verdict.source).toBe('cache');
  });

  it('S3: un veredicto válido cacheado se reutiliza sin volver a consultar', async () => {
    process.env.DNI_LOOKUP_API_URL = 'https://dniruc.apisperu.com/api/v1/dni/{dni}?token={token}';
    const fetchSpy = jest.spyOn(global, 'fetch');
    const cached: DniValidationVerdict = {
      dni: DNI,
      status: 'VALID',
      payload: { dni: DNI, nombres: 'MERY RICSI' },
      source: 'cache',
      checkedAt: '2026-12-16T00:00:00.000Z',
    };
    const { cache } = cacheStub([cached]);

    const verdict = await new OfficialDniValidator({ cache }).validate(DNI);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(verdict.status).toBe('VALID');
    expect(verdict.payload).toMatchObject({ nombres: 'MERY RICSI' });
  });

  it('no cachea un error del proveedor (200 con success:false): se puede reintentar', async () => {
    process.env.DNI_LOOKUP_API_URL = 'https://dniruc.apisperu.com/api/v1/dni/{dni}?token={token}';
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(
      okResponse({ success: false, message: 'token invalido' }),
    );
    const { cache } = cacheStub();

    await expect(new OfficialDniValidator({ cache }).validate(DNI)).rejects.toThrow(
      /CLIENT_DNI_UNVERIFIED/,
    );
    expect(cache.save).not.toHaveBeenCalled();
  });

  it('no cachea un error HTTP del proveedor (se puede reintentar)', async () => {
    process.env.DNI_LOOKUP_API_URL = 'https://dniruc.apisperu.com/api/v1/dni/{dni}?token={token}';
    jest.spyOn(global, 'fetch').mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({}),
    } as any);
    const { cache } = cacheStub();

    await expect(new OfficialDniValidator({ cache }).validate(DNI)).rejects.toThrow(
      /CLIENT_DNI_UNVERIFIED/,
    );
    expect(cache.save).not.toHaveBeenCalled();
  });

  it('sin URL configurada el verificador no está activo', () => {
    expect(new OfficialDniValidator().isConfigured()).toBe(false);
    process.env.DNI_LOOKUP_API_URL = 'https://dniruc.apisperu.com/api/v1/dni/{dni}';
    expect(new OfficialDniValidator().isConfigured()).toBe(true);
  });
});
