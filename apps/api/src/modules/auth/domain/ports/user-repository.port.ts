import { UserEntity } from '../entities/user.entity';

export interface IUserRepositoryPort {
  findByEmail(email: string): Promise<UserEntity | null>;
  findById(id: string): Promise<UserEntity | null>;
  incrementFailedAttempts(userId: string): Promise<number>;
  resetFailedAttempts(userId: string): Promise<void>;
  lockUser(userId: string, until: Date): Promise<void>;
}

export const USER_REPOSITORY_PORT = Symbol('IUserRepositoryPort');
