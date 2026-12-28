import { UserRole } from '@fuse/shared-types';
import { UserEntity } from '../entities/user.entity';
import { IUserRepositoryPort, USER_REPOSITORY_PORT } from './user-repository.port';

function buildUser(failedAttempts = 0): UserEntity {
  return new UserEntity(
    'usr-uuid-1',
    'samir@fuseapprl.com',
    'Samir FUSE',
    '$argon2id$hash',
    UserRole.OPERATOR,
    null,
    failedAttempts,
    null,
    true,
    new Date('2024-01-15T00:00:00.000Z'),
  );
}

function withUser(
  user: UserEntity,
  patch: { failedAttempts?: number; lockedUntil?: Date | null },
): UserEntity {
  return new UserEntity(
    user.id,
    user.email,
    user.fullName,
    user.passwordHash,
    user.role,
    user.stepUpPinHash,
    patch.failedAttempts ?? user.failedAttempts,
    patch.lockedUntil !== undefined ? patch.lockedUntil : user.lockedUntil,
    user.isActive,
    user.createdAt,
  );
}

/**
 * Conforming fake: the `implements IUserRepositoryPort` clause only compiles
 * while the port contract (all five method signatures) holds, so ts-jest turns
 * any contract drift into a failing test run.
 */
class InMemoryUserRepository implements IUserRepositoryPort {
  private readonly users = new Map<string, UserEntity>();

  seed(user: UserEntity): void {
    this.users.set(user.id, user);
  }

  async findByEmail(email: string): Promise<UserEntity | null> {
    for (const user of this.users.values()) {
      if (user.email === email) return user;
    }
    return null;
  }

  async findById(id: string): Promise<UserEntity | null> {
    return this.users.get(id) ?? null;
  }

  async incrementFailedAttempts(userId: string): Promise<number> {
    const user = this.users.get(userId);
    if (!user) throw new Error(`user not found: ${userId}`);
    const updated = withUser(user, { failedAttempts: user.failedAttempts + 1 });
    this.users.set(userId, updated);
    return updated.failedAttempts;
  }

  async resetFailedAttempts(userId: string): Promise<void> {
    const user = this.users.get(userId);
    if (!user) throw new Error(`user not found: ${userId}`);
    this.users.set(userId, withUser(user, { failedAttempts: 0 }));
  }

  async lockUser(userId: string, until: Date): Promise<void> {
    const user = this.users.get(userId);
    if (!user) throw new Error(`user not found: ${userId}`);
    this.users.set(userId, withUser(user, { lockedUntil: until }));
  }
}

describe('IUserRepositoryPort contract', () => {
  it('exports a dedicated (unique) DI token symbol', () => {
    expect(typeof USER_REPOSITORY_PORT).toBe('symbol');
    expect(USER_REPOSITORY_PORT.description).toBe('IUserRepositoryPort');
    expect(USER_REPOSITORY_PORT).not.toBe(Symbol('IUserRepositoryPort'));
  });

  it('findByEmail/findById return the stored entity or null', async () => {
    const repo = new InMemoryUserRepository();
    repo.seed(buildUser());

    await expect(repo.findByEmail('samir@fuseapprl.com')).resolves.toEqual(buildUser());
    await expect(repo.findByEmail('nobody@fuseapprl.com')).resolves.toBeNull();
    await expect(repo.findById('usr-uuid-1')).resolves.toEqual(buildUser());
    await expect(repo.findById('missing-id')).resolves.toBeNull();
  });

  it('incrementFailedAttempts returns the new count and persists it', async () => {
    const repo = new InMemoryUserRepository();
    repo.seed(buildUser(0));

    await expect(repo.incrementFailedAttempts('usr-uuid-1')).resolves.toBe(1);
    await expect(repo.incrementFailedAttempts('usr-uuid-1')).resolves.toBe(2);
    await expect(repo.findById('usr-uuid-1')).resolves.toMatchObject({ failedAttempts: 2 });
  });

  it('resetFailedAttempts zeroes the persisted counter', async () => {
    const repo = new InMemoryUserRepository();
    repo.seed(buildUser(3));

    await repo.resetFailedAttempts('usr-uuid-1');
    await expect(repo.findById('usr-uuid-1')).resolves.toMatchObject({ failedAttempts: 0 });
    await expect(repo.incrementFailedAttempts('usr-uuid-1')).resolves.toBe(1);
  });

  it('lockUser persists lockedUntil so the entity reports itself locked', async () => {
    const repo = new InMemoryUserRepository();
    repo.seed(buildUser());
    const until = new Date(Date.now() + 60_000);

    await repo.lockUser('usr-uuid-1', until);

    const stored = await repo.findById('usr-uuid-1');
    expect(stored?.lockedUntil).toEqual(until);
    expect(stored?.isLocked()).toBe(true);
  });
});
