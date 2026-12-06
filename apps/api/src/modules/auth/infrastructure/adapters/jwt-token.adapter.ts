import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthUser } from '@fuse/shared-types';
import { IJwtTokenPort } from '../../domain/ports/jwt-token.port';

@Injectable()
export class JwtTokenAdapter implements IJwtTokenPort {
  constructor(private readonly jwtService: JwtService) {}

  async generateToken(user: AuthUser): Promise<string> {
    const payload = {
      sub: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
    };
    return this.jwtService.signAsync(payload);
  }

  async verifyToken(token: string): Promise<AuthUser | null> {
    try {
      const decoded = await this.jwtService.verifyAsync(token);
      return {
        id: decoded.sub,
        email: decoded.email,
        fullName: decoded.fullName,
        role: decoded.role,
      };
    } catch {
      return null;
    }
  }
}
