/**
 * FUSE × Shalom — lógica pura compartida (cero dependencias).
 *
 * Se carga en dos mundos:
 *  - extensión (script clásico): background.js / options.html / popup.html
 *    → expone `FuseShalomShared` en el global;
 *  - Node (node --test) → `require('../shared.js')`.
 *
 * Higiene de secretos: aquí solo se SERIALIZA el encabezado Cookie; el valor
 * jamás se registra en logs ni se envía a otro destino que FUSE.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FuseShalomShared = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /** URL de FUSE por defecto (opción editable desde la página de opciones). */
  var DEFAULT_FUSE_URL = 'http://localhost:3010';

  /**
   * chrome.cookies.getAll({url}) → encabezado Cookie crudo (`k=v; k2=v2`).
   * Respeta el orden del navegador, conserva caracteres especiales tal cual
   * (el portal ya los devuelve codificados como los guardó) y descarta
   * entradas sin nombre.
   *
   * @param {Array<{name: any, value: any}>|null|undefined} cookies
   * @returns {string} cadena lista para `Cookie:` (vacía si no hay nada)
   */
  function serializeCookieHeader(cookies) {
    if (!Array.isArray(cookies)) return '';
    var parts = [];
    for (var i = 0; i < cookies.length; i++) {
      var c = cookies[i];
      if (!c || typeof c.name !== 'string') continue;
      var name = c.name.trim();
      if (!name) continue;
      var value =
        c.value === null || c.value === undefined ? '' : typeof c.value === 'string' ? c.value : String(c.value);
      parts.push(name + '=' + value);
    }
    return parts.join('; ');
  }

  /**
   * Normaliza la URL de FUSE guardada en chrome.storage: sin espacios, sin
   * barras finales y con default cuando falta o está corrupta.
   * @param {unknown} url
   * @returns {string}
   */
  function normalizeFuseUrl(url) {
    if (typeof url !== 'string') return DEFAULT_FUSE_URL;
    var raw = url.trim();
    if (!raw) return DEFAULT_FUSE_URL;
    return raw.replace(/\/+$/, '');
  }

  /**
   * Endpoint absoluto de importación de sesión (el mismo que usa FUSE).
   * @param {unknown} fuseUrl
   * @returns {string}
   */
  function buildShareUrl(fuseUrl) {
    return normalizeFuseUrl(fuseUrl) + '/api/shipping/couriers/shalom-session';
  }

  /**
   * FUSE conocidos: producción (VPS) y el API de desarrollo local.
   * En local la extensión habla con el API (3010), que es el unico host
   * declarado en los permisos de la extension (no con el panel web, 3020).
   */
  var KNOWN_FUSE_HOSTS = [
    { host: 'fusecontrolapp.fuseops.app', url: 'https://fusecontrolapp.fuseops.app' },
    { host: 'localhost', url: 'http://localhost:3010' },
  ];

  /**
   * Elige la URL de FUSE: la configurada por el usuario manda; si no hay
   * ninguna, la detectada en el navegador; si tampoco, el default local.
   * @param {unknown} configured
   * @param {unknown} detected
   * @returns {string}
   */
  function pickFuseUrl(configured, detected) {
    var c = typeof configured === 'string' ? configured.trim().replace(/\/+$/, '') : '';
    if (c) return c;
    var d = typeof detected === 'string' ? detected.trim().replace(/\/+$/, '') : '';
    if (d) return d;
    return DEFAULT_FUSE_URL;
  }

  /**
   * Detecta el FUSE a partir de las cookies del navegador: si el usuario
   * tiene sesión iniciada en el panel, su cookie 'fuse_session' dice en qué
   * FUSE está. Así la extensión no necesita configuración manual para
   * apuntar al VPS de producción.
   * @param {Array<{name?: string, domain?: string, secure?: boolean}>|null|undefined} cookies
   * @returns {string} URL detectada (cadena vacía si no hay ninguna)
   */
  function detectFuseUrlFromCookies(cookies) {
    if (!Array.isArray(cookies)) return '';
    for (var i = 0; i < cookies.length; i++) {
      var c = cookies[i];
      if (!c || c.name !== 'fuse_session' || !c.domain) continue;
      var domain = String(c.domain).replace(/^\./, '');
      for (var k = 0; k < KNOWN_FUSE_HOSTS.length; k++) {
        var known = KNOWN_FUSE_HOSTS[k];
        if (domain === known.host || domain.indexOf('.' + known.host) === domain.length - known.host.length - 1) {
          return known.url;
        }
      }
      // FUSE en otro dominio propio: se deriva del host de la cookie.
      return (c.secure ? 'https' : 'http') + '://' + domain;
    }
    return '';
  }

  return {
    DEFAULT_FUSE_URL: DEFAULT_FUSE_URL,
    KNOWN_FUSE_HOSTS: KNOWN_FUSE_HOSTS,
    serializeCookieHeader: serializeCookieHeader,
    normalizeFuseUrl: normalizeFuseUrl,
    buildShareUrl: buildShareUrl,
    pickFuseUrl: pickFuseUrl,
    detectFuseUrlFromCookies: detectFuseUrlFromCookies,
  };
});
