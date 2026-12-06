/**
 * Compartir la sesión de Shalom ya capturada con un FUSE (local o VPS).
 *
 * POR QUÉ EXISTE: el servidor NO puede pasar el reCAPTCHA de Shalom cuando
 * corre en un VPS (IP de datacenter): Shalom responde «Verificación de
 * seguridad fallida». La vía que sí funciona es capturar la sesión en el
 * equipo del operador —donde el reCAPTCHA sí se acepta— y enviarla al FUSE
 * (local o remoto) por la misma vía pública que usa la extensión.
 *
 * El valor de la sesión NUNCA se registra en logs ni se imprime: viaja solo
 * en el cuerpo de la petición.
 */

/** Endpoint público de importación de sesión Shalom. */
export const SHARE_PATH = '/api/shipping/couriers/shalom-session';

/** Quita espacios y barras finales; cadena vacía si no hay URL. */
export function normalizeBaseUrl(url) {
  if (typeof url !== 'string') return '';
  return url.trim().replace(/\/+$/, '');
}

/**
 * Arma la petición de importación.
 * @param {{baseUrl: string, token?: string, cookie: string}} input
 */
export function buildShareRequest({ baseUrl, token, cookie }) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) throw new Error('Falta la URL de FUSE (SHALOM_SHARE_URL).');
  if (!cookie || !String(cookie).trim()) throw new Error('Falta la sesión capturada de Shalom.');

  const headers = { 'Content-Type': 'application/json' };
  const bearer = (token || '').trim();
  if (bearer) headers['Authorization'] = `Bearer ${bearer}`;

  return {
    url: base + SHARE_PATH,
    method: 'POST',
    headers,
    body: JSON.stringify({ cookie: String(cookie) }),
  };
}

/**
 * Inicia sesión en FUSE y devuelve el token del operador.
 *
 * Así el comando de captura no depende de que alguien copie el JWT a mano
 * desde las DevTools: el script se autentica solo con las credenciales del
 * técnico. El token NUNCA se imprime ni se registra.
 *
 * @param {{baseUrl: string, email: string, password: string, fetchImpl?: Function}} input
 */
export async function loginToFuse({ baseUrl, email, password, fetchImpl = globalThis.fetch }) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return { ok: false, message: 'Falta la URL de FUSE (SHALOM_SHARE_URL).' };
  if (!email || !password) {
    return {
      ok: false,
      message:
        'Faltan las credenciales de FUSE (SHALOM_FUSE_EMAIL / SHALOM_FUSE_PASSWORD) para iniciar sesión solo.',
    };
  }

  let res;
  try {
    res = await fetchImpl(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
  } catch (err) {
    return {
      ok: false,
      message: `No se pudo conectar con FUSE en ${base}: ${String((err && err.message) || err).slice(0, 140)}`,
    };
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    return {
      ok: false,
      message: `FUSE rechazó el inicio de sesión (HTTP ${res.status}). Revisa las credenciales.`,
    };
  }

  let token = (data && (data.token || data.accessToken)) || '';
  if (!token && res.headers) {
    const cookieHeaders =
      typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : res.headers.get('set-cookie')
          ? [res.headers.get('set-cookie')]
          : [];
    for (const header of cookieHeaders) {
      const match = /(?:^|;\s*)fuse_session=([^;]+)/.exec(String(header || ''));
      if (match) {
        token = match[1];
        break;
      }
    }
  }

  if (!token) {
    return { ok: false, message: 'FUSE no devolvió una sesión válida (sin token).' };
  }
  return { ok: true, token };
}

export async function shareSessionCookie({
  baseUrl,
  token,
  cookie,
  fetchImpl = globalThis.fetch,
}) {
  let request;
  try {
    request = buildShareRequest({ baseUrl, token, cookie });
  } catch (err) {
    return { ok: false, message: String(err && err.message ? err.message : err) };
  }

  let res;
  try {
    res = await fetchImpl(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
    });
  } catch (err) {
    return {
      ok: false,
      message: `No se pudo conectar con FUSE en ${request.url}: ${String(
        (err && err.message) || err,
      ).slice(0, 140)}`,
    };
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      message:
        'FUSE rechazó la solicitud (sesión no autorizada). Vuelve a iniciar sesión en FUSE y reintenta.',
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      message:
        data && data.message
          ? String(data.message)
          : `FUSE respondió con un error (HTTP ${res.status}). Inténtalo de nuevo en unos minutos.`,
    };
  }

  const ok = !data || typeof data.ok !== 'boolean' ? true : data.ok;
  return {
    ok,
    message: ok
      ? 'Sesión compartida con FUSE ✅'
      : String((data && data.message) || 'FUSE no pudo guardar la sesión de Shalom.'),
  };
}
