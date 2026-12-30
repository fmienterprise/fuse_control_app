import 'reflect-metadata';
import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AuthUser, UserRole } from '@fuse/shared-types';
import { JwtAuthGuard } from './jwt-auth.guard';
import { IJwtTokenPort, JWT_TOKEN_PORT } from '../../domain/ports/jwt-token.port';
import { IUserRepositoryPort, USER_REPOSITORY_PORT } from '../../domain/ports/user-repository.port';
import { UserEntity } from '../../domain/entities/user.entity';

/**
 * T48 (S1) / D3 — un usuario desactivado (o con rol cambiado) conservaba
 * acceso hasta 12 h: `auth.module.ts` firma `expiresIn: '12h'` y
 * `JwtTokenAdapter.verifyToken` solo decodifica el JWT sin re-consultar
 * `isActive`/`role` en la base.
 *
 * El guard re-valida contra `USER_REPOSITORY_PORT` con una caché en memoria
 * por usuario (TTL de 60 s) para no hacer un SELECT por petición:
 *   · desactivado → 401 de inmediato;
 *   · reactivado → permitido de nuevo cuando expira la caché;
 *   · rol cambiado → el rol vigente se aplica dentro del TTL.
 *
 * La caché se controla con fake timers (`Date.now()`), no con espera real.
 */
