'use strict';
/**
 * FUSE × Shalom — pruebas de la lógica pura (shared.js).
 * Sin dependencias: `node --test extensions/shalom-bridge/test/`
 *
 * Cubre la serialización del encabezado Cookie (incl. caracteres especiales)
 * y la URL de FUSE (opciones del usuario).
 */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULT_FUSE_URL,
  serializeCookieHeader,
  normalizeFuseUrl,
  buildShareUrl,
  pickFuseUrl,
  detectFuseUrlFromCookies,
} = require('../shared.js');

describe('serializeCookieHeader — galletas de chrome.cookies.getAll → Cookie header', () => {
  test('une nombre=valor con «; » preservando el orden del navegador', () => {
    const cookies = [
      { name: 'laravel_session', value: 'abc123' },
      { name: 'XSRF-TOKEN', value: 'tok' },
      { name: 'enviashalom_session', value: 'xyz' },
    ];
    assert.equal(
      serializeCookieHeader(cookies),
      'laravel_session=abc123; XSRF-TOKEN=tok; enviashalom_session=xyz',
    );
  });

  test('caracteres especiales viajan tal cual (URL-encoded, =, &, %, unicode)', () => {
    const cookies = [
      { name: 'XSRF-TOKEN', value: 'eyJpdiI6Ijw%2Bfi/0%3D%3D' },
      { name: 'laravel_session', value: 'a=b&c=d' },
      { name: 'cliente', value: 'Renzo Fabián Huacan — Ñandú' },
      { name: 'ruta', value: '/ventas?tab=1&orden=fecha' },
    ];
    assert.equal(
      serializeCookieHeader(cookies),
      'XSRF-TOKEN=eyJpdiI6Ijw%2Bfi/0%3D%3D; laravel_session=a=b&c=d; ' +
        'cliente=Renzo Fabián Huacan — Ñandú; ruta=/ventas?tab=1&orden=fecha',
    );
  });

  test('valores vacíos se conservan como «nombre=» (una cookie sin valor sigue siendo real)', () => {
    assert.equal(
      serializeCookieHeader([
        { name: 'flag', value: '' },
        { name: 'otra', value: 'x' },
      ]),
      'flag=; otra=x',
    );
  });

  test('descarta entradas sin nombre útil (vacío, con espacios o malformadas)', () => {
    assert.equal(
      serializeCookieHeader([
        { name: '  ', value: 'se-borra' },
        { name: '', value: 'se-borra' },
        { value: 'sin-nombre' },
        null,
        undefined,
        'no-es-objeto',
        { name: 'buena', value: '1' },
      ]),
      'buena=1',
    );
  });

  test('recorta el nombre y convierte valores no-string a texto', () => {
    assert.equal(
      serializeCookieHeader([
        { name: '  pin  ', value: '1234' },
        { name: 'visitas', value: 7 },
      ]),
      'pin=1234; visitas=7',
    );
  });

  test('entrada no-array o vacía → cadena vacía (nunca «undefined»)', () => {
    assert.equal(serializeCookieHeader([]), '');
    assert.equal(serializeCookieHeader(undefined), '');
    assert.equal(serializeCookieHeader(null), '');
    assert.equal(serializeCookieHeader('laravel_session=x'), '');
    assert.equal(serializeCookieHeader({ name: 'a', value: 'b' }), '');
  });
});

describe('pickFuseUrl — la URL configurada manda; si no, la detectada', () => {
  test('usa la URL configurada por el usuario', () => {
    assert.equal(
      pickFuseUrl('https://fusecontrolapp.fuseops.app/', 'http://localhost:3020'),
      'https://fusecontrolapp.fuseops.app',
    );
  });

  test('sin URL configurada usa la detectada en el navegador', () => {
    assert.equal(
      pickFuseUrl('', 'https://fusecontrolapp.fuseops.app'),
      'https://fusecontrolapp.fuseops.app',
    );
  });

  test('sin ninguna de las dos, el default local', () => {
    assert.equal(pickFuseUrl('', ''), 'http://localhost:3010');
    assert.equal(pickFuseUrl(undefined, undefined), 'http://localhost:3010');
  });
});

describe('detectFuseUrlFromCookies — el FUSE donde el usuario tiene sesión', () => {
  test('detecta producción por la cookie de sesión del panel', () => {
    assert.equal(
      detectFuseUrlFromCookies([
        { name: 'fuse_session', domain: 'fusecontrolapp.fuseops.app', secure: true },
      ]),
      'https://fusecontrolapp.fuseops.app',
    );
  });

  test('detecta el API local (no el panel web: es el host permitido)', () => {
    assert.equal(
      detectFuseUrlFromCookies([{ name: 'fuse_session', domain: 'localhost', secure: false }]),
      'http://localhost:3010',
    );
  });

  test('un FUSE propio en otro dominio se deriva del host de la cookie', () => {
    assert.equal(
      detectFuseUrlFromCookies([{ name: 'fuse_session', domain: 'fuse.miempresa.pe', secure: true }]),
      'https://fuse.miempresa.pe',
    );
  });

  test('sin cookie de sesión no detecta nada', () => {
    assert.equal(detectFuseUrlFromCookies([{ name: 'otra', domain: 'fusecontrolapp.fuseops.app' }]), '');
    assert.equal(detectFuseUrlFromCookies([]), '');
    assert.equal(detectFuseUrlFromCookies(undefined), '');
  });
});

describe('normalizeFuseUrl / buildShareUrl — URL de FUSE guardada en opciones', () => {
  test('por defecto es http://localhost:3010', () => {
    assert.equal(DEFAULT_FUSE_URL, 'http://localhost:3010');
    assert.equal(normalizeFuseUrl(undefined), 'http://localhost:3010');
    assert.equal(normalizeFuseUrl(''), 'http://localhost:3010');
    assert.equal(normalizeFuseUrl('   '), 'http://localhost:3010');
  });

  test('quita espacios y barras finales (pero conserva el subdirectorio)', () => {
    assert.equal(normalizeFuseUrl('  http://localhost:3010/  '), 'http://localhost:3010');
    assert.equal(normalizeFuseUrl('http://localhost:3010///'), 'http://localhost:3010');
    assert.equal(normalizeFuseUrl('https://fuse.empresa.pe/'), 'https://fuse.empresa.pe');
    assert.equal(normalizeFuseUrl('https://fuse.empresa.pe/fuse/'), 'https://fuse.empresa.pe/fuse');
  });

  test('valor no-string no revienta (opciones corruptas → default)', () => {
    assert.equal(normalizeFuseUrl(42), 'http://localhost:3010');
    assert.equal(normalizeFuseUrl(null), 'http://localhost:3010');
  });

  test('buildShareUrl apunta al endpoint de importación de sesión', () => {
    assert.equal(
      buildShareUrl('http://localhost:3010'),
      'http://localhost:3010/api/shipping/couriers/shalom-session',
    );
    assert.equal(
      buildShareUrl('http://localhost:3010/'),
      'http://localhost:3010/api/shipping/couriers/shalom-session',
    );
    assert.equal(
      buildShareUrl(''),
      'http://localhost:3010/api/shipping/couriers/shalom-session',
    );
  });
});
