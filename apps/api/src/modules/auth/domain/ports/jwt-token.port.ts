import { AuthUser } from '@fuse/shared-types';

export interface IJwtTokenPort {
  generateToken(user: AuthUser): Promise<string>;
  verifyToken(token: string): Promise<AuthUser | null>;
}

export const JWT_TOKEN_PORT = Symbol('IJwtTokenPort');
