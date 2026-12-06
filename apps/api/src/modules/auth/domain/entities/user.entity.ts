import { UserRole } from '@fuse/shared-types';

export class UserEntity {
  constructor(
    public readonly id: string,
    public readonly email: string,
    public readonly fullName: string,
    public readonly passwordHash: string,
    public readonly role: UserRole,
    public readonly stepUpPinHash: string | null,
    public readonly failedAttempts: number,
    public readonly lockedUntil: Date | null,
    public readonly isActive: boolean,
    public readonly createdAt: Date,
  ) {}

  public isLocked(): boolean {
    if (!this.lockedUntil) return false;
    return new Date() < this.lockedUntil;
  }

  public canExecuteStepUp(): boolean {
    return this.role === UserRole.SUPER_ADMIN || this.role === UserRole.OWNER;
  }
}
