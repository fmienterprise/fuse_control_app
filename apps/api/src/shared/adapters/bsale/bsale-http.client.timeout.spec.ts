import { DefaultBsaleHttpClient } from './bsale-http.client';

/**
 * T57 (S1) — Timeouts en los CINCO métodos base del HTTP client de BSale
 * (`get`/`post`/`patch`/`put`/`delete`). R2.F (T51) acotó SOLO los métodos
 * nuevos del delta de anulaciones y dejó los existentes intactos: aquí se
 * prueba que los existentes también envían `AbortSignal.timeout(20_000)` y
 * que su manejo de errores NO cambia (mismo mensaje, mismo `err.status`).
 */
describe('DefaultBsaleHttpClient — T57: timeout en los cinco métodos base', () => {
  const ENV_ORIGINAL = process.env;
  const FETCH_ORIGINAL = global.fetch;
  let timeoutSpy: jest.SpyInstance;

  const okResponse = () => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    text: async () => '{}',
    json: async () => ({}),
  });

  const deniedResponse = () => ({
    ok: false,
    status: 401,
    statusText: 'Unauthorized',
    text: async () => '{"message":"token inválido"}',
    json: async () => ({}),
  });

  beforeEach(() => {
    process.env = { ...ENV_ORIGINAL };
    process.env.BSALE_API_BASE = 'https://api.bsale.test/v1';
    process.env.BSALE_ACCESS_TOKEN = 'token-t57';
    global.fetch = jest.fn().mockResolvedValue(okResponse()) as any;
    timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
  });

  afterEach(() => {
    timeoutSpy.mockRestore();
    global.fetch = FETCH_ORIGINAL;
    process.env = ENV_ORIGINAL;
  });

  it('get/post/patch/put/delete envían AbortSignal.timeout(20_000) en cada fetch', async () => {
    const client = new DefaultBsaleHttpClient();

    await client.get('/products.json');
    await client.post('/documents.json', { amount: 1 });
    await client.patch('/documents/1.json', { amount: 1 });
    await client.put('/documents/1.json', { amount: 1 });
    await client.delete('/documents/1.json');

    const calls = (global.fetch as jest.Mock).mock.calls;
    expect(calls).toHaveLength(5);
    for (const [, init] of calls) {
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(init.signal.aborted).toBe(false);
    }
    expect(timeoutSpy).toHaveBeenCalledTimes(5);
    expect(timeoutSpy).toHaveBeenCalledWith(20_000);
  });

  it('solo se añade el signal: método, URL, token y Content-Type quedan idénticos', async () => {
    const client = new DefaultBsaleHttpClient();

    await client.get('/products.json');
    await client.post('/documents.json', { amount: 1 });
    await client.patch('/documents/1.json', { amount: 1 });
    await client.put('/documents/1.json', { amount: 1 });
    await client.delete('/documents/1.json');

    const calls = (global.fetch as jest.Mock).mock.calls;
    expect(calls.map(([url, init]) => [url, init.method])).toEqual([
      ['https://api.bsale.test/v1/products.json', undefined],
      ['https://api.bsale.test/v1/documents.json', 'POST'],
      ['https://api.bsale.test/v1/documents/1.json', 'PATCH'],
      ['https://api.bsale.test/v1/documents/1.json', 'PUT'],
      ['https://api.bsale.test/v1/documents/1.json', 'DELETE'],
    ]);
    expect(calls[0][1].headers.access_token).toBe('token-t57');
    expect(calls[1][1].headers['Content-Type']).toBe('application/json');
    expect(calls[1][1].body).toBe('{"amount":1}');
    expect(calls[4][1].headers.access_token).toBe('token-t57');
    expect(calls[4][1].body).toBeUndefined();
  });

  it('get sigue lanzando BSALE_HTTP_ERROR conservando status + cuerpo de BSale', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(deniedResponse());

    let caught: any = null;
    try {
      await new DefaultBsaleHttpClient().get('/products.json');
    } catch (err: any) {
      caught = err;
    }

    expect(caught).not.toBeNull();
    expect(caught.message).toBe(
      'BSALE_HTTP_ERROR: 401 Unauthorized | {"message":"token inválido"}',
    );
    expect(caught.status).toBe(401);
  });

  it('post/patch/put siguen lanzando BSALE_HTTP_ERROR con status + cuerpo', async () => {
    const client = new DefaultBsaleHttpClient();
    const expected =
      'BSALE_HTTP_ERROR: 401 Unauthorized | {"message":"token inválido"}';

    (global.fetch as jest.Mock).mockResolvedValue(deniedResponse());
    await expect(client.post('/documents.json', {})).rejects.toThrow(expected);
    (global.fetch as jest.Mock).mockResolvedValue(deniedResponse());
    await expect(client.patch('/documents/1.json', {})).rejects.toThrow(expected);
    (global.fetch as jest.Mock).mockResolvedValue(deniedResponse());
    await expect(client.put('/documents/1.json', {})).rejects.toThrow(expected);
  });

  it('delete sigue lanzando BSALE_HTTP_ERROR y devuelve {} ante cuerpo vacío', async () => {
    const client = new DefaultBsaleHttpClient();

    (global.fetch as jest.Mock).mockResolvedValue(deniedResponse());
    await expect(client.delete('/documents/1.json')).rejects.toThrow(
      'BSALE_HTTP_ERROR: 401 Unauthorized | {"message":"token inválido"}',
    );

    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => '   ',
      json: async () => ({}),
    });
    await expect(client.delete('/documents/1.json')).resolves.toEqual({});

    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => 'no-es-json',
      json: async () => ({}),
    });
    await expect(client.delete('/documents/1.json')).resolves.toEqual({ raw: 'no-es-json' });
  });
});
