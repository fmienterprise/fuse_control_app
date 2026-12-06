import { BadRequestException } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import {
  ShalomLoginProxyService,
  SHALOM_LOGIN_NS,
  rewriteHtml,
  resolveAllowedTarget,
  resolveTargetFromPath,
} from './shalom-login-proxy.service';
import { ShalomSessionService } from '../infrastructure/shalom-session.service';

/**
 * T18 — Proxy de inicio de sesión de Shalom (ruta embebida elegida por el
 * usuario): FUSE sirve la página de pro.shalom.pe bajo SU propio origen y
 * captura las cookies en el SERVIDOR (cero DevTools, cero pegar cookies).
 *
 * Cubierto aquí:
 *  1) reescritura de URLs del HTML (activos → /proxy?u=…, formulario → /submit);
 *  2) lista blanca SSRF estricta de pro.shalom.pe;
 *  3) captura de Set-Cookie del login real → guardada vía ShalomSessionService;
 *  4) rechazo honesto (422 de verificación / credenciales / intento expirado).
 *
 * NINGUNA prueba hace un login real: fetch está stubbeado en todo momento y
 * los valores de cookie jamás se comparan contra logs (solo contra la salida
 * esperada de almacenamiento).
 */
const user = {
  id: 'u1',
  email: 'samir@fuseapprl.com',
  fullName: 'Samir (Dirección FUSE)',
  role: 'Ow',
} as AuthUser;

type ResOpts = {
  body?: any;
  text?: string;
  buffer?: Buffer;
  setCookies?: string[];
  headers?: Record<string, string>;
};

const makeRes = (status: number, opts: ResOpts = {}) => {
  const setCookies = opts.setCookies ?? [];
  const extra: Record<string, string> = { ...(opts.headers ?? {}) };
  const textValue =
    opts.text ?? (opts.buffer ? undefined : JSON.stringify(opts.body ?? ''));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name: string) {
        const k = name.toLowerCase();
        if (k === 'set-cookie') return setCookies.join(', ');
        if (k in extra) return extra[k];
        if (k === 'content-type') return extra['content-type'] ?? 'application/json';
        return null;
      },
      getSetCookie: () => setCookies,
    },
    text: async () => textValue ?? (opts.buffer ? opts.buffer.toString('utf8') : ''),
    json: async () => JSON.parse(textValue ?? '{}'),
    arrayBuffer: async () =>
      Uint8Array.from(opts.buffer ?? Buffer.from(textValue ?? '')).buffer,
  };
};

const LOGIN_HTML = `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8" />
<base href="https://pro.shalom.pe/login/" />
<link rel="icon" href="/favicon.ico" />
<script src="https://www.google.com/recaptcha/api.js?render=SITEKEY" async defer></script>
<script type="module" crossorigin src="/assets/index-J0FQK8vM.js"></script>
<link rel="stylesheet" crossorigin href="/assets/style-CS3WD-Os.css" />
</head><body><div id="app"></div>
<form method="get" action="/login"><input name="email" /></form>
<style>.hero{background-image:url('/img/bg.png')}</style>
</body></html>`;

const attemptIdFrom = (html: string): string => {
  const m = html.match(/name="attemptId" value="([^"]+)"/);
  if (!m) throw new Error('el HTML reescrito no lleva attemptId oculto');
  return m[1];
};

