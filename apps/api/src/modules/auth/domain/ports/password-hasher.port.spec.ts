import { IPasswordHasherPort, PASSWORD_HASHER_PORT } from './password-hasher.port';

/**
 * Conforming fake: the `implements IPasswordHasherPort` clause only compiles
 * while the port contract (hash/verify signatures) holds, so ts-jest turns any
 * contract drift into a failing test run.
 */
class InMemoryPasswordHasher implements IPasswordHasherPort {
  private readonly store = new Map<string, string>(); // hash → plain
  private seq = 0;

  async hash(plain: string): Promise<string> {
    const hash = `hash-${++this.seq}`;
    this.store.set(hash, plain);
    return hash;
  }

  async verify(plain: string, hash: string): Promise<boolean> {
    return this.store.get(hash) === plain;
  }
}

describe('IPasswordHasherPort contract', () => {
  it('exports a dedicated (unique) DI token symbol', () => {
    expect(typeof PASSWORD_HASHER_PORT).toBe('symbol');
    expect(PASSWORD_HASHER_PORT.description).toBe('IPasswordHasherPort');
    expect(PASSWORD_HASHER_PORT).not.toBe(Symbol('IPasswordHasherPort'));
  });

  it('a conforming fake verifies a hash against its original plain and rejects wrong input', async () => {
    const hasher: IPasswordHasherPort = new InMemoryPasswordHasher();

    const hash = await hasher.hash('CorrectPassword123!');
    expect(typeof hash).toBe('string');

    await expect(hasher.verify('CorrectPassword123!', hash)).resolves.toBe(true);
    await expect(hasher.verify('WrongPassword', hash)).resolves.toBe(false);
    await expect(hasher.verify('CorrectPassword123!', 'unknown-hash')).resolves.toBe(false);
  });
});
