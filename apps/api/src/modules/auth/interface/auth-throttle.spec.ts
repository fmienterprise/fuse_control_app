import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AuthUser, UserRole } from '@fuse/shared-types';

import { AuthThrottleGuard } from '../../../main';
import { AuthController } from '../infrastructure/controllers/auth.controller';
import { LoginUseCase } from '../application/use-cases/login.use-case';
import { VerifyStepUpUseCase } from '../application/use-cases/verify-step-up.use-case';
import { JwtAuthGuard } from '../infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../infrastructure/guards/roles.guard';
import { JWT_TOKEN_PORT } from '../domain/ports/jwt-token.port';
import { USER_REPOSITORY_PORT } from '../domain/ports/user-repository.port';
import { UserEntity } from '../domain/entities/user.entity';

/**
 * R2.9 — NO EXISTÍA NINGÚN THROTTLE NI EN @nestjs/throttler NI A MANO: un
 * atacante podía probar contraseñas contra `POST /api/auth/login` (y contra el
 * PIN de `POST /api/auth/verify-step-up`) sin límite de velocidad por IP; el
 * único freno era el lockout POR CUENTA de `login.use-case.ts` (5 intentos →
 * 15 min), que no protege contra ataques distribuidos ni contra la enumeración
 * de correos.
 *
 * Este spec fija el límite por IP (10 intentos/min, ventana fija en memoria)
 * sobre las 2 rutas de auth, sin tocar el lockout por cuenta:
 *   · el 11.º intento desde la misma IP en la ventana → 429 y el caso de uso
 *     NO se invoca (10 llamadas exactas);
 *   · una IP distinta conserva su propio cupo;
 *   · las rutas de auth que no son de intento (logout) no se throtlean.
 */

const OWNER: AuthUser = {
  id: 'u-owner-1',
  email: 'owner@fuse.pe',
  fullName: 'Owner FUSE',
  role: UserRole.OWNER,
};

const tokenFor = (user: AuthUser) => Buffer.from(JSON.stringify(user)).toString('base64url');

const fakeJwtPort = {
  generateToken: jest.fn(async () => ''),
  verifyToken: jest.fn(async (token: string) =>
    JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as AuthUser,
  ),
};

const fakeUserRepo = {
  findById: jest.fn(
    async (id: string) =>
      new UserEntity(id, OWNER.email, OWNER.fullName, 'hash', UserRole.OWNER, null, 0, null, true, new Date()),
  ),
  findByEmail: jest.fn(async () => null),
  incrementFailedAttempts: jest.fn(async () => 0),
  resetFailedAttempts: jest.fn(async () => {}),
  lockUser: jest.fn(async () => {}),
};

describe('Throttle por IP de las rutas de auth (R2.9)', () => {
  let app: INestApplication;
  let base: string;

  const loginExecute = jest.fn();
  const verifyStepUpExecute = jest.fn();

  /**
   * `X-Forwarded-For` + `trust proxy` (igual que main.ts) para simular IPs de
   * origen distintas contra el mismo servidor de prueba.
   */
  const post = (path: string, ip: string, body: unknown = {}) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': ip,
        authorization: `Bearer ${tokenFor(OWNER)}`,
      },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: LoginUseCase, useValue: { execute: loginExecute } },
        { provide: VerifyStepUpUseCase, useValue: { execute: verifyStepUpExecute } },
        JwtAuthGuard,
        RolesGuard,
        { provide: JWT_TOKEN_PORT, useValue: fakeJwtPort },
        { provide: USER_REPOSITORY_PORT, useValue: fakeUserRepo },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    // Espejo de main.ts: trust proxy para leer el IP real detrás del proxy.
    app.getHttpAdapter().getInstance().set('trust proxy', 1);
    // R2.9 — el throttle global de auth registrado EXACTAMENTE como en
    // bootstrap() de main.ts (AuthThrottleGuard: 10 intentos/min por IP).
    app.useGlobalGuards(new AuthThrottleGuard());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    loginExecute.mockReset().mockResolvedValue({ user: OWNER, token: 'jwt.token' });
    verifyStepUpExecute.mockReset().mockResolvedValue({ verified: true });
  });

  it.each(['login', 'verify-step-up'])(
    'POST /api/auth/%s: el 11.º intento desde la misma IP recibe 429 y el caso de uso solo ve 10',
    async (route) => {
      const ip = `10.9.${route === 'login' ? 1 : 2}.7`;
      const statuses: number[] = [];
      for (let attempt = 1; attempt <= 11; attempt += 1) {
        const res = await post(`/api/auth/${route}`, ip, {
          email: 'owner@fuse.pe',
          password: `intento-${attempt}`,
          pin: `0000${attempt}`,
          actionCode: 'publish-order',
        });
        statuses.push(res.status);
      }

      expect(statuses.slice(0, 10)).toEqual(Array(10).fill(200));
      expect(statuses[10]).toBe(429);
      const execute =
        route === 'login' ? loginExecute : verifyStepUpExecute;
      expect(execute).toHaveBeenCalledTimes(10);
    },
  );

  it('el cupo es por IP: agotado el cupo de una IP, otra IP distinta sigue pudiendo intentar', async () => {
    const ipA = '10.9.31.7';
    const ipB = '10.9.32.7';

    for (let attempt = 1; attempt <= 11; attempt += 1) {
      await post('/api/auth/login', ipA, { email: 'owner@fuse.pe', password: `a-${attempt}` });
    }
    const blocked = await post('/api/auth/login', ipA, {
      email: 'owner@fuse.pe',
      password: 'a-12',
    });
    const otherIp = await post('/api/auth/login', ipB, {
      email: 'owner@fuse.pe',
      password: 'b-1',
    });

    expect(blocked.status).toBe(429);
    expect(otherIp.status).toBe(200);
  });

  it('control: las rutas de auth que no son de intento (logout) no se throtlean', async () => {
    const ip = '10.9.63.7';
    const statuses: number[] = [];
    for (let attempt = 1; attempt <= 12; attempt += 1) {
      const res = await fetch(`${base}/api/auth/logout`, {
        method: 'POST',
        headers: { 'x-forwarded-for': ip },
      });
      statuses.push(res.status);
    }
    expect(statuses).toEqual(Array(12).fill(200));
  });
});
