/**
 * Compartir la sesión de Shalom capturada con un FUSE (local o VPS).
 *
 * El servidor NO puede pasar el reCAPTCHA de Shalom cuando corre en un VPS
 * (IP de datacenter): la vía que funciona es capturar la sesión en el equipo
 * del operador —donde el reCAPTCHA sí se acepta— y enviarla al FUSE.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildShareRequest,
  normalizeBaseUrl,
  shareSessionCookie,
  loginToFuse,
} from './shalom-session-share.mjs';

test('arma el POST de importación contra el endpoint de sesión de Shalom', () => {
  const request = buildShareRequest({
    baseUrl: 'https://fusecontrolapp.fuseops.app/',
    token: 'jwt-de-usuario',
    cookie: 'laravel_session=abc; XSRF-TOKEN=xyz',
  });

  assert.equal(
    request.url,
    'https://fusecontrolapp.fuseops.app/api/shipping/couriers/shalom-session',
  );
  assert.equal(request.method, 'POST');
  assert.equal(request.headers['Content-Type'], 'application/json');
  assert.equal(request.headers['Authorization'], 'Bearer jwt-de-usuario');
  assert.deepEqual(JSON.parse(request.body), { cookie: 'laravel_session=abc; XSRF-TOKEN=xyz' });
});

test('sin token no inventa cabeceras de autorización', () => {
  const request = buildShareRequest({ baseUrl: 'http://localhost:3010', cookie: 'a=1' });
  assert.equal(request.headers['Authorization'], undefined);
  assert.equal(request.url, 'http://localhost:3010/api/shipping/couriers/shalom-session');
});

test('normaliza la URL de FUSE sin barras finales', () => {
  assert.equal(normalizeBaseUrl('https://fusecontrolapp.fuseops.app///'), 'https://fusecontrolapp.fuseops.app');
  assert.equal(normalizeBaseUrl('  '), '');
});

test('exige URL y sesión: sin ellas no se envía nada', () => {
  assert.throws(() => buildShareRequest({ baseUrl: '', cookie: 'a=1' }), /URL de FUSE/);
  assert.throws(() => buildShareRequest({ baseUrl: 'http://x', cookie: '' }), /sesión/i);
});

test('informa cuando FUSE responde con error', async () => {
  const result = await shareSessionCookie({
    baseUrl: 'https://fusecontrolapp.fuseops.app',
    token: 't',
    cookie: 'a=1',
    fetchImpl: async () => ({
      status: 401,
      ok: false,
      json: async () => ({ message: 'Sesión no autorizada o ausente' }),
    }),
  });

  assert.equal(result.ok, false);
  assert.match(result.message, /autorizad|no autorizad/i);
});

test('confirma el guardado cuando FUSE responde ok', async () => {
  const result = await shareSessionCookie({
    baseUrl: 'https://fusecontrolapp.fuseops.app',
    token: 't',
    cookie: 'a=1',
    fetchImpl: async () => ({
      status: 200,
      ok: true,
      json: async () => ({ ok: true, message: 'Sesión Shalom importada' }),
    }),
  });

  assert.equal(result.ok, true);
  assert.match(result.message, /compartid|importad|guardad/i);
});

test('loginToFuse: toma el token del cuerpo de la respuesta', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({ token: 'jwt-de-prueba' }),
    };
  };
  const res = await loginToFuse({
    baseUrl: 'https://fusecontrolapp.fuseops.app',
    email: 'tecnico@fuseapprl.com',
    password: 'clave',
    fetchImpl,
  });
  assert.equal(res.ok, true);
  assert.equal(res.token, 'jwt-de-prueba');
  assert.equal(calls[0].url, 'https://fusecontrolapp.fuseops.app/api/auth/login');
  assert.equal(calls[0].init.method, 'POST');
});

test('loginToFuse: si el token no viene en el cuerpo, lo toma de la cookie fuse_session', async () => {
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    headers: {
      get: (name) =>
        name.toLowerCase() === 'set-cookie' ? 'fuse_session=jwt-en-cookie; Path=/; HttpOnly' : null,
    },
    json: async () => ({ user: { id: 'x' } }),
  });
  const res = await loginToFuse({
    baseUrl: 'https://fusecontrolapp.fuseops.app',
    email: 'tecnico@fuseapprl.com',
    password: 'clave',
    fetchImpl,
  });
  assert.equal(res.ok, true);
  assert.equal(res.token, 'jwt-en-cookie');
});

test('loginToFuse: credenciales incorrectas devuelven un mensaje honesto, sin lanzar', async () => {
  const fetchImpl = async () => ({
    ok: false,
    status: 401,
    headers: { get: () => null },
    json: async () => ({ message: 'Credenciales inválidas' }),
  });
  const res = await loginToFuse({
    baseUrl: 'https://fusecontrolapp.fuseops.app',
    email: 'tecnico@fuseapprl.com',
    password: 'mala',
    fetchImpl,
  });
  assert.equal(res.ok, false);
  assert.match(res.message, /credenciales|inválid/i);
});

test('loginToFuse: sin credenciales o sin URL avisa antes de llamar a la red', async () => {
  let called = false;
  const fetchImpl = async () => {
    called = true;
    throw new Error('no debería llamar');
  };
  const sinCredenciales = await loginToFuse({
    baseUrl: 'https://x.test',
    email: '',
    password: '',
    fetchImpl,
  });
  assert.equal(sinCredenciales.ok, false);
  assert.match(sinCredenciales.message, /credenciales/i);
  const sinUrl = await loginToFuse({ baseUrl: '', email: 'a@b.c', password: 'x', fetchImpl });
  assert.equal(sinUrl.ok, false);
  assert.equal(called, false);
});

test('un fallo de red no se lanza: se devuelve un mensaje honesto', async () => {
  const result = await shareSessionCookie({
    baseUrl: 'https://fusecontrolapp.fuseops.app',
    cookie: 'a=1',
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED');
    },
  });

  assert.equal(result.ok, false);
  assert.match(result.message, /fusecontrolapp|no se pudo conectar/i);
});
