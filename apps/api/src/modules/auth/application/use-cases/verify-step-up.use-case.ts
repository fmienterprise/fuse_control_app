import { Inject, Injectable, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { IUserRepositoryPort, USER_REPOSITORY_PORT } from '../../domain/ports/user-repository.port';
import { IPasswordHasherPort, PASSWORD_HASHER_PORT } from '../../domain/ports/password-hasher.port';
import { StepUpVerifyDto, UserRole } from '@fuse/shared-types';

@Injectable()
export class VerifyStepUpUseCase {
  constructor(
    @Inject(USER_REPOSITORY_PORT)
    private readonly userRepo: IUserRepositoryPort,
    @Inject(PASSWORD_HASHER_PORT)
    private readonly hasher: IPasswordHasherPort,
  ) {}

  async execute(userId: string, dto: StepUpVerifyDto): Promise<{ verified: boolean }> {
    const user = await this.userRepo.findById(userId);
    if (!user) {
      throw new UnauthorizedException('Usuario no encontrado');
    }

    if (!user.canExecuteStepUp()) {
      throw new ForbiddenException('Su rol no cuenta con privilegios para autorizar elevación Step-Up');
    }

    if (!user.stepUpPinHash) {
      throw new ForbiddenException('El usuario no tiene configurado un PIN de seguridad Step-Up');
    }

    const isMatch = await this.hasher.verify(dto.pin, user.stepUpPinHash);
    if (!isMatch) {
      throw new ForbiddenException('PIN de autorización inválido');
    }

    return { verified: true };
  }
}
