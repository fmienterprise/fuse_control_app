import { DefaultShopifyGraphqlClient } from './shopify-oauth-graphql.client';

/**
 * T57 (S1) — Timeouts en el cliente OAuth + GraphQL de Shopify:
 *  · intercambio de token (:111) → `AbortSignal.timeout(15_000)`;
 *  · `requestGraphql` (:205) y `graphql` (:255) → 30_000 POR DEFECTO,
 *    respetando la señal que pase el caller (si la pasa, manda la suya).
 * El manejo de errores no cambia: `SHOPIFY_OAUTH_ERROR` con `err.status`,
 * `SHOPIFY_HTTP_ERROR` en `graphql` y `{ ok:false, status, body }` en
 * `requestGraphql`.
 */
describe('DefaultShopifyGraphqlClient — T57: timeout en token + GraphQL', () => {
  const ENV_ORIGINAL = process.env;
  const FETCH_ORIGINAL = global.fetch;
  let timeoutSpy: jest.SpyInstance;

  const okJson = (body: any) => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async () => body,
    text: async () => JSON.stringify(body),
  });

  beforeEach(() => {
    process.env = { ...ENV_ORIGINAL };
    process.env.SHOPIFY_SHOP_DOMAIN = 'tienda-test.myshopify.com';
    process.env.SHOPIFY_CLIENT_ID = 'client-id-t57';
    process.env.SHOPIFY_CLIENT_SECRET = 'client-secret-t57';
    delete process.env.SHOPIFY_ADMIN_TOKEN;
    DefaultShopifyGraphqlClient.clearTokenCache();
    global.fetch = jest.fn().mockResolvedValue(okJson({ access_token: 'tok-t57' })) as any;
    timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
  });

  afterEach(() => {
    timeoutSpy.mockRestore();
    DefaultShopifyGraphqlClient.clearTokenCache();
    global.fetch = FETCH_ORIGINAL;
    process.env = ENV_ORIGINAL;
  });

  it('el intercambio de token envía AbortSignal.timeout(15_000)', async () => {
    const client = new DefaultShopifyGraphqlClient();

    const token = await client.getAccessToken();

    expect(token).toBe('tok-t57');
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(String(url)).toBe('https://tienda-test.myshopify.com/admin/oauth/access_token');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.signal.aborted).toBe(false);
    expect(timeoutSpy).toHaveBeenCalledWith(15_000);
  });

  it('graphql() sin signal del caller envía AbortSignal.timeout(30_000)', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(okJson({ data: { ok: true } }));
    const client = new DefaultShopifyGraphqlClient();

    const res = await client.graphql('query { shop { name } }', undefined, { token: 'tok' });

    expect(res).toEqual({ data: { ok: true } });
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(String(url)).toContain('/admin/api/2024-10/graphql.json');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(timeoutSpy).toHaveBeenCalledWith(30_000);
  });

  it('requestGraphql() sin signal del caller envía AbortSignal.timeout(30_000)', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(okJson({ data: { ok: true } }));
    const client = new DefaultShopifyGraphqlClient();

    const res = await client.requestGraphql('query { shop { name } }', undefined, {
      token: 'tok',
    });

    expect(res.ok).toBe(true);
    expect(res.body).toEqual({ data: { ok: true } });
    const [, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(timeoutSpy).toHaveBeenCalledWith(30_000);
  });

  it('la signal que pase el caller se respeta tal cual (no se pisa con la por defecto)', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(okJson({ data: { ok: true } }));
    const client = new DefaultShopifyGraphqlClient();
    const callerSignal = new AbortController().signal;

    await client.graphql('query { shop { name } }', undefined, {
      token: 'tok',
      signal: callerSignal,
    });
    await client.requestGraphql('query { shop { name } }', undefined, {
      token: 'tok',
      signal: callerSignal,
    });

    const calls = (global.fetch as jest.Mock).mock.calls;
    expect(calls[0][1].signal).toBe(callerSignal);
    expect(calls[1][1].signal).toBe(callerSignal);
  });

  it('el manejo de errores queda intacto: SHOPIFY_OAUTH_ERROR con status, SHOPIFY_HTTP_ERROR y ok:false', async () => {
    const client = new DefaultShopifyGraphqlClient();

    (global.fetch as jest.Mock).mockResolvedValue({
      ok: false,
      status: 400,
      statusText: 'Bad Request',
      json: async () => ({}),
      text: async () => '{}',
    });
    let caught: any = null;
    try {
      await client.getAccessToken();
    } catch (err: any) {
      caught = err;
    }
    expect(caught).not.toBeNull();
    expect(caught.message).toBe('SHOPIFY_OAUTH_ERROR: 400 Bad Request');
    expect(caught.status).toBe(400);

    (global.fetch as jest.Mock).mockResolvedValue({
      ok: false,
      status: 429,
      statusText: 'Too Many Requests',
      json: async () => ({ errors: [{ message: 'rate limited' }] }),
      text: async () => '{}',
    });
    await expect(client.graphql('query { shop { name } }', undefined, { token: 'tok' })).rejects.toThrow(
      'SHOPIFY_HTTP_ERROR: 429 Too Many Requests',
    );

    (global.fetch as jest.Mock).mockResolvedValue({
      ok: false,
      status: 502,
      statusText: 'Bad Gateway',
      json: async () => ({ errors: [{ message: 'upstream' }] }),
      text: async () => '{}',
    });
    const failed = await client.requestGraphql('query { shop { name } }', undefined, {
      token: 'tok',
    });
    expect(failed.ok).toBe(false);
    expect(failed.status).toBe(502);
    expect(failed.body).toEqual({ errors: [{ message: 'upstream' }] });
  });
});
