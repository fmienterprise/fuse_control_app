import { DefaultBsaleHttpClient } from './bsale-http.client';

describe('DefaultBsaleHttpClient', () => {
  const ENV_ORIGINAL = process.env;
  const FETCH_ORIGINAL = global.fetch;

  beforeEach(() => {
    process.env = { ...ENV_ORIGINAL };
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => '{}',
      json: async () => ({}),
    }) as any;
  });

  afterAll(() => {
    process.env = ENV_ORIGINAL;
    global.fetch = FETCH_ORIGINAL;
  });

  it('usa el host real de BSale cuando el entorno no define BSALE_API_BASE', async () => {
    delete process.env.BSALE_API_BASE;

    await new DefaultBsaleHttpClient().get('/products.json');

    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.bsale.io/v1/products.json',
      expect.anything(),
    );
  });

  it('respeta BSALE_API_BASE del entorno cuando está definido', async () => {
    process.env.BSALE_API_BASE = 'https://api.bsale.com.pe/v1';

    await new DefaultBsaleHttpClient().get('/products.json');

    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.bsale.com.pe/v1/products.json',
      expect.anything(),
    );
  });

  it('manda el token en la cabecera access_token', async () => {
    process.env.BSALE_ACCESS_TOKEN = 'token-de-prueba';

    await new DefaultBsaleHttpClient().get('/products.json');

    const [, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(init.headers.access_token).toBe('token-de-prueba');
  });
});
