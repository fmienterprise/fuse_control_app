import { UserRole } from '@fuse/shared-types';
import { UserEntity } from './user.entity';

const NOW = new Date('2024-06-01T12:00:00.000Z');

function buildUser(role: UserRole = UserRole.OPERATOR, lockedUntil: Date | null = null): UserEntity {
  return new UserEntity(
    'usr-uuid-1',
    'samir@fuseapprl.com',
    'Samir FUSE',
    '$argon2id$v=19$m=65536,t=3,p=4$hashedpassword',
    role,
    'pin-hash-1',
    3,
    lockedUntil,
    true,
    new Date('2024-01-15T00:00:00.000Z'),
  );
}

describe('UserEntity', () => {
  it('exposes every constructor argument as a public readonly field', () => {
    const createdAt = new Date('2024-01-15T00:00:00.000Z');
    const user = new UserEntity(
      'id-1',
      'samir@fuseapprl.com',
      'Samir FUSE',
      'hash-1',
      UserRole.OWNER,
      'pin-1',
      2,
      null,
      true,
      createdAt,
    );

    expect(user).toEqual({
      id: 'id-1',
      email: 'samir@fuseapprl.com',
      fullName: 'Samir FUSE',
      passwordHash: 'hash-1',
      role: UserRole.OWNER,
      stepUpPinHash: 'pin-1',
      failedAttempts: 2,
      lockedUntil: null,
      isActive: true,
      createdAt,
    });
  });

  describe('isLocked()', () => {
    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(NOW);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('is never locked when lockedUntil is null', () => {
      expect(buildUser(UserRole.OPERATOR, null).isLocked()).toBe(false);
    });

    it('is locked while lockedUntil is in the future', () => {
      const user = buildUser(UserRole.OPERATOR, new Date(NOW.getTime() + 60_000));
      expect(user.isLocked()).toBe(true);
    });

    it('is unlocked once lockedUntil has passed', () => {
      const user = buildUser(UserRole.OPERATOR, new Date(NOW.getTime() - 60_000));
      expect(user.isLocked()).toBe(false);
    });

    it('boundary: lockedUntil exactly equal to now counts as expired (strict < comparison)', () => {
      const user = buildUser(UserRole.OPERATOR, new Date(NOW.getTime()));
      expect(user.isLocked()).toBe(false);
    });

    it('boundary: lockedUntil one millisecond after now is still locked', () => {
      const user = buildUser(UserRole.OPERATOR, new Date(NOW.getTime() + 1));
      expect(user.isLocked()).toBe(true);
    });
  });

  describe('canExecuteStepUp()', () => {
    it.each([
      [UserRole.SUPER_ADMIN, true],
      [UserRole.OWNER, true],
      [UserRole.OPERATOR, false],
      [UserRole.CATALOG, false],
    ])('role %s → step-up allowed: %s', (role, expected) => {
      expect(buildUser(role).canExecuteStepUp()).toBe(expected);
    });
  });
});
