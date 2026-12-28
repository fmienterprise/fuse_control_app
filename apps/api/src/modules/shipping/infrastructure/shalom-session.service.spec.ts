import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ShalomSessionService } from './shalom-session.service';
import { ShalomHttpClient } from '../../../shared/adapters/shalom/shalom-http.client';

/**
 * T15 (scope C) — Importación MANUAL de la sesión Shalom.
 *
 * El operador inicia sesión a mano en pro.shalom.pe (resuelve el CAPTCHA como
 * humano), copia el encabezado Cookie del navegador y lo pega en FUSE. La
 * sesión se guarda (courier_sessions, SQL plano ADD ONLY), se inyecta en
 * ShalomHttpClient como sesión templada y se valida de inmediato con el
 * probeSession() real. Higiene de secretos: el valor de la cookie JAMÁS se
 * registra en logs ni en audit_logs.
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

describe('ShalomSessionService — importación manual de sesión (store + probe)', () => {
  let prisma: any;
  let audit: any;
  let http: any;
  let service: ShalomSessionService;
  const user = {
    id: 'u1',
    email: 'samir@fuseapprl.com',
    fullName: 'Samir (Dirección FUSE)',
    role: 'Ow',
  } as any;

  beforeEach(() => {
    prisma = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    audit = { write: jest.fn().mockResolvedValue({}) };
    http = {
      applyManualSession: jest.fn().mockReturnValue({ instanceId: 'manual-import' }),
      restoreSession: jest.fn(),
      getSession: jest.fn().mockReturnValue(null),
      isManualSessionActive: jest.fn().mockReturnValue(true),
      probeSession: jest.fn(),
    };
    service = new ShalomSessionService(prisma, audit, http);
  });

  it('la inyecta como sesión templada, la valida con probeSession y SOLO entonces la almacena en courier_sessions', async () => {
    http.probeSession.mockResolvedValue({
      ok: true,
      httpStatus: 200,
      configured: true,
      captchaSolverConfigured: false,
      user: 'SAMIR',
    });
    const cookie = 'enviashalom_session=SECRETO-XYZ; XSRF-TOKEN=tok';

    const result = await service.importSession(cookie, user);

    // 1) persistencia (tabla añadida con SQL plano)
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const sql = prisma.$executeRaw.mock.calls[0][0].join('?');
    expect(sql).toContain('courier_sessions');
    expect(prisma.$executeRaw.mock.calls[0].slice(1)).toEqual(
      expect.arrayContaining(['shalom', cookie, 'Samir (Dirección FUSE)']),
    );

    // 2) inyección en el cliente (sesión templada)
    expect(http.applyManualSession).toHaveBeenCalledWith(cookie, expect.any(Date));

    // 3) validación inmediata
    expect(http.probeSession).toHaveBeenCalledTimes(1);

    // 4) auditoría SIN el payload de la cookie (higiene de secretos)
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'SHALOM_SESSION_IMPORTED',
        userId: 'u1',
        actorRole: 'Ow',
      }),
    );
    const written = JSON.stringify(audit.write.mock.calls[0][0].payloadDiff);
    expect(written).not.toContain('SECRETO-XYZ');
    expect(written).toContain('importedAt');

    expect(result.ok).toBe(true);
    expect(result.message).toContain('Sesión activa desde');
  });

  it('cookie inválida o sesión vencida → ok:false con ese mensaje, restaura la sesión anterior y NO audita', async () => {
    const previous = { instanceId: 'prev' };
    http.getSession.mockReturnValue(previous);
    http.probeSession.mockResolvedValue({
      ok: false,
      httpStatus: 401,
      configured: true,
      captchaSolverConfigured: false,
      message: 'unauthorized',
    });

    const result = await service.importSession('enviashalom_session=mala', user);

    expect(result.ok).toBe(false);
    expect(result.message).toBe('Cookie inválida o sesión vencida');
    expect(http.restoreSession).toHaveBeenCalledWith(previous);
    const audited = audit.write.mock.calls.map((c: any[]) => c[0].actionCode);
    expect(audited).not.toContain('SHALOM_SESSION_IMPORTED');
  });

  it('A7: una cookie rechazada por el portal NUNCA se inserta en courier_sessions (probe ANTES de persistir)', async () => {
    const previous = { instanceId: 'prev' };
    http.getSession.mockReturnValue(previous);
    http.probeSession.mockResolvedValue({
      ok: false,
      httpStatus: 401,
      configured: true,
      captchaSolverConfigured: false,
      message: 'unauthorized',
    });

    const result = await service.importSession('enviashalom_session=mala', user);

    expect(result.ok).toBe(false);
    // El INSERT jamás ocurre para una cookie que el portal rechaza
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    // ...pero la sesión templada SÍ se probó (y se restauró)
    expect(http.applyManualSession).toHaveBeenCalledWith(
      'enviashalom_session=mala',
      expect.any(Date),
    );
    expect(http.probeSession).toHaveBeenCalledTimes(1);
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('rechaza cookie vacía con BadRequest sin tocar la red ni la BD', async () => {
    await expect(service.importSession('   ', user)).rejects.toThrow(BadRequestException);
    await expect(service.importSession(undefined as any, user)).rejects.toThrow(BadRequestException);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(http.probeSession).not.toHaveBeenCalled();
  });

  it('al arrancar aplica la última sesión importada como sesión templada (warm session)', async () => {
    prisma.$queryRaw.mockResolvedValue([
      {
        payload: 'enviashalom_session=caliente',
        imported_by: 'Samir (Dirección FUSE)',
        imported_at: new Date('2026-11-21T20:00:00Z'),
      },
    ]);

    await service.onModuleInit();

    expect(http.applyManualSession).toHaveBeenCalledWith(
      'enviashalom_session=caliente',
      expect.any(Date),
    );
  });

  it('getManualInfo expone importedAt + valid (sesión manual activa y probe OK)', async () => {
    prisma.$queryRaw.mockResolvedValue([
      {
        payload: 'x',
        imported_by: 'Samir (Dirección FUSE)',
        imported_at: new Date('2026-11-21T20:00:00Z'),
      },
    ]);

    const alive = await service.getManualInfo(true);
    expect(alive).toEqual({
      importedAt: '2026-11-21T20:00:00.000Z',
      valid: true,
      importedBy: 'Samir (Dirección FUSE)',
    });

    const dead = await service.getManualInfo(false);
    expect(dead.valid).toBe(false);
    expect(dead.importedAt).toBe('2026-11-21T20:00:00.000Z');
  });

  it('sin sesión importada → importedAt null y valid false', async () => {
    prisma.$queryRaw.mockResolvedValue([]);
    const info = await service.getManualInfo(true);
    expect(info).toEqual({ importedAt: null, valid: false, importedBy: null });
  });
});

describe('ShalomHttpClient — sesión muerta sin solver: error honesto (sin intentar captcha)', () => {
  let fetchMock: jest.Mock;
  const saved: Record<string, string | undefined> = {};
  const ENV_KEYS = [
    'SHALOM_EMAIL',
    'SHALOM_PASSWORD',
    'SHALOM_API_KEY',
    'SHALOM_BASE_URL',
    'CAPTCHA_SOLVER_API_KEY',
    'CAPTCHA_V3_ENTERPRISE',
  ];

  beforeEach(() => {
    for (const k of ENV_KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
  });

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  const makeClient = () =>
    new ShalomHttpClient({ get: () => null } as unknown as ConfigService);

  it('401/409 + sin CAPTCHA_SOLVER_API_KEY → «Sesión Shalom vencida — importe una nueva sesión manual»', async () => {
    process.env.SHALOM_EMAIL = 'samir@fuseapprl.com';
    process.env.SHALOM_PASSWORD = 'secreto';
    const client = makeClient();
    client.applyManualSession('enviashalom_session=muerta');

    fetchMock
      .mockResolvedValueOnce(makeRes(401, { message: 'expired' })) // llamada autenticada
      .mockResolvedValueOnce(makeRes(204, {}, [])) // re-login: csrf
      .mockResolvedValueOnce(
        makeRes(422, { message: 'Token reCAPTCHA faltante.' }),
      ); // re-login: login

    await expect(client.get('/envia_ya/products')).rejects.toThrow(
      'Sesión Shalom vencida — importe una nueva sesión manual',
    );

    // Sin solver configurado: NUNCA se intentó resolver captcha
    const loginCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('/auth/login'));
    expect(loginCall).toBeTruthy();
    expect(JSON.parse(loginCall![1].body).recaptcha_token).toBeUndefined();
  });

  it('probeSession con la sesión manual muerta informa el mismo mensaje honesto con el estado HTTP exacto', async () => {
    process.env.SHALOM_EMAIL = 'samir@fuseapprl.com';
    process.env.SHALOM_PASSWORD = 'secreto';
    const client = makeClient();
    client.applyManualSession('enviashalom_session=muerta');

    fetchMock.mockResolvedValueOnce(makeRes(401, { message: 'expired' }));

    const probe = await client.probeSession();
    expect(probe.ok).toBe(false);
    expect(probe.httpStatus).toBe(401);
    expect(probe.message).toBe('Sesión Shalom vencida — importe una nueva sesión manual');
  });

  it('applyManualSession inyecta la cookie cruda como warm session y la marca como manual', () => {
    const client = makeClient();
    const session = client.applyManualSession(
      'enviashalom_session=abc; XSRF-TOKEN=tok%3D1',
      new Date('2026-11-21T20:00:00Z'),
    );

    expect(session.source).toBe('manual');
    expect(session.sessionCookie).toBe('enviashalom_session=abc; XSRF-TOKEN=tok%3D1');
    expect(session.xsrfToken).toBe('tok=1');
    expect(client.isManualSessionActive()).toBe(true);
    expect(client.getSession()?.importedAt?.toISOString()).toBe('2026-11-21T20:00:00.000Z');
  });
});
