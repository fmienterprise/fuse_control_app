import { Injectable } from '@nestjs/common';
import { IUserRepositoryPort } from '../../domain/ports/user-repository.port';
import { UserEntity } from '../../domain/entities/user.entity';
import { PrismaService } from '../../../../shared/infrastructure/prisma.service';
import { UserRole } from '@fuse/shared-types';

@Injectable()
export class PrismaUserRepositoryAdapter implements IUserRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  private toDomain(model: any): UserEntity {
    return new UserEntity(
      model.id,
      model.email,
      model.fullName,
      model.passwordHash,
      model.role as UserRole,
      model.stepUpPinHash,
      model.failedAttempts,
      model.lockedUntil,
      model.isActive,
      model.createdAt,
    );
  }

  async findByEmail(email: string): Promise<UserEntity | null> {
    const user = await this.prisma.user.findUnique({
      where: { email },
    });
    return user ? this.toDomain(user) : null;
  }

  async findById(id: string): Promise<UserEntity | null> {
    const user = await this.prisma.user.findUnique({
      where: { id },
    });
    return user ? this.toDomain(user) : null;
  }

  async incrementFailedAttempts(userId: string): Promise<number> {
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        failedAttempts: { increment: 1 },
      },
    });
    return updated.failedAttempts;
  }

  async resetFailedAttempts(userId: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        failedAttempts: 0,
        lockedUntil: null,
      },
    });
  }

  async lockUser(userId: string, until: Date): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        lockedUntil: until,
      },
    });
  }
}
