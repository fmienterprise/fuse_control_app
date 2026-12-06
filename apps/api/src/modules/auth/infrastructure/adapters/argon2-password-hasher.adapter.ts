import { Injectable } from '@nestjs/common';
import * as argon2 from 'argon2';
import { IPasswordHasherPort } from '../../domain/ports/password-hasher.port';

@Injectable()
export class Argon2PasswordHasherAdapter implements IPasswordHasherPort {
  async hash(plain: string): Promise<string> {
    return argon2.hash(plain, {
      type: argon2.argon2id,
      memoryCost: 2 ** 16, // 64 MB
      timeCost: 3,
      parallelism: 1,
    });
  }

  async verify(plain: string, hash: string): Promise<boolean> {
    try {
      // Soporte transicional para hash SHA-256 de seeds iniciales
      if (!hash.startsWith('$argon2')) {
        const crypto = await import('crypto');
        const computed = crypto.createHash('sha256').update(plain).digest('hex');
        return computed === hash;
      }
      return await argon2.verify(hash, plain);
    } catch {
      return false;
    }
  }
}
