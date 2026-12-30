import { OlvaRegistryClient } from './olva-registry.client';

/**
 * T57 (S1) — Timeouts en el cliente del Registro de Envíos de Olva:
 *  · `getToken()` (:92) y `probeToken()` (:120) → `AbortSignal.timeout(15_000)`;
 *  · `request()` (:211 — catálogo de ubigeos/tiendas y el flujo de
 *    `POST /api/shipping/quote`) y `probeExtranet()` (:169) → 30_000.
 * El manejo de errores no cambia: `OLVA_TOKEN_FAILED`, `OLVA_REGISTRY_HTTP_<n>`
 * con `err.status`/`err.body`, y los probes que jamás lanzan.
 */
describe('OlvaRegistryClient — T57: timeout en token + request()', () => {
  const ENV_ORIGINAL = process.env;
  let timeoutSpy: jest.SpyInstance;

  const okJson = (body: any) => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: { get: () => null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  });

  const tokenResponse = () => okJson({ access_token: 'olva-token', expires_in: 900 });

  beforeEach(() => {
    process.env = { ...ENV_ORIGINAL };
    delete process.env.OLVA_REGISTRY_BASE_URL;
    delete process.env.OLVA_REGISTRY_CLIENT_ID;
    delete process.env.OLVA_REGISTRY_CLIENT_SECRET;
    delete process.env.OLVA_USER;
    delete process.env.OLVA_PASSWORD;
    timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
  });

  afterEach(() => {
    timeoutSpy.mockRestore();
    process.env = ENV_ORIGINAL;
  });

  it('getToken() envía AbortSignal.timeout(15_000) al intercambio client_credentials', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(tokenResponse());
    const client = new OlvaRegistryClient(undefined, fetchImpl as any);

    const token = await client.getToken();

    expect(token).toBe('olva-token');
    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toContain('/v1/token');
    expect(init.method).toBe('POST');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.signal.aborted).toBe(false);
    expect(timeoutSpy).toHaveBeenCalledWith(15_000);
  });

  it('request() del catálogo envía AbortSignal.timeout(30_000) además del token', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(okJson({ data: [{ ubigeo_code: '150101', ubigeo_id: '1392' }] }));
    const client = new OlvaRegistryClient(undefined, fetchImpl as any);

    const catalog = await client.ubigeos();

    expect(catalog.data).toHaveLength(1);
    const [tokenCall, catalogCall] = fetchImpl.mock.calls;
    expect(String(tokenCall[0])).toContain('/v1/token');
    expect(tokenCall[1].signal).toBeInstanceOf(AbortSignal);
    expect(String(catalogCall[0])).toContain('/v1/shipping-records/ubigeos');
    expect(catalogCall[1].method).toBe('GET');
    expect(catalogCall[1].signal).toBeInstanceOf(AbortSignal);
    expect(catalogCall[1].headers.Authorization).toBe('Bearer olva-token');
    expect(timeoutSpy).toHaveBeenCalledWith(15_000);
    expect(timeoutSpy).toHaveBeenCalledWith(30_000);
  });

  it('probeToken() envía la señal 15_000 y sigue sin lanzar', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(tokenResponse());
    const client = new OlvaRegistryClient(undefined, fetchImpl as any);

    const probe = await client.probeToken();

    expect(probe).toEqual({ ok: true, httpStatus: 200 });
    const [, init] = fetchImpl.mock.calls[0];
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(timeoutSpy).toHaveBeenCalledWith(15_000);
  });

  it('probeExtranet() envía la señal 30_000 y sigue devolviendo solo presencia de sesión', async () => {
    process.env.OLVA_USER = 'operador';
    process.env.OLVA_PASSWORD = 'clave';
    const fetchImpl = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: (n: string) => (n.toLowerCase() === 'set-cookie' ? 'JSESSIONID=abc; Path=/' : null) },
      json: async () => ({}),
      text: async () => '',
    });
    const client = new OlvaRegistryClient(undefined, fetchImpl as any);

    const probe = await client.probeExtranet();

    expect(probe.ok).toBe(true);
    expect(probe.sessionEstablished).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toContain('/login.xhtml');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(timeoutSpy).toHaveBeenCalledWith(30_000);
    // La contraseña jamás viaja en el cuerpo registrado por el caller:
    // solo el form de login.
    expect(String(init.body)).toContain('txtClave=clave');
  });

  it('request() conserva OLVA_REGISTRY_HTTP_<n> con status y cuerpo cuando Olva responde error', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        headers: { get: () => null },
        json: async () => ({}),
        text: async () => '{"error":"no encontrado"}',
      });
    const client = new OlvaRegistryClient(undefined, fetchImpl as any);

    let caught: any = null;
    try {
      await client.getCart('cart-1');
    } catch (err: any) {
      caught = err;
    }

    expect(caught).not.toBeNull();
    expect(caught.message).toContain('OLVA_REGISTRY_HTTP_404: GET /v1/cart/cart-1');
    expect(caught.message).toContain('no encontrado');
    expect(caught.status).toBe(404);
    expect(caught.body).toContain('no encontrado');
  });
});
