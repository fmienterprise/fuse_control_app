import { ConfigService } from '@nestjs/config';
import { ShalomHttpClient } from './shalom-http.client';
import { MANUAL_SESSION_REQUIRED_MSG } from './shalom-http.types';

/**
 * T57 (S1) — Timeouts en el cliente autenticado de Shalom:
 *  · `request()` (:453 — `get`/`post`/`delete`, el camino de emit/register-guide);
 *  · `rawFetch()` (:370 — csrf-cookie por defecto; el login sigue mandando
 *    su propio `SHALOM_LOGIN_TIMEOUT_MS = 150_000`);
 *  · `GET /auth/me` de `probeSession()` (:637).
 * Los valores existentes del cliente (login 150 s, binario 30 s) no cambian:
 * aquí se acota el camino autenticado con el MISMO estilo `AbortSignal.timeout`.
 */
const makeRes = (status: number, body: any, setCookies: string[] = []) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: {
    get(name: string) {
      if (name.toLowerCase() === 'set-cookie') return setCookies.join(', ');
      if (name.toLowerCase() === 'content-type') return 'application/json';
      return null;
    },
    getSetCookie: () => setCookies,
    forEach(cb: (v: string, k: string) => void) {
      for (const c of setCookies) cb('set-cookie', c.toLowerCase());
    },
  },
  json: async () => body,
  text: async () => JSON.stringify(body),
});

const csrfCookies = [
  'XSRF-TOKEN=abc123; path=/',
  'enviashalom_session=session-cookie-1; path=/; httponly',
];

describe('ShalomHttpClient — T57: timeout en el camino autenticado', () => {
  let config: { get: jest.Mock };
  let fetchMock: jest.Mock;
  let timeoutSpy: jest.SpyInstance;
  const originalEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of [
      'SHALOM_EMAIL',
      'SHALOM_PASSWORD',
      'SHALOM_API_KEY',
      'SHALOM_BASE_URL',
      'CAPTCHA_SOLVER_API_KEY',
    ]) {
      originalEnv[k] = process.env[k];
      delete process.env[k];
    }
    config = { get: jest.fn().mockReturnValue(null) };
    fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
    timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
  });

  afterEach(() => {
    for (const k of Object.keys(originalEnv)) {
      if (originalEnv[k] === undefined) delete process.env[k];
      else process.env[k] = originalEnv[k];
    }
    timeoutSpy.mockRestore();
  });

  it('request() (get/post/delete — camino de emisión) envía AbortSignal.timeout(30_000)', async () => {
    const client = new ShalomHttpClient(config as unknown as ConfigService);
    client.applyManualSession('laravel_session=sesion; XSRF-TOKEN=tok');

    fetchMock.mockResolvedValue(makeRes(200, { success: true, data: { products: [] } }));
    await client.get('/envia_ya/products');

    fetchMock.mockResolvedValue(makeRes(200, { success: true, data: {} }));
    await client.post('/envia_ya/service_order/save', { order: 1 });

    fetchMock.mockResolvedValue(makeRes(200, { success: true }));
    await client.delete('/envia_ya/cart/1');

    const calls = fetchMock.mock.calls;
    expect(calls).toHaveLength(3);
    for (const [, init] of calls) {
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(init.signal.aborted).toBe(false);
    }
    expect(timeoutSpy).toHaveBeenCalledTimes(3);
    expect(timeoutSpy).toHaveBeenCalledWith(30_000);
    // Cabeceras de sesión intactas: solo se añade el signal.
    expect(calls[0][1].headers.Cookie).toBe('laravel_session=sesion; XSRF-TOKEN=tok');
    expect(calls[0][1].headers['X-XSRF-TOKEN']).toBe('tok');
    expect(calls[1][1].method).toBe('POST');
    expect(calls[1][1].body).toBe('{"order":1}');
  });

  it('rawFetch() aplica 30_000 por defecto al csrf-cookie y el login conserva su 150_000', async () => {
    process.env.SHALOM_EMAIL = 'samir@fuseapprl.com';
    process.env.SHALOM_PASSWORD = 'secreto-prueba';

    fetchMock
      .mockResolvedValueOnce(makeRes(204, {}, csrfCookies)) // sanctum/csrf-cookie
      .mockResolvedValueOnce(makeRes(200, { success: true }, csrfCookies)) // auth/login
      .mockResolvedValueOnce(makeRes(200, { success: true, user: { id: 1, name: 'SAMIR' } })); // auth/me

    const client = new ShalomHttpClient(config as unknown as ConfigService);
    const session = await client.initializeSession();
    expect(session.sessionCookie).toContain('enviashalom_session');

    const csrfCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('csrf-cookie'));
    const loginCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('/auth/login'));
    expect(csrfCall![1].signal).toBeInstanceOf(AbortSignal);
    expect(loginCall![1].signal).toBeInstanceOf(AbortSignal);
    expect(timeoutSpy).toHaveBeenCalledWith(30_000);
    expect(timeoutSpy).toHaveBeenCalledWith(150_000);
  });

  it('probeSession() envía AbortSignal.timeout(30_000) a GET /auth/me', async () => {
    const client = new ShalomHttpClient(config as unknown as ConfigService);
    client.applyManualSession('laravel_session=sesion; XSRF-TOKEN=tok');

    fetchMock.mockResolvedValue(
      makeRes(200, { success: true, data: { user: { name: 'SAMIR' } } }),
    );
    const probe = await client.probeSession();

    expect(probe.ok).toBe(true);
    const meCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('/auth/me'));
    expect(meCall).toBeTruthy();
    expect(meCall![1].signal).toBeInstanceOf(AbortSignal);
    expect(timeoutSpy).toHaveBeenCalledWith(30_000);
  });

  it('el error honesto de sesión manual sigue intacto cuando el portal rechaza la sesión', async () => {
    const client = new ShalomHttpClient(config as unknown as ConfigService);
    client.applyManualSession('laravel_session=sesion; XSRF-TOKEN=tok');

    fetchMock.mockResolvedValue(makeRes(401, { success: false, message: 'Sesión perdida' }));

    // request() re-loguea una vez (sin credenciales → error honesto):
    // el motivo de la vía cerrada sigue siendo el mismo de siempre.
    await expect(client.get('/envia_ya/products')).rejects.toThrow(
      MANUAL_SESSION_REQUIRED_MSG,
    );
  });
});
