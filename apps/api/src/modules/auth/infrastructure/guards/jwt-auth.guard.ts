import { CanActivate, ExecutionContext, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { IJwtTokenPort, JWT_TOKEN_PORT } from '../../domain/ports/jwt-token.port';
import { IUserRepositoryPort, USER_REPOSITORY_PORT } from '../../domain/ports/user-repository.port';

/**
 * Estado de un usuario consultado en la base, con su marca de tiempo de
 * consulta (para el TTL de la caché en memoria).
 */
interface CachedUserState {
  isActive: boolean;
  role: AuthUser['role'] | null;
  checkedAtMs: number;
}

/**
 * T48 (S1) / D3 — un usuario desactivado (o con rol cambiado) conservaba
 * acceso hasta 12 h: `auth.module.ts` firma el JWT con `expiresIn: '12h'` y
 * `JwtTokenAdapter.verifyToken` solo lo decodifica, sin re-consultar la base.
 *
 * Este guard re-valida `isActive`/`role` contra `USER_REPOSITORY_PORT` después
 * de verificar el token, con una caché en memoria por usuario (TTL de 60 s)
 * para no hacer un SELECT por petición:
 *   · desactivado → 401 de inmediato (el estado también se cachea);
 *   · reactivado  → permitido de nuevo cuando expira el TTL (≤ 60 s);
 *   · rol cambiado → se entrega a `RolesGuard` el rol vigente de la base,
 *     nunca el rol con el que se emitió el token.
 * Si la consulta a la base falla, la excepción se propaga y la petición se
 * rechaza (fail closed). El flujo de login no cambia.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  /** Ventana máxima sin re-consultar la base por usuario (60 s). */
  static readonly USER_RECHECK_TTL_MS = 60_000;

  private readonly userStateCache = new Map<string, CachedUserState>();

  constructor(
    @Inject(JWT_TOKEN_PORT)
    private readonly jwtTokenPort: IJwtTokenPort,
    @Inject(USER_REPOSITORY_PORT)
    private readonly userRepo: IUserRepositoryPort,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    
    // 1. Extraer desde cookie HttpOnly 'fuse_session' o cabecera Authorization
    let token = request.cookies?.['fuse_session'];
    if (!token) {
      const authHeader = request.headers['authorization'];
      if (authHeader && authHeader.startsWith('Bearer ')) {
        token = authHeader.substring(7);
      }
    }

    if (!token) {
      throw new UnauthorizedException('Sesión no autorizada o ausente');
    }

    const user = await this.jwtTokenPort.verifyToken(token);
    if (!user) {
      throw new UnauthorizedException('Token de sesión expirado o inválido');
    }

    // 2. D3 — re-validar contra la base: el token sigue siendo criptográficamente
    // válido, pero la CUENTA puede haber sido desactivada o haber cambiado de rol
    // después del login (hasta 12 h de vigencia del JWT).
    const state = await this.getUserState(user.id);
    if (!state.isActive) {
      throw new UnauthorizedException('Usuario desactivado o eliminado');
    }

    // 3. Rol vigente de la base (no el rol con el que se emitió el token).
    request.user = { ...user, role: state.role ?? user.role };
    return true;
  }

  /** Estado del usuario con caché en memoria por `userId` y TTL de 60 s. */
  private async getUserState(userId: string): Promise<CachedUserState> {
    const now = Date.now();
    const cached = this.userStateCache.get(userId);
    if (cached && now - cached.checkedAtMs < JwtAuthGuard.USER_RECHECK_TTL_MS) {
      return cached;
    }
    const dbUser = await this.userRepo.findById(userId);
    const state: CachedUserState = {
      isActive: Boolean(dbUser?.isActive),
      role: dbUser?.role ?? null,
      checkedAtMs: now,
    };
    this.userStateCache.set(userId, state);
    return state;
  }
}
