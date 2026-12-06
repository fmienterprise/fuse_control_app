import * as childProcess from 'child_process';
import { RequestMethod } from '@nestjs/common';
import { ShalomSessionCaptureService } from './shalom-session-capture.service';
import { ShalomSessionCaptureController } from './shalom-session-capture.controller';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';

/**
 * T18c — Captura AUTOMÁTICA de la sesión Shalom (script Playwright en
 * apps/web/scripts/shalom-session-capture.mjs).
 *
 * Contrato del endpoint POST /api/shipping/couriers/shalom-session/capture:
 *   · ok  → la cookie capturada se guarda vía ShalomSessionService (store +
 *           probe + auditoría SHALOM_SESSION_IMPORTED quién/cuándo) y la
 *           respuesta es «Sesión lista ✅»;
 *   · fail → el mensaje HONESTO del portal + sugerencia (navegador abierto o
 *           sesión a mano); NUNCA se guarda nada;
 *   · mutex → solo una captura a la vez (respuesta «en curso», sin lanzar);
 *   · timeout → mensaje honesto de tiempo agotado, sin guardar nada.
 * Higiene de secretos: la cookie jamás se registra en logs ni en auditoría.
 */
describe('ShalomSessionCaptureService — captura automática con Playwright (spawn del script)', () => {
  const user = {
    id: 'u1',
    email: 'samir@fuseapprl.com',
    fullName: 'Samir (Dirección FUSE)',
    role: 'Ow',
  } as any;

  let sessions: any;
  let service: ShalomSessionCaptureService;
  let execSpy: jest.SpyInstance;

  beforeEach(() => {
    sessions = {
      importSession: jest.fn().mockResolvedValue({
        ok: true,
        message: 'Sesión activa desde 23/11/2026, 10:00 a. m.',
        importedAt: '2026-11-23T15:00:00.000Z',
      }),
    };
    service = new ShalomSessionCaptureService(sessions as any);
    execSpy = jest.spyOn(childProcess, 'execFile');
  });

  afterEach(() => {
    execSpy.mockRestore();
  });

  const optionsOf = (callIndex = 0) => execSpy.mock.calls[callIndex][2] as any;

  /** El script termina con `stdout` legible (JSON de UNA línea) y su código. */
  const scriptRespondsWith = (stdout: string, error: any = null, stderr = '') =>
    execSpy.mockImplementation((_cmd: string, _args: string[], _opts: any, cb: any) => {
      process.nextTick(() => cb(error, stdout, stderr));
      return {} as any;
    });

  it('éxito: el script devuelve la cookie → se guarda (store + probe) y responde «Sesión lista ✅»', async () => {
    scriptRespondsWith(
      JSON.stringify({ ok: true, cookie: 'laravel_session=SECRETO-CAPTURADO; XSRF-TOKEN=tok' }) +
        '\n',
    );

    const res = await service.capture(false, user);

    // El script correcto, en apps/web, con la timeout de 200 s (sin ventana)
    expect(execSpy).toHaveBeenCalledTimes(1);
    const [cmd, args, opts] = execSpy.mock.calls[0];
    expect(String(cmd)).toContain('node');
    expect(String((args as string[])[0])).toContain('shalom-session-capture.mjs');
    expect(String(opts.cwd)).toContain('apps/web');
    expect(opts.timeout).toBe(200_000);
    // env heredada (credenciales SHALOM_* del runtime, jamás impresas)
    expect(opts.env).toEqual(expect.objectContaining(process.env));
    expect(opts.env.HEADED).toBeUndefined();

    // La cookie viaja SOLO al store (ShalomSessionService = persiste + inyecta + probe)
    expect(sessions.importSession).toHaveBeenCalledTimes(1);
    expect(sessions.importSession).toHaveBeenCalledWith(
      'laravel_session=SECRETO-CAPTURADO; XSRF-TOKEN=tok',
      user,
    );

    expect(res).toEqual({
      ok: true,
      message: 'Sesión lista ✅',
      importedAt: '2026-11-23T15:00:00.000Z',
    });
  });

  it('fallo honesto: el portal rechaza → mensaje del servidor + sugerencia, sin guardar nada', async () => {
    scriptRespondsWith(
      JSON.stringify({ ok: false, message: 'Verificación de seguridad fallida. Intenta de nuevo.' }) +
        '\n',
      Object.assign(new Error('Command failed'), { code: 1 }),
    );

    const res = await service.capture(false, user);

    expect(res.ok).toBe(false);
    expect(res.message).toBe('Verificación de seguridad fallida. Intenta de nuevo.');
    expect(res.suggestion).toContain('Abrir navegador para iniciar sesión');
    expect(res.suggestion).toContain('sesión a mano');
    expect(sessions.importSession).not.toHaveBeenCalled();
  });

  it('mutex: mientras hay una captura en curso la segunda responde «en curso» sin lanzar otro script', async () => {
    let release: (() => void) | null = null;
    execSpy.mockImplementation((_cmd: string, _args: string[], _opts: any, cb: any) => {
      release = () => cb(null, JSON.stringify({ ok: true, cookie: 'k=v' }) + '\n', '');
      return {} as any;
    });

    const first = service.capture(false, user);
    const second = await service.capture(false, user);

    expect(second.ok).toBe(false);
    expect(second.message).toContain('en curso');
    expect(execSpy).toHaveBeenCalledTimes(1); // no lanzó un segundo script

    release?.();
    const done = await first;
    expect(done.ok).toBe(true);
    expect(sessions.importSession).toHaveBeenCalledTimes(1);

    // Liberado el mutex vuelve a permitir capturas
    scriptRespondsWith(JSON.stringify({ ok: true, cookie: 'k2=v2' }) + '\n');
    const third = await service.capture(false, user);
    expect(third.ok).toBe(true);
    expect(execSpy).toHaveBeenCalledTimes(2);
  });

  it('timeout del script → mensaje honesto de tiempo agotado, sin guardar nada', async () => {
    scriptRespondsWith(
      '',
      Object.assign(new Error('kill -SIGTERM'), { killed: true, signal: 'SIGTERM', code: null }),
    );

    const res = await service.capture(false, user);

    expect(res.ok).toBe(false);
    expect(res.message).toContain('tardó más de lo esperado');
    expect(sessions.importSession).not.toHaveBeenCalled();
  });

  it('la cookie capturada NO pasa el probe del portal → ok:false honesto (no se reporta éxito)', async () => {
    scriptRespondsWith(JSON.stringify({ ok: true, cookie: 'enviashalom_session=mala' }) + '\n');
    sessions.importSession.mockResolvedValue({
      ok: false,
      message: 'Cookie inválida o sesión vencida',
    });

    const res = await service.capture(false, user);

    expect(res.ok).toBe(false);
    expect(res.message).toContain('no la confirmó');
    expect(res.message).toContain('Cookie inválida o sesión vencida');
  });

  it('headed: pasa HEADED=1 al script y amplía la timeout (una persona completa el login)', async () => {
    scriptRespondsWith(JSON.stringify({ ok: true, cookie: 'laravel_session=x' }) + '\n');

    const res = await service.capture(true, user);

    const opts = optionsOf(0);
    expect(opts.env.HEADED).toBe('1');
    expect(opts.timeout).toBeGreaterThan(200_000);
    expect(res.ok).toBe(true);
  });

  it('respuesta ilegible del script → fallo honesto sin guardar (jamás se registra la salida)', async () => {
    scriptRespondsWith('basura que no es json\n', null, 'stack de node (sin secretos)');

    const res = await service.capture(false, user);

    expect(res.ok).toBe(false);
    expect(sessions.importSession).not.toHaveBeenCalled();
  });
});

