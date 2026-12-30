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
import { ShalomSessionCaptureController } from './shalom-session-capture.controller';
import { ShalomSessionCaptureService } from './shalom-session-capture.service';

/**
 * R2.2 — ESCALADA DE PRIVILEGIOS en la captura de sesión Shalom: la ruta
 * solo tenía JwtAuthGuard, así que cualquier rol autenticado (incl. CATALOG)
 * podía lanzar el login con la SHALOM_PASSWORD almacenada. Se ejercita la
 * cadena REAL de guards que Nest aplica a la ruta (leídos de la metadata de
 * clase/ruta): un token con rol CATALOG debe recibir 403 y los
 * SHIPPING_ROLES (Ow/Sa/Op) deben pasar, con el servicio intacto en el 403.
 */
describe('ShalomSessionCaptureController — control de roles (R2.2)', () => {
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

  const run = (base: string, auth: string) =>
    fetch(`${base}/shipping/couriers/shalom-session/capture`, {
      method: 'POST',
      headers: {
        authorization: auth,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ headed: false }),
    });

  let app: INestApplication;
  let base: string;
  let service: { capture: jest.Mock };

  /**
   * T60 (S1) — aislamiento de estado POR PRUEBA: el módulo de prueba (y con
   * él el `JwtAuthGuard` con su caché de rol por usuario de 60 s) se
   * reconstruye en cada test y `lastRole` vuelve a su valor inicial, así que
   * ninguna prueba puede heredar el estado de otra y el orden de ejecución
   * deja de importar. Antes el módulo se construía UNA vez en `beforeAll` y
   * la caché del guard vivía durante toda la suite.
   * Las aserciones no cambian (403 CATALOG / 200 Ow-Sa-Op byte a byte).
   */
  beforeEach(async () => {
    lastRole = UserRole.OWNER;
    jest.clearAllMocks();
    service = { capture: jest.fn().mockResolvedValue({ ok: true, message: 'Sesión lista ✅' }) };
    const moduleRef = await Test.createTestingModule({
      controllers: [ShalomSessionCaptureController],
      providers: [
        { provide: ShalomSessionCaptureService, useValue: service },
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

  afterEach(async () => {
    await app.close();
  });

  it('clase declarada con JwtAuthGuard + RolesGuard (contrato R2.2)', () => {
    const guards: unknown[] =
      Reflect.getMetadata('__guards__', ShalomSessionCaptureController) ?? [];
    expect(guards).toContain(JwtAuthGuard);
    expect(guards).toContain(RolesGuard);
  });

  it('el handler captureShalomSession exige SHIPPING_ROLES (metadata @Roles)', () => {
    const fn = ShalomSessionCaptureController.prototype.captureShalomSession;
    expect(Reflect.getMetadata(ROLES_KEY, fn)).toEqual(SHIPPING_ROLES);
  });

  it('token CATALOG → 403 y el servicio NO se invoca', async () => {
    const res = await run(base, authorizationFor(UserRole.CATALOG));
    expect(res.status).toBe(403);
    const body: any = await res.json();
    expect(String(body.message)).toContain('Su rol actual es [Cat]');
    expect(service.capture).not.toHaveBeenCalled();
  });

  it.each(SHIPPING_ROLES)('token con rol %s → 200 (pasa)', async (role) => {
    const res = await run(base, authorizationFor(role));
    expect(res.status).toBe(200);
    expect(service.capture).toHaveBeenCalledWith(false, expect.objectContaining({ role }));
    await res.json();
  });
});
