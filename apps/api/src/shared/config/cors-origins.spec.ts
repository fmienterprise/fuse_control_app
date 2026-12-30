import {
  DEFAULT_CORS_ORIGINS,
  isAllowedCorsOrigin,
  resolveCorsOrigins,
  resolveCorsPolicy,
} from './cors-origins';

describe('resolveCorsOrigins', () => {
  it('permite el dominio de producción del panel', () => {
    expect(DEFAULT_CORS_ORIGINS).toContain('https://fusecontrolapp.fuseops.app');
    expect(DEFAULT_CORS_ORIGINS).toContain('http://fusecontrolapp.fuseops.app');
  });

  it('ya no permite el dominio anterior', () => {
    expect(DEFAULT_CORS_ORIGINS).not.toContain('https://fusecontrolapp.fmienterprise.online');
    expect(DEFAULT_CORS_ORIGINS).not.toContain('http://fusecontrolapp.fmienterprise.online');
  });

  it('mantiene el panel local de desarrollo', () => {
    expect(DEFAULT_CORS_ORIGINS).toContain('http://localhost:3020');
    expect(DEFAULT_CORS_ORIGINS).toContain('http://localhost:3000');
  });

  it('une los orígenes del entorno sin duplicar ni dejar vacíos', () => {
    const result = resolveCorsOrigins(
      'http://localhost:3020, https://fusecontrolapp.fuseops.app , ,https://otro.example',
    );

    expect(result).toContain('https://otro.example');
    expect(result.filter((o) => o === 'http://localhost:3020')).toHaveLength(1);
    expect(result).not.toContain('');
  });

  it('funciona sin variable de entorno', () => {
    expect(resolveCorsOrigins(undefined)).toEqual(DEFAULT_CORS_ORIGINS);
  });
});

describe('isAllowedCorsOrigin — extensiones del navegador (FUSE × Shalom)', () => {
  it('permite el origin de una extensión cuando no hay lista explícita', () => {
    // Sin este permiso el preflight responde 404 y la extensión no puede
    // compartir la sesión con el VPS (verificado en vivo).
    const policy = resolveCorsPolicy(undefined, undefined);
    expect(isAllowedCorsOrigin('chrome-extension://abcdefghijklmnop', policy)).toBe(true);
  });

  it('acota las extensiones a la lista explícita cuando existe', () => {
    const policy = resolveCorsPolicy(undefined, 'chrome-extension://abc');
    expect(isAllowedCorsOrigin('chrome-extension://abc', policy)).toBe(true);
    expect(isAllowedCorsOrigin('chrome-extension://otro', policy)).toBe(false);
  });

  it('sigue rechazando origins desconocidos', () => {
    const policy = resolveCorsPolicy(undefined, undefined);
    expect(isAllowedCorsOrigin('https://otro.example', policy)).toBe(false);
  });

  it('acepta las peticiones sin origin (curl, backend a backend)', () => {
    expect(isAllowedCorsOrigin(undefined, resolveCorsPolicy())).toBe(true);
  });
});