describe('ShalomLoginProxyService — página del proxy (reescritura de URLs)', () => {
  let fetchMock: jest.Mock;
  let sessions: { importSession: jest.Mock };
  let service: ShalomLoginProxyService;

  beforeEach(() => {
    fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
    sessions = {
      importSession: jest
        .fn()
        .mockResolvedValue({ ok: true, message: 'ok', importedAt: '2026-11-22T19:00:00.000Z' }),
    };
    service = new ShalomLoginProxyService(sessions as unknown as ShalomSessionService);
  });

  it('reescribe los activos de pro.shalom.pe a /proxy?u=… y deja intactos los externos (Google)', async () => {
    fetchMock
      .mockResolvedValueOnce(makeRes(204, { setCookies: ['XSRF-TOKEN=csrf%3D1; path=/'] })) // csrf
      .mockResolvedValueOnce(makeRes(200, { text: LOGIN_HTML })); // página

    const { html, attemptId } = await service.buildLoginPage(user);
    expect(attemptId).toBeTruthy();

    expect(html).toContain(
      `src="${SHALOM_LOGIN_NS}/proxy/assets/index-J0FQK8vM.js?u=${encodeURIComponent(
        'https://pro.shalom.pe/assets/index-J0FQK8vM.js',
      )}"`,
    );
    expect(html).toContain(
      `href="${SHALOM_LOGIN_NS}/proxy/assets/style-CS3WD-Os.css?u=${encodeURIComponent(
        'https://pro.shalom.pe/assets/style-CS3WD-Os.css',
      )}"`,
    );
    expect(html).toContain(
      `href="${SHALOM_LOGIN_NS}/proxy/favicon.ico?u=${encodeURIComponent(
        'https://pro.shalom.pe/favicon.ico',
      )}"`,
    );
    // Externos (reCAPTCHA de Google) NO se proxean: el navegador los carga
    // directo — así no hay SSRF del lado del servidor.
    expect(html).toContain('https://www.google.com/recaptcha/api.js?render=SITEKEY');
    // <base> fuera (rompería la resolución relativa bajo /api/…)
    expect(html).not.toMatch(/<base\b/i);
    // url() dentro de CSS inline también se reescribe
    expect(html).toContain(`${SHALOM_LOGIN_NS}/proxy/img/bg.png?u=`);
  });

  it('apunta el formulario al endpoint de envío e inyecta el intento + el interceptor de XHR', async () => {
    fetchMock
      .mockResolvedValueOnce(makeRes(204, { setCookies: ['XSRF-TOKEN=csrf%3D1; path=/'] }))
      .mockResolvedValueOnce(makeRes(200, { text: LOGIN_HTML }));

    const { html, attemptId } = await service.buildLoginPage(user);

    expect(html).toContain(`action="${SHALOM_LOGIN_NS}/submit"`);
    expect(html).toContain('method="post"');
    expect(html).toContain(`name="attemptId" value="${attemptId}"`);
    // El portal es un SPA (sin <form> real): el interceptor intercepta el
    // XHR del bundle y lo mapea a /submit conservando el intento.
    expect(html).toContain('X-Fuse-Shalom-Attempt');
    expect(html).toContain(attemptId);
    expect(html).toContain('/submit');
  });

  it('cada página genera un intento aislado con su propia galleta (sin fugas entre usuarios)', async () => {
    fetchMock
      .mockResolvedValueOnce(makeRes(204, { setCookies: ['XSRF-TOKEN=a%3D1; path=/'] }))
      .mockResolvedValueOnce(makeRes(200, { text: LOGIN_HTML, setCookies: ['laravel_session=AAA; path=/'] }))
      .mockResolvedValueOnce(makeRes(204, { setCookies: ['XSRF-TOKEN=b%3D1; path=/'] }))
      .mockResolvedValueOnce(makeRes(200, { text: LOGIN_HTML, setCookies: ['laravel_session=BBB; path=/'] }));

    const a = await service.buildLoginPage(user);
    const b = await service.buildLoginPage(user);
    expect(a.attemptId).not.toBe(b.attemptId);

    // El login del intento A solo puede llevar las galletas del intento A
    fetchMock.mockResolvedValueOnce(
      makeRes(200, { body: { success: true }, setCookies: ['enviashalom_session=SECRETO-A; path=/'] }),
    );
    await service.submitLogin(user, a.attemptId!, { email: 'a@b.c', password: 'x' });

    const call = fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
    const cookieHeader = String(call[1].headers.Cookie);
    expect(cookieHeader).toContain('laravel_session=AAA');
    expect(cookieHeader).toContain('XSRF-TOKEN=a%3D1');
    expect(cookieHeader).not.toContain('BBB');
    // La cookie de sesión de FUSE (fuse_session) JAMÁS viaja al portal
    expect(cookieHeader).not.toContain('fuse_session');
  });

  it('si pro.shalom.pe no responde devuelve una página honesta con el respaldo (sin intento)', async () => {
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    const { html, attemptId } = await service.buildLoginPage(user);

    expect(attemptId).toBeNull();
    expect(html).toContain('No se pudo abrir pro.shalom.pe');
    expect(html).toContain('Abrir pro.shalom.pe en otra pestaña');
    // …y además avisa al panel padre para mostrar el respaldo
    expect(html).toContain('fuse-shalom-login');
  });
});

