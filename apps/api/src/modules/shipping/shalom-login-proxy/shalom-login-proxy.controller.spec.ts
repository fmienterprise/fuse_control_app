import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AuthUser, UserRole } from '@fuse/shared-types';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/infrastructure/guards/roles.guard';
import { ROLES_KEY } from '../../auth/infrastructure/decorators/roles.decorator';
import { JWT_TOKEN_PORT } from '../../auth/domain/ports/jwt-token.port';
import { USER_REPOSITORY_PORT } from '../../auth/domain/ports/user-repository.port';
import { UserEntity } from '../../auth/domain/entities/user.entity';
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

/**
 * R2.2 — ESCALADA DE PRIVILEGIOS en las rutas de credenciales Shalom:
 * cualquiera autenticado (incl. CATALOG) podía lanzar el login con la
 * SHALOM_PASSWORD almacenada. Se ejercita la cadena REAL de guards que
 * Nest aplica a estas rutas (leídos de la metadata de clase/ruta): un
 * token con rol CATALOG debe recibir 403 en TODAS las rutas y los
 * SHIPPING_ROLES (Ow/Sa/Op) deben pasar.
 */
describe('ShalomLoginProxyController — control de roles (R2.2)', () => {
  const SHIPPING_ROLES = [UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR];

  /** Verificador JWT falso: el asunto del token es el payload decodificado. */
  /** Rol del último token decodificado: el mock de usuarios lo refleja. */
  let lastRole = UserRole.OWNER;
  const fakePort = {
    generateToken: async () => '',
    verifyToken: async (token: string) => {
      const user = JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as AuthUser;
      lastRole = user.role;
      return user;
    },
  };
  const fakeUserRepo = {
    findById: async (id: string) =>
      new UserEntity(id, 'a@b.c', 'Test', 'hash', lastRole, null, 0, null, true, new Date()),
    findByEmail: async () => null,
    incrementFailedAttempts: async () => 0,
    resetFailedAttempts: async () => {},
    lockUser: async () => {},
  };

  const authorizationFor = (role: string) =>
    'Bearer ' +
    Buffer.from(
      JSON.stringify({ id: `u-${role}`, email: 'a@b.c', fullName: 'Test', role }),
    ).toString('base64url');

  interface RoleRoute {
    name: string;
    mockKey: 'buildLoginPage' | 'submitLogin' | 'fetchProxied';
    run: (base: string, auth: string) => Promise<Response>;
  }

  const routes: RoleRoute[] = [
    {
      name: 'GET /shipping/couriers/shalom-login/page',
      mockKey: 'buildLoginPage',
      run: (base, auth) =>
        fetch(`${base}/shipping/couriers/shalom-login/page`, {
          headers: { authorization: auth },
        }),
    },
    {
      name: 'POST /shipping/couriers/shalom-login/submit',
      mockKey: 'submitLogin',
      run: (base, auth) =>
        fetch(`${base}/shipping/couriers/shalom-login/submit`, {
          method: 'POST',
          headers: {
            authorization: auth,
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify({ email: 'a@b.c', password: 'x' }),
        }),
    },
    {
      name: 'GET /shipping/couriers/shalom-login/proxy?u=…',
      mockKey: 'fetchProxied',
      run: (base, auth) =>
        fetch(
          `${base}/shipping/couriers/shalom-login/proxy?u=${encodeURIComponent(
            'https://pro.shalom.pe/assets/app.css',
          )}`,
          { headers: { authorization: auth } },
        ),
    },
    {
      name: 'GET /shipping/couriers/shalom-login/proxy/assets/app.js',
      mockKey: 'fetchProxied',
      run: (base, auth) =>
        fetch(`${base}/shipping/couriers/shalom-login/proxy/assets/app.js`, {
          headers: { authorization: auth },
        }),
    },
  ];

  let app: INestApplication;
  let base: string;
  let service: { submitLogin: jest.Mock; fetchProxied: jest.Mock; buildLoginPage: jest.Mock };

  beforeAll(async () => {
    service = {
      submitLogin: jest.fn(),
      fetchProxied: jest.fn(),
      buildLoginPage: jest.fn(),
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [ShalomLoginProxyController],
      providers: [
        { provide: ShalomLoginProxyService, useValue: service },
        { provide: JWT_TOKEN_PORT, useValue: fakePort },
        { provide: USER_REPOSITORY_PORT, useValue: fakeUserRepo },
        JwtAuthGuard,
        RolesGuard,
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    service.buildLoginPage.mockResolvedValue({
      html: '<!DOCTYPE html><html><body>login</body></html>',
      attemptId: 'att-1',
    });
    service.submitLogin.mockResolvedValue({
      ok: true,
      status: 200,
      result: 'stored',
      message: 'Sesión lista ✅',
      body: { ok: true },
    });
    service.fetchProxied.mockResolvedValue({
      status: 200,
      contentType: 'text/css; charset=utf-8',
      body: Buffer.from('body{}'),
    });
  });

  it('clase declarada con JwtAuthGuard + RolesGuard (contrato R2.2)', () => {
    const guards: unknown[] =
      Reflect.getMetadata('__guards__', ShalomLoginProxyController) ?? [];
    expect(guards).toContain(JwtAuthGuard);
    expect(guards).toContain(RolesGuard);
  });

  it.each(['page', 'submit', 'proxyByQuery', 'proxyByPath'])(
    'el handler %s exige SHIPPING_ROLES (metadata @Roles)',
    (handler) => {
      const fn = (ShalomLoginProxyController.prototype as any)[handler];
      expect(fn).toBeDefined();
      expect(Reflect.getMetadata(ROLES_KEY, fn)).toEqual(SHIPPING_ROLES);
    },
  );

  it.each(routes)('$name: token CATALOG → 403 y el servicio NO se invoca', async ({
    run,
    mockKey,
  }) => {
    const res = await run(base, authorizationFor(UserRole.CATALOG));
    expect(res.status).toBe(403);
    const body: any = await res.json();
    expect(String(body.message)).toContain('Su rol actual es [Cat]');
    expect(service[mockKey]).not.toHaveBeenCalled();
  });

  it.each(routes.flatMap((r) => SHIPPING_ROLES.map((role) => ({ ...r, role }))))(
    '$name con rol $role → 200 (pasa)',
    async ({ run, role, mockKey }) => {
      const res = await run(base, authorizationFor(role));
      expect(res.status).toBe(200);
      expect(service[mockKey]).toHaveBeenCalled();
    },
  );
});
