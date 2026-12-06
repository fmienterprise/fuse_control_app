import { Inject, Injectable, UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { AuthUser, LoginRequestDto, UserRole } from '@fuse/shared-types';
import { IUserRepositoryPort, USER_REPOSITORY_PORT } from '../../domain/ports/user-repository.port';
import { IPasswordHasherPort, PASSWORD_HASHER_PORT } from '../../domain/ports/password-hasher.port';
import { IJwtTokenPort, JWT_TOKEN_PORT } from '../../domain/ports/jwt-token.port';

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;

export interface LoginResult {
  user: AuthUser;
  token: string;
}

@Injectable()
export class LoginUseCase {
  constructor(
    @Inject(USER_REPOSITORY_PORT)
    private readonly userRepo: IUserRepositoryPort,
    @Inject(PASSWORD_HASHER_PORT)
    private readonly hasher: IPasswordHasherPort,
    @Inject(JWT_TOKEN_PORT)
    private readonly tokenService: IJwtTokenPort,
  ) {}

  async execute(dto: LoginRequestDto): Promise<LoginResult> {
    const user = await this.userRepo.findByEmail(dto.email.toLowerCase().trim());
    if (!user) {
      throw new UnauthorizedException('Credenciales inválidas');
    }

    if (!user.isActive) {
      throw new ForbiddenException('Usuario inactivo');
    }

    if (user.isLocked()) {
      throw new ForbiddenException(
        `Cuenta bloqueada por múltiples intentos fallidos. Intente nuevamente después de las ${user.lockedUntil?.toLocaleTimeString()}`,
      );
    }

    const isMatch = await this.hasher.verify(dto.password, user.passwordHash);
    if (!isMatch) {
      const attempts = await this.userRepo.incrementFailedAttempts(user.id);
      if (attempts >= MAX_FAILED_ATTEMPTS) {
        const lockoutEnd = new Date(Date.now() + LOCKOUT_MINUTES * 60 * 1000);
        await this.userRepo.lockUser(user.id, lockoutEnd);
        throw new ForbiddenException('Cuenta bloqueada por 15 minutos debido a 5 intentos fallidos');
      }
      throw new UnauthorizedException(`Credenciales inválidas. Intentos restantes: ${MAX_FAILED_ATTEMPTS - attempts}`);
    }

    if (user.failedAttempts > 0) {
      await this.userRepo.resetFailedAttempts(user.id);
    }

    const authUser: AuthUser = {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
    };

    const token = await this.tokenService.generateToken(authUser);

    return {
      user: authUser,
      token,
    };
  }
}
