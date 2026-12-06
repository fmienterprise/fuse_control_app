import { ConfigService } from '@nestjs/config';
import { ShalomHttpClient } from './shalom-http.client';

/**
 * Respuestas mínimas para simular fetch de Node en los tests del cliente.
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
  'XSRF-TOKEN=abc123; expires=Sat, 21 Nov 2026 20:00:00 GMT; path=/',
  'enviashalom_session=session-cookie-1; expires=Sat, 21 Nov 2026 20:00:00 GMT; path=/; httponly',
];

describe('ShalomHttpClient — mapeo de credenciales SHALOM_EMAIL/SHALOM_PASSWORD', () => {
  let config: { get: jest.Mock };
  let fetchMock: jest.Mock;
  const originalEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of ['SHALOM_EMAIL', 'SHALOM_PASSWORD', 'SHALOM_API_KEY', 'SHALOM_BASE_URL']) {
      originalEnv[k] = process.env[k];
      delete process.env[k];
    }
    config = { get: jest.fn().mockReturnValue(null) };
    fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
  });

  afterEach(() => {
    for (const k of Object.keys(originalEnv)) {
      if (originalEnv[k] === undefined) delete process.env[k];
      else process.env[k] = originalEnv[k];
    }
  });

  it('abre sesión con SHALOM_EMAIL/SHALOM_PASSWORD de process.env aunque ConfigService no tenga valores ni SHALOM_API_KEY', async () => {
    process.env.SHALOM_EMAIL = 'samir@fuseapprl.com';
    process.env.SHALOM_PASSWORD = 'secreto-prueba';

    fetchMock
      .mockResolvedValueOnce(makeRes(204, {}, csrfCookies)) // sanctum/csrf-cookie
      .mockResolvedValueOnce(makeRes(200, { success: true }, csrfCookies)) // auth/login
      .mockResolvedValueOnce(makeRes(200, { success: true, user: { id: 1, name: 'SAMIR' } })); // auth/me

    const client = new ShalomHttpClient(config as unknown as ConfigService);
    await client.onModuleInit();

    expect(client.isAuthenticated()).toBe(true);

    const loginCall = fetchMock.mock.calls.find((c) =>
      String(c[0]).includes('/api/v1/auth/login'),
    );
    expect(loginCall).toBeTruthy();
    const loginBody = JSON.parse(loginCall![1].body);
    expect(loginBody.email).toBe('samir@fuseapprl.com');
    expect(loginBody.password).toBe('secreto-prueba');
    // El login debe respetar timeout >= 150s para el flujo pesado de Shalom
    expect(loginCall![1].signal).toBeDefined();

    // T18d — la sesión manual restaurada (courier_sessions) NO se borra:
    // (a) onModuleInit no reintenta el login si ya hay sesión viva — antes,
    //     el 422 del portal limpiaba la sesión restaurada en cada arranque.
    client.applyManualSession('laravel_session=sesion-restaurada; XSRF-TOKEN=tok', new Date());
    const callsBefore = fetchMock.mock.calls.length;
    await client.onModuleInit();
    expect(client.isAuthenticated()).toBe(true);
    expect(fetchMock.mock.calls.length).toBe(callsBefore);

    // (b) si un login posterior falla, la sesión manual SOBREVIVE al catch
    client.applyManualSession('laravel_session=sesion-restaurada; XSRF-TOKEN=tok', new Date());
    fetchMock
      .mockResolvedValueOnce(makeRes(500, { message: 'caído' })) // sanctum/csrf-cookie
      .mockResolvedValueOnce(makeRes(500, { message: 'caído' })); // auth/login
    await expect(client.initializeSession()).rejects.toThrow(/500/);
    expect(client.isAuthenticated()).toBe(true);
  });

  it('sin credenciales (ConfigService vacío y process.env sin SHALOM_EMAIL) opera en mock mode sin tocar la red', async () => {
    const client = new ShalomHttpClient(config as unknown as ConfigService);
    await client.onModuleInit();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(client.isAuthenticated()).toBe(false);
  });

  it('expone el error crudo del portal cuando el login exige reCAPTCHA (sin solver configurado)', async () => {
    process.env.SHALOM_EMAIL = 'samir@fuseapprl.com';
    process.env.SHALOM_PASSWORD = 'secreto-prueba';

    fetchMock
      .mockResolvedValueOnce(makeRes(204, {}, csrfCookies))
      .mockResolvedValueOnce(
        makeRes(422, { success: false, message: 'Token reCAPTCHA faltante.' }),
      );

    const client = new ShalomHttpClient(config as unknown as ConfigService);
    await expect(client.initializeSession()).rejects.toThrow(/422.*reCAPTCHA|reCAPTCHA/s);
  });

  it('con reCAPTCHA y sin solver el login directo queda fuera de servicio: no reintenta en cada llamada y nombra la captura por Playwright', async () => {
    process.env.SHALOM_EMAIL = 'samir@fuseapprl.com';
    process.env.SHALOM_PASSWORD = 'secreto-prueba';

    fetchMock
      .mockResolvedValueOnce(makeRes(204, {}, csrfCookies))
      .mockResolvedValueOnce(
        makeRes(422, { success: false, message: 'Token reCAPTCHA faltante.' }),
      );

    const client = new ShalomHttpClient(config as unknown as ConfigService);
    await client.onModuleInit();

    const loginCalls = () =>
      fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/v1/auth/login')).length;
    expect(loginCalls()).toBe(1);

    // Una llamada posterior que necesita sesión no vuelve a golpear el portal:
    // propaga el motivo de la vía cerrada y apunta a la solución propia.
    await expect(client.ensureValidSession()).rejects.toThrow(
      /captura de sesión por Playwright/,
    );
    expect(loginCalls()).toBe(1);
  });

  it('con CAPTCHA_SOLVER_API_KEY usa el solver (createTask→poll→token) y reintenta el login', async () => {
    process.env.SHALOM_EMAIL = 'samir@fuseapprl.com';
    process.env.SHALOM_PASSWORD = 'secreto-prueba';

    fetchMock
      .mockResolvedValueOnce(makeRes(204, {}, csrfCookies)) // csrf-cookie
      .mockResolvedValueOnce(makeRes(422, { message: 'Token reCAPTCHA faltante.' })) // intento 1
      .mockResolvedValueOnce(makeRes(200, { success: true }, csrfCookies)) // retry con token
      .mockResolvedValueOnce(makeRes(200, { success: true, user: { id: 1 } })); // auth/me

    const solver = { solve: jest.fn().mockResolvedValue('captcha-token-1') };
    const client = new ShalomHttpClient(
      config as unknown as ConfigService,
      solver as any,
    );
    await client.onModuleInit();

    expect(solver.solve).toHaveBeenCalledWith('login');
    expect(client.isAuthenticated()).toBe(true);

    const loginCalls = fetchMock.mock.calls.filter((c) =>
      String(c[0]).includes('/api/v1/auth/login'),
    );
    expect(loginCalls).toHaveLength(2);
    expect(JSON.parse(loginCalls[1][1].body).recaptcha_token).toBe('captcha-token-1');
  });

  it('re-login automático cuando la sesión expira (401) en una llamada autenticada', async () => {
    process.env.SHALOM_EMAIL = 'samir@fuseapprl.com';
    process.env.SHALOM_PASSWORD = 'secreto-prueba';

    fetchMock
      .mockResolvedValueOnce(makeRes(204, {}, csrfCookies))
      .mockResolvedValueOnce(makeRes(200, { success: true }, csrfCookies))
      .mockResolvedValueOnce(makeRes(200, { success: true, user: { id: 1 } }))
      .mockResolvedValueOnce(makeRes(401, { success: false, message: 'Sesión perdida' })) // get falla
      .mockResolvedValueOnce(makeRes(204, {}, csrfCookies)) // re-login: csrf
      .mockResolvedValueOnce(makeRes(200, { success: true }, csrfCookies)) // re-login: login
      .mockResolvedValueOnce(makeRes(200, { success: true, user: { id: 1 } })) // re-login: me
      .mockResolvedValueOnce(makeRes(200, { success: true, data: { status: 'READY' } })); // retry get

    const client = new ShalomHttpClient(config as unknown as ConfigService);
    await client.onModuleInit();

    const res = await client.get('/envia_ya/products');
    expect(res.success).toBe(true);
  });
});