describe('ShalomSessionCaptureController — POST /api/shipping/couriers/shalom-session/capture', () => {
  const user = { id: 'u1', email: 'samir@fuseapprl.com', role: 'Ow' } as any;

  it('está bajo JwtAuthGuard, con ruta POST exacta, y delega `headed` en el servicio', async () => {
    const svc = {
      capture: jest.fn().mockResolvedValue({ ok: true, message: 'Sesión lista ✅' }),
    };
    const controller = new ShalomSessionCaptureController(svc as any);

    const res = await controller.captureShalomSession({ headed: true }, user);
    expect(svc.capture).toHaveBeenCalledWith(true, user);
    expect(res).toEqual({ ok: true, message: 'Sesión lista ✅' });

    // sin headed (o con cualquier otro cuerpo) → modo automático (headless)
    await controller.captureShalomSession({}, user);
    expect(svc.capture).toHaveBeenLastCalledWith(false, user);

    // Contrato de ruta + guard
    const method = Reflect.getMetadata(
      'method',
      ShalomSessionCaptureController.prototype.captureShalomSession,
    );
    const path = Reflect.getMetadata(
      'path',
      ShalomSessionCaptureController.prototype.captureShalomSession,
    );
    expect(method).toBe(RequestMethod.POST);
    expect(path).toBe('shalom-session/capture');
    const guards = Reflect.getMetadata('__guards__', ShalomSessionCaptureController) || [];
    expect(guards).toContain(JwtAuthGuard);
  });
});