describe('ShalomLoginProxyService — lista blanca SSRF (solo pro.shalom.pe)', () => {
  it('acepta solo https://pro.shalom.pe (query ?u=)', () => {
    expect(resolveAllowedTarget('https://pro.shalom.pe/assets/x.js')).toBe(
      'https://pro.shalom.pe/assets/x.js',
    );
    expect(resolveAllowedTarget('https://pro.shalom.pe/login?next=1')).toBe(
      'https://pro.shalom.pe/login?next=1',
    );
  });

  it('rechaza hosts distintos, sufijos confusos, puertos, credenciales y esquemas no-https', () => {
    expect(resolveAllowedTarget('https://evil.com/x')).toBeNull();
    expect(resolveAllowedTarget('https://pro.shalom.pe.evil.com/x')).toBeNull();
    expect(resolveAllowedTarget('http://pro.shalom.pe/x')).toBeNull();
    expect(resolveAllowedTarget('https://pro.shalom.pe:8443/x')).toBeNull();
    expect(resolveAllowedTarget('https://user:pass@pro.shalom.pe/x')).toBeNull();
    expect(resolveAllowedTarget('https://169.254.169.254/latest/meta-data/')).toBeNull();
    expect(resolveAllowedTarget('file:///etc/passwd')).toBeNull();
    expect(resolveAllowedTarget('javascript:alert(1)')).toBeNull();
    expect(resolveAllowedTarget('no-es-url')).toBeNull();
    expect(resolveAllowedTarget(undefined)).toBeNull();
  });

  it('la forma por ruta (imports dinámicos del SPA) también queda anclada a pro.shalom.pe', () => {
    expect(resolveTargetFromPath(['assets', 'LoginView-BcaBGpH0.js'])).toBe(
      'https://pro.shalom.pe/assets/LoginView-BcaBGpH0.js',
    );
    // Un intento de salir del origen (//evil.com) muere en la lista blanca
    expect(resolveTargetFromPath(['..', '..', '//evil.com', 'x.js'])).toBeNull();
  });

  it('fetchProxied trae el activo permitido y NUNCA expone Set-Cookie al navegador', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      makeRes(200, {
        buffer: Buffer.from('body{color:red}'),
        headers: { 'content-type': 'text/css' },
        setCookies: ['laravel_session=SECRETO-CSS; path=/'],
      }),
    );
    (global as any).fetch = fetchMock;
    const service = new ShalomLoginProxyService({
      importSession: jest.fn(),
    } as unknown as ShalomSessionService);

    const out = await service.fetchProxied('https://pro.shalom.pe/assets/style.css');

    expect(out.status).toBe(200);
    expect(out.contentType).toContain('text/css');
    expect(out.body.toString('utf8')).toContain('body{color:red}');
    expect(JSON.stringify(out)).not.toContain('SECRETO-CSS');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fetchProxied rechaza un destino fuera de la lista blanca SIN tocar la red', async () => {
    const fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
    const service = new ShalomLoginProxyService({
      importSession: jest.fn(),
    } as unknown as ShalomSessionService);

    await expect(service.fetchProxied('https://evil.com/x')).rejects.toThrow(BadRequestException);
    await expect(service.fetchProxied('http://pro.shalom.pe/x')).rejects.toThrow(
      BadRequestException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('un redirect del portal hacia otro host no se sigue (respuesta honesta 400)', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(makeRes(302, { headers: { location: 'https://evil.com/phish' } }));
    (global as any).fetch = fetchMock;
    const service = new ShalomLoginProxyService({
      importSession: jest.fn(),
    } as unknown as ShalomSessionService);

    const out = await service.fetchProxied('https://pro.shalom.pe/redirect');

    expect(out.status).toBe(400);
    expect(fetchMock).toHaveBeenCalledTimes(1); // jamás se persigue el redirect
    expect(JSON.stringify(out)).not.toContain('evil.com');
  });
});