describe('JwtAuthGuard — D3: re-validación de isActive/rol con caché (60 s)', () => {
  const TOKEN: string = 'jwt.aun-valido.token';
  const MAX_TTL_MS = 60_000;

  const tokenUser: AuthUser = {
    id: 'usr-uuid-1',
    email: 'samir@fuseapprl.com',
    fullName: 'Samir FUSE',
    role: UserRole.OPERATOR,
  };

  const buildUser = (isActive: boolean, role: UserRole): UserEntity =>
    new UserEntity(
      tokenUser.id,
      tokenUser.email,
      tokenUser.fullName,
      '$argon2id$v=19$m=65536,t=3,p=4$hashedpassword',
      role,
      null,
      0,
      null,
      isActive,
      new Date(),
    );

  let verifyToken: jest.MockedFunction<IJwtTokenPort['verifyToken']>;
  let findById: jest.MockedFunction<IUserRepositoryPort['findById']>;
  let moduleRef: Awaited<ReturnType<typeof compileGuard>>;

  async function compileGuard() {
    return Test.createTestingModule({
      providers: [
        JwtAuthGuard,
        { provide: JWT_TOKEN_PORT, useValue: { verifyToken } },
        {
          provide: USER_REPOSITORY_PORT,
          useValue: {
            findById,
            findByEmail: jest.fn(),
            incrementFailedAttempts: jest.fn(),
            resetFailedAttempts: jest.fn(),
            lockUser: jest.fn(),
          },
        },
      ],
    }).compile();
  }

  const contextFor = (request: Record<string, unknown>): ExecutionContext =>
    ({ switchToHttp: () => ({ getRequest: () => request }) }) as unknown as ExecutionContext;

  beforeEach(async () => {
    jest.useFakeTimers();
    verifyToken = jest.fn().mockResolvedValue(tokenUser);
    findById = jest.fn();
    moduleRef = await compileGuard();
  });

  afterEach(async () => {
    await moduleRef.close();
    jest.useRealTimers();
  });

  const guard = (): JwtAuthGuard => moduleRef.get(JwtAuthGuard);

  const cookieRequest = (): Record<string, unknown> => ({
    cookies: { fuse_session: TOKEN },
    headers: {},
  });

  it('D3: un usuario DESACTIVADO con token todavía válido recibe 401 en el guard', async () => {
    findById.mockResolvedValue(buildUser(false, UserRole.OPERATOR));

    const request = cookieRequest();
    await expect(guard().canActivate(contextFor(request))).rejects.toThrow(UnauthorizedException);
    expect(request.user).toBeUndefined();
    expect(findById).toHaveBeenCalledWith(tokenUser.id);
  });

  it('D3: reactivado → permitido de nuevo cuando expira la caché (fake timers)', async () => {
    findById.mockResolvedValue(buildUser(false, UserRole.OPERATOR));

    await expect(guard().canActivate(contextFor(cookieRequest()))).rejects.toThrow(
      UnauthorizedException,
    );
    expect(findById).toHaveBeenCalledTimes(1);

    // La desactivación queda cacheada: dentro del TTL no se vuelve a consultar.
    findById.mockResolvedValue(buildUser(true, UserRole.OPERATOR));
    await expect(guard().canActivate(contextFor(cookieRequest()))).rejects.toThrow(
      UnauthorizedException,
    );
    expect(findById).toHaveBeenCalledTimes(1);

    // Expirado el TTL, la reactivación se ve en la primera petición.
    jest.advanceTimersByTime(MAX_TTL_MS + 1);
    const request = cookieRequest();
    await expect(guard().canActivate(contextFor(request))).resolves.toBe(true);
    expect(findById).toHaveBeenCalledTimes(2);
    expect(request.user).toMatchObject({ id: tokenUser.id, role: UserRole.OPERATOR });
  });

  it('D3: un cambio de ROL se aplica dentro del TTL de 60 s', async () => {
    findById.mockResolvedValue(buildUser(true, UserRole.OPERATOR));
    const first = cookieRequest();
    await expect(guard().canActivate(contextFor(first))).resolves.toBe(true);
    expect(first.user).toMatchObject({ role: UserRole.OPERATOR });
    expect(findById).toHaveBeenCalledTimes(1);

    // El rol cambia en la base; dentro del TTL manda la caché (1 sola consulta).
    findById.mockResolvedValue(buildUser(true, UserRole.SUPER_ADMIN));
    await expect(guard().canActivate(contextFor(cookieRequest()))).resolves.toBe(true);
    expect(findById).toHaveBeenCalledTimes(1);

    // Pasado el TTL, el guard entrega el rol vigente de la base a RolesGuard.
    jest.advanceTimersByTime(MAX_TTL_MS + 1);
    const after = cookieRequest();
    await expect(guard().canActivate(contextFor(after))).resolves.toBe(true);
    expect(after.user).toMatchObject({ role: UserRole.SUPER_ADMIN });
    expect(findById).toHaveBeenCalledTimes(2);
  });

  it('D3: dentro del TTL no hay consulta a la base por petición (una sola por usuario)', async () => {
    findById.mockResolvedValue(buildUser(true, UserRole.OWNER));

    for (let i = 0; i < 3; i++) {
      await expect(guard().canActivate(contextFor(cookieRequest()))).resolves.toBe(true);
    }

    expect(findById).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(MAX_TTL_MS + 1);
    await expect(guard().canActivate(contextFor(cookieRequest()))).resolves.toBe(true);
    expect(findById).toHaveBeenCalledTimes(2);
  });

  it('D3/PRESERVE: sin token → 401 con el mensaje existente', async () => {
    await expect(guard().canActivate(contextFor({ cookies: {}, headers: {} }))).rejects.toThrow(
      'Sesión no autorizada o ausente',
    );
    expect(findById).not.toHaveBeenCalled();
  });

  it('D3/PRESERVE: token inválido → 401 con el mensaje existente', async () => {
    verifyToken.mockResolvedValue(null);

    await expect(guard().canActivate(contextFor(cookieRequest()))).rejects.toThrow(
      'Token de sesión expirado o inválido',
    );
    expect(findById).not.toHaveBeenCalled();
  });

  it('D3/PRESERVE: token por cabecera Bearer y usuario activo → permitido con sus datos', async () => {
    verifyToken.mockResolvedValue(tokenUser);
    findById.mockResolvedValue(buildUser(true, UserRole.OPERATOR));

    const request: Record<string, unknown> = {
      cookies: {},
      headers: { authorization: `Bearer ${TOKEN}` },
    };
    await expect(guard().canActivate(contextFor(request))).resolves.toBe(true);
    expect(request.user).toEqual({
      id: tokenUser.id,
      email: tokenUser.email,
      fullName: tokenUser.fullName,
      role: UserRole.OPERATOR,
    });
    expect(verifyToken).toHaveBeenCalledWith(TOKEN);
  });
});
