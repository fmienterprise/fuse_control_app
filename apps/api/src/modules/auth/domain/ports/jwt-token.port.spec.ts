import { AuthUser, UserRole } from '@fuse/shared-types';
import { IJwtTokenPort, JWT_TOKEN_PORT } from './jwt-token.port';

/**
 * Conforming fake: the `implements IJwtTokenPort` clause only compiles while
 * the port contract (generateToken/verifyToken signatures) holds, so ts-jest
 * turns any contract drift into a failing test run.
 */
class InMemoryJwtTokenPort implements IJwtTokenPort {
  private readonly tokens = new Map<string, AuthUser>();
  private seq = 0;

  async generateToken(user: AuthUser): Promise<string> {
    const token = `token-${++this.seq}`;
    this.tokens.set(token, user);
    return token;
  }

  async verifyToken(token: string): Promise<AuthUser | null> {
    return this.tokens.get(token) ?? null;
  }
}

const authUser: AuthUser = {
  id: 'usr-uuid-1',
  email: 'samir@fuseapprl.com',
  fullName: 'Samir FUSE',
  role: UserRole.OWNER,
};

describe('IJwtTokenPort contract', () => {
  it('exports a dedicated (unique) DI token symbol', () => {
    expect(typeof JWT_TOKEN_PORT).toBe('symbol');
    expect(JWT_TOKEN_PORT.description).toBe('IJwtTokenPort');
    // Unique token: an equal-looking symbol must not collide with it.
    expect(JWT_TOKEN_PORT).not.toBe(Symbol('IJwtTokenPort'));
  });

  it('a conforming fake issues verifiable tokens and rejects unknown ones', async () => {
    const port: IJwtTokenPort = new InMemoryJwtTokenPort();

    const token = await port.generateToken(authUser);
    expect(typeof token).toBe('string');

    await expect(port.verifyToken(token)).resolves.toEqual(authUser);
    await expect(port.verifyToken('forged-token')).resolves.toBeNull();
  });
});