describe('ShalomLoginProxyService — envío del login (captura de Set-Cookie → guardado)', () => {
  let fetchMock: jest.Mock;
  let sessions: { importSession: jest.Mock };
  let service: ShalomLoginProxyService;

  const openAttempt = async (): Promise<string> => {
    fetchMock
      .mockResolvedValueOnce(makeRes(204, { setCookies: ['XSRF-TOKEN=csrf%3D1; path=/'] }))
      .mockResolvedValueOnce(
        makeRes(200, { text: LOGIN_HTML, setCookies: ['laravel_session=ANON; path=/'] }),
      );
    const { attemptId } = await service.buildLoginPage(user);
    return attemptId!;
  };

  beforeEach(() => {
    fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
    sessions = {
      importSession: jest
        .fn()
        .mockResolvedValue({ ok: true, message: 'ok', importedAt: '2026-11-22T19:00:00.000Z' }),
    };
    service = new ShalomLoginProxyService(sessions as unknown as ShalomSessionService);
  });

  it('login correcto: captura TODOS los Set-Cookie, los guarda vía ShalomSessionService y responde «Sesión lista ✅»', async () => {
    const attemptId = await openAttempt();
    fetchMock.mockResolvedValueOnce(
      makeRes(200, {
        body: { success: true, data: { user: { id: 7, name: 'SAMIR' } } },
        setCookies: [
          'enviashalom_session=SECRETO-XYZ; path=/; HttpOnly',
          'XSRF-TOKEN=nuevo%3Dtok; path=/',
        ],
      }),
    );

    const outcome = await service.submitLogin(user, attemptId, {
      email: 'samir@fuseapprl.com',
      password: 'secreto',
      recaptcha_token: 'tok-v3',
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.result).toBe('stored');
    expect(outcome.message).toBe('Sesión lista ✅');
    expect(outcome.importedAt).toBeTruthy();

    // El POST real va al endpoint del portal con JSON + XSRF de la galleta
    const call = fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
    expect(String(call[0])).toBe('https://pro.shalom.pe/api/v1/auth/login');
    expect(call[1].method).toBe('POST');
    expect(call[1].headers['X-XSRF-TOKEN']).toBe('csrf=1');
    expect(String(call[1].headers.Cookie)).toContain('laravel_session=ANON');
    // La cookie de sesión la FIJA la respuesta del portal: en la petición
    // todavía no existe (se afirma abajo, en el store)
    expect(String(call[1].headers.Cookie)).not.toContain('enviashalom_session');
    const sent = JSON.parse(call[1].body);
    expect(sent).toEqual({
      email: 'samir@fuseapprl.com',
      password: 'secreto',
      recaptcha_token: 'tok-v3',
    });

    // Guardado con la cookie COMPLETA capturada (como la haría una persona)
    expect(sessions.importSession).toHaveBeenCalledTimes(1);
    const [storedCookie, storedUser] = sessions.importSession.mock.calls[0];
    expect(String(storedCookie)).toContain('enviashalom_session=SECRETO-XYZ');
    expect(String(storedCookie)).toContain('laravel_session=ANON');
    expect(storedUser).toBe(user);

    // Higiene de secretos: el mensaje de salida jamás lleva la cookie
    expect(JSON.stringify(outcome)).not.toContain('SECRETO-XYZ');
  });

  it('el portal rechaza la verificación (422 reCAPTCHA) → fallo honesto SIN guardar nada', async () => {
    const attemptId = await openAttempt();
    const portalBody = { message: 'Token reCAPTCHA inválido o expirado.' };
    fetchMock.mockResolvedValueOnce(makeRes(422, { body: portalBody }));

    const outcome = await service.submitLogin(user, attemptId, {
      email: 'test@test',
      password: 'invalid',
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.result).toBe('rejected');
    expect(outcome.status).toBe(422);
    expect(outcome.message).toBe('El portal rechazó la verificación desde esta ventana');
    expect(outcome.body).toMatchObject(portalBody); // el detalle crudo queda disponible
    expect(sessions.importSession).not.toHaveBeenCalled();
    expect(JSON.stringify(outcome)).not.toContain('invalid'); // ni la clave enviada
  });

  it('credenciales incorrectas → mensaje claro de negocio (no jerga técnica)', async () => {
    const attemptId = await openAttempt();
    fetchMock.mockResolvedValueOnce(
      makeRes(422, { body: { errors: { email: ['These credentials do not match our records.'] } } }),
    );

    const outcome = await service.submitLogin(user, attemptId, {
      email: 'test@test',
      password: 'invalid',
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.result).toBe('rejected');
    expect(outcome.message).toBe('Correo o contraseña incorrectos.');
    expect(sessions.importSession).not.toHaveBeenCalled();
  });

  it('intento expirado o desconocido → fallo honesto SIN tocar la red', async () => {
    const before = fetchMock.mock.calls.length;
    const outcome = await service.submitLogin(user, 'intent-inexistente', {
      email: 'a@b.c',
      password: 'x',
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.result).toBe('rejected');
    expect(outcome.message).toContain('expiró');
    expect(fetchMock.mock.calls.length).toBe(before);
    expect(sessions.importSession).not.toHaveBeenCalled();
  });

  it('si el portal acepta el login pero el probe confirma que la sesión no sirve, se rechaza honestamente', async () => {
    const attemptId = await openAttempt();
    fetchMock.mockResolvedValueOnce(
      makeRes(200, { body: { success: true }, setCookies: ['enviashalom_session=MALA; path=/'] }),
    );
    sessions.importSession.mockResolvedValueOnce({
      ok: false,
      message: 'Cookie inválida o sesión vencida',
    });

    const outcome = await service.submitLogin(user, attemptId, {
      email: 'a@b.c',
      password: 'x',
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.result).toBe('rejected');
    expect(outcome.message).toContain('Shalom no confirmó la sesión');
  });

  it('sin correo o clave el portal ni se llama (validación honesta antes de salir)', async () => {
    const attemptId = await openAttempt();
    const before = fetchMock.mock.calls.length;

    const outcome = await service.submitLogin(user, attemptId, { email: '  ', password: '' });

    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain('correo y tu contraseña');
    expect(fetchMock.mock.calls.length).toBe(before);
    expect(sessions.importSession).not.toHaveBeenCalled();
  });
});

describe('rewriteHtml — utilidad pura', () => {
  it('conserva los enlaces externos y los anclas tal cual', () => {
    const html = rewriteHtml(
      '<a href="#top">x</a><a href="mailto:a@b.c">y</a><img src="data:image/png;base64,AA" />',
      'att-1',
    );
    expect(html).toContain('href="#top"');
    expect(html).toContain('mailto:a@b.c');
    expect(html).toContain('data:image/png;base64,AA');
    expect(html).not.toContain(`${SHALOM_LOGIN_NS}/proxy/`);
  });
});
