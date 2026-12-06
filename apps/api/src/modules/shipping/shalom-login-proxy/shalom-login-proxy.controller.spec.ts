import { AuthUser } from '@fuse/shared-types';
import { ShalomLoginProxyController } from './shalom-login-proxy.controller';
import { ShalomLoginProxyService } from './shalom-login-proxy.service';

/**
 * T18 — Contrato del controlador: el panel de FUSE (y el interceptor del
 * iframe) necesitan (a) cabeceras honestas + JSON, o (b) una página HTML con
 * el respaldo, y el proxy jamás debe salir de la lista blanca.
 */
const user = {
  id: 'u1',
  email: 'samir@fuseapprl.com',
  fullName: 'Samir (Dirección FUSE)',
  role: 'Ow',
} as AuthUser;

const makeRes = () => {
  const res: any = {
    headers: {} as Record<string, string>,
    statusCode: 0,
    payload: undefined as any,
    setHeader(k: string, v: string) {
      this.headers[k] = v;
      return this;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: any) {
      this.payload = body;
      return this;
    },
    send(body: any) {
      this.payload = body;
      return this;
    },
  };
  return res;
};

const makeReq = (headers: Record<string, string> = {}) => ({ headers } as any);

describe('ShalomLoginProxyController — envío (JSON vs HTML + cabeceras honestas)', () => {
  let service: { submitLogin: jest.Mock; fetchProxied: jest.Mock; buildLoginPage: jest.Mock };
  let controller: ShalomLoginProxyController;

  beforeEach(() => {
    service = {
      submitLogin: jest.fn(),
      fetchProxied: jest.fn(),
      buildLoginPage: jest.fn(),
    };
    controller = new ShalomLoginProxyController(service as unknown as ShalomLoginProxyService);
  });

  it('JSON: devuelve el estado del portal y las cabeceras que el interceptor traduce', async () => {
    service.submitLogin.mockResolvedValue({
      ok: false,
      status: 422,
      result: 'rejected',
      message: 'El portal rechazó la verificación desde esta ventana',
      body: { message: 'Token reCAPTCHA inválido.', fuse_ok: false },
    });
    const res = makeRes();

    await controller.submit(
      user,
      makeReq({ accept: 'application/json', 'x-fuse-shalom-attempt': 'att-1' }),
      res,
      { email: 'test@test', password: 'invalid' },
    );

    expect(service.submitLogin).toHaveBeenCalledWith(
      user,
      'att-1',
      expect.objectContaining({ email: 'test@test' }),
    );
    expect(res.statusCode).toBe(422);
    expect(res.headers['X-Fuse-Shalom-Result']).toBe('rejected');
    expect(decodeURIComponent(res.headers['X-Fuse-Shalom-Message'])).toBe(
      'El portal rechazó la verificación desde esta ventana',
    );
    expect(res.payload).toMatchObject({ message: 'Token reCAPTCHA inválido.' });
    expect(res.headers['Cache-Control']).toContain('no-store');
  });

  it('HTML (envío de formulario): página con «Sesión lista ✅» y aviso al panel', async () => {
    service.submitLogin.mockResolvedValue({
      ok: true,
      status: 200,
      result: 'stored',
      message: 'Sesión lista ✅',
      importedAt: '2026-11-22T19:00:00.000Z',
      body: { success: true },
    });
    const res = makeRes();

    await controller.submit(user, makeReq({ accept: 'text/html' }), res, {
      email: 'a@b.c',
      password: 'x',
    });

    expect(res.statusCode).toBe(200);
    expect(String(res.payload)).toContain('Sesión lista ✅');
    expect(String(res.payload)).toContain('fuse-shalom-login');
    expect(res.headers['X-Fuse-Shalom-Result']).toBe('stored');
    expect(res.headers['X-Fuse-Shalom-Imported-At']).toBe('2026-11-22T19:00:00.000Z');
  });

  it('HTML (fallo): página honesta con el respaldo «Abrir pro.shalom.pe en otra pestaña»', async () => {
    service.submitLogin.mockResolvedValue({
      ok: false,
      status: 422,
      result: 'rejected',
      message: 'El portal rechazó la verificación desde esta ventana',
      body: { fuse_ok: false },
    });
    const res = makeRes();

    await controller.submit(user, makeReq({ accept: 'text/html' }), res, {
      email: 'test@test',
      password: 'invalid',
    });

    expect(res.statusCode).toBe(422);
    expect(String(res.payload)).toContain('El portal rechazó la verificación desde esta ventana');
    expect(String(res.payload)).toContain('Abrir pro.shalom.pe en otra pestaña');
  });
});

describe('ShalomLoginProxyController — proxy con lista blanca SSRF', () => {
  let service: { submitLogin: jest.Mock; fetchProxied: jest.Mock; buildLoginPage: jest.Mock };
  let controller: ShalomLoginProxyController;

  beforeEach(() => {
    service = { submitLogin: jest.fn(), fetchProxied: jest.fn(), buildLoginPage: jest.fn() };
    controller = new ShalomLoginProxyController(service as unknown as ShalomLoginProxyService);
  });

  it('rechaza un destino fuera de pro.shalom.pe SIN llamar al servicio', async () => {
    const res = makeRes();
    await controller.proxyByQuery('https://evil.com/robar', makeReq(), res);
    expect(res.statusCode).toBe(400);
    expect(String(res.payload)).toContain('solo pro.shalom.pe');
    expect(service.fetchProxied).not.toHaveBeenCalled();
    expect(res.headers['Cache-Control']).toContain('no-store');
  });

  it('sirve el activo permitido con su tipo de contenido', async () => {
    service.fetchProxied.mockResolvedValue({
      status: 200,
      contentType: 'text/css; charset=utf-8',
      body: Buffer.from('body{color:red}'),
    });
    const res = makeRes();
    await controller.proxyByQuery(
      'https://pro.shalom.pe/assets/style.css',
      makeReq(),
      res,
    );
    expect(res.statusCode).toBe(200);
    expect(res.headers['Content-Type']).toContain('text/css');
    expect(String(res.payload)).toContain('body{color:red}');
    expect(service.fetchProxied).toHaveBeenCalledWith(
      'https://pro.shalom.pe/assets/style.css',
      undefined,
    );
  });

  it('la página del proxy informa al panel cuando el portal no responde (502 honesto)', async () => {
    service.buildLoginPage.mockResolvedValue({
      html: '<!DOCTYPE html><html><head></head><body>No se pudo abrir pro.shalom.pe</body></html>',
      attemptId: null,
    });
    const res = makeRes();
    await controller.page(user, res);
    expect(res.statusCode).toBe(502);
    expect(String(res.payload)).toContain('No se pudo abrir pro.shalom.pe');
    expect(res.headers['Cache-Control']).toContain('no-store');
  });
});
