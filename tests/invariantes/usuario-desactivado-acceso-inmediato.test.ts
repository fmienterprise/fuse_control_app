import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * INV-006 — «Un usuario desactivado pierde el acceso de inmediato.»
 * Origen: seguridad (seeds del guardian-remediation, S1).
 *
 * El login comprueba `users.isActive` (login.use-case.ts:32), pero la sesión
 * es un JWT stateless de 12 h (auth.module.ts:28): JwtAuthGuard llama a
 * JwtTokenAdapter.verifyToken, que SOLO decodifica el token sin consultar la
 * BD. Un usuario desactivado conserva acceso hasta que el token venza.
 *
 * ROJO A PROPÓSITO sobre bdb6abf (también en main): es la especificación
 * ejecutable del corrector de D3.
 */
const JWT_ADAPTER = fileURLToPath(
  new URL(
    '../../apps/api/src/modules/auth/infrastructure/adapters/jwt-token.adapter.ts',
    import.meta.url,
  ),
);
const JWT_GUARD = fileURLToPath(
  new URL('../../apps/api/src/modules/auth/infrastructure/guards/jwt-auth.guard.ts', import.meta.url),
);
const LOGIN = fileURLToPath(
  new URL('../../apps/api/src/modules/auth/application/use-cases/login.use-case.ts', import.meta.url),
);

test('INV-006 (ROJO en bdb6abf): cada petición revalida que el usuario siga activo', () => {
  const adapter = readFileSync(JWT_ADAPTER, 'utf8');
  const guard = readFileSync(JWT_GUARD, 'utf8');
  const revalida =
    /isActive/.test(adapter) ||
    /isActive/.test(guard) ||
    /findById|findByEmail|userRepo/.test(guard);
  assert.ok(
    revalida,
    'INV-006 violada: verifyToken solo decodifica el JWT (jwt-token.adapter.ts) y JwtAuthGuard no ' +
      'revalida isActive en la BD → un usuario desactivado opera hasta expiresIn 12h',
  );
});

test('INV-006 (control verde): el login sí bloquea cuentas inactivas', () => {
  const login = readFileSync(LOGIN, 'utf8');
  assert.match(
    login,
    /if \(!user\.isActive\)/,
    'el login debe rechazar isActive=false — la mitad de la promesa que sí está enforced',
  );
});
