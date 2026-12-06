import { CanActivate, ExecutionContext, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { IJwtTokenPort, JWT_TOKEN_PORT } from '../../domain/ports/jwt-token.port';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    @Inject(JWT_TOKEN_PORT)
    private readonly jwtTokenPort: IJwtTokenPort,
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

    request.user = user;
    return true;
  }
}
