/**
 * FUSE × Shalom — service worker (MV3).
 *
 * Flujo «compartir sesión»:
 *   1. lee las cookies de https://pro.shalom.pe (permiso `cookies`);
 *   2. las serializa a un encabezado Cookie crudo (shared.js);
 *   3. POST a <fuseUrl>/api/shipping/couriers/shalom-session con {cookie},
 *      enviando TAMBIÉN las credenciales de la sesión de FUSE del usuario
 *      (credentials: 'include' + Authorization Bearer de respaldo);
 *   4. responde al popup / al botón flotante con un mensaje honesto.
 *
 * Higiene de secretos: el valor de la cookie JAMÁS se registra en logs, en
 * chrome.storage ni en la respuesta (solo estado, hora y mensaje).
 */
importScripts('shared.js');

const SHALOM_ORIGIN = 'https://pro.shalom.pe';

const MSG = {
  noCookies:
    'No encontré tu sesión de pro.shalom.pe. Inicia sesión en pro.shalom.pe y vuelve a pulsar «Compartir».',
  noPermission:
    'No pude leer las cookies de pro.shalom.pe. Revisa el permiso de la extensión en chrome://extensions → Detalles.',
  unauthorized:
    'Inicia sesión en FUSE primero (abre FUSE en el navegador con tu usuario) y vuelve a intentarlo.',
  portalRejected: 'FUSE no pudo validar la sesión con Shalom. Vuelve a iniciar sesión en pro.shalom.pe e inténtalo de nuevo.',
  httpError: (status) => `FUSE respondió con un error (HTTP ${status}). Inténtalo de nuevo en unos minutos.`,
  network: (url) =>
    `No pude conectar con FUSE en ${url}. Revisa que FUSE esté abierto y que la URL sea la correcta en Configuración.`,
  unexpected: 'Algo salió mal al compartir la sesión. Inténtalo de nuevo.',
};

/**
 * Detecta el FUSE en el que el usuario tiene sesión iniciada: la cookie
 * 'fuse_session' del panel dice en qué instancia está (producción o local).
 * Sin esta detección, la extensión apuntaría siempre a localhost y nunca
 * llegaría al VPS.
 */
async function detectFuseUrl() {
  try {
    const cookies = await chrome.cookies.getAll({});
    return FuseShalomShared.detectFuseUrlFromCookies(cookies);
  } catch {
    return '';
  }
}

/** URL de FUSE: la configurada por el usuario; si no hay, la detectada. */
async function readFuseUrl() {
  let configured = '';
  try {
    const data = await chrome.storage.sync.get('fuseUrl');
    configured = (data && data.fuseUrl) || '';
  } catch {
    configured = '';
  }
  const detected = await detectFuseUrl();
  return FuseShalomShared.pickFuseUrl(configured, detected);
}

/**
 * Credenciales de FUSE del usuario: la cookie `fuse_session` del origen de
 * FUSE viaja sola con credentials:'include'; aquí se lee además como
 * Authorization: Bearer (mismo token, misma ventana de sesión) porque la
 * cookie es SameSite=Lax y el navegador puede no adjuntarla en una petición
 * cruzada. NUNCA se registra su valor.
 */
async function fuseAuthorization(fuseUrl) {
  try {
    const cookie = await chrome.cookies.get({ url: `${fuseUrl}/`, name: 'fuse_session' });
    return cookie && cookie.value ? `Bearer ${cookie.value}` : null;
  } catch {
    return null; // sin permiso para esa URL → se confía solo en credentials:'include'
  }
}

async function saveLastResult(result) {
  try {
    // Solo estado + hora + mensaje de negocio: jamás cookies ni tokens.
    await chrome.storage.local.set({
      lastResult: { ok: result.ok, message: result.message, at: result.at || new Date().toISOString() },
    });
  } catch {
    /* la persistencia del último resultado es best-effort */
  }
}

async function shareSession() {
  const fuseUrl = await readFuseUrl();
  const endpoint = FuseShalomShared.buildShareUrl(fuseUrl);

  // 1) Cookies de pro.shalom.pe (solo las que se enviarían a ese origen)
  let cookies;
  try {
    cookies = await chrome.cookies.getAll({ url: SHALOM_ORIGIN });
  } catch {
    return { ok: false, message: MSG.noPermission };
  }

  // 2) Encabezado Cookie crudo (nunca se imprime)
  const cookieHeader = FuseShalomShared.serializeCookieHeader(cookies);
  if (!cookieHeader) {
    return { ok: false, message: MSG.noCookies };
  }

  // 3) Envío a FUSE con las credenciales del usuario
  const headers = { 'Content-Type': 'application/json' };
  const authorization = await fuseAuthorization(fuseUrl);
  if (authorization) headers['Authorization'] = authorization;

  let res;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify({ cookie: cookieHeader }),
    });
  } catch {
    const result = { ok: false, message: MSG.network(fuseUrl), at: new Date().toISOString() };
    await saveLastResult(result);
    return result;
  }

  // 4) Respuesta honesta
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (res.status === 401 || res.status === 403) {
    const result = { ok: false, message: MSG.unauthorized, at: new Date().toISOString() };
    await saveLastResult(result);
    return result;
  }

  if (!res.ok) {
    const detail = data && (Array.isArray(data.message) ? data.message.join(' ') : data.message);
    const result = {
      ok: false,
      message: detail ? String(detail) : MSG.httpError(res.status),
      at: new Date().toISOString(),
    };
    await saveLastResult(result);
    return result;
  }

  const ok = data && typeof data.ok === 'boolean' ? data.ok : true;
  const message = data && data.message ? String(data.message) : ok ? 'Sesión compartida' : MSG.portalRejected;
  const result = { ok, message, at: new Date().toISOString() };
  await saveLastResult(result);
  // Solo se registra el RESULTADO (ok/err + hora): jamás el encabezado Cookie.
  console.log(`[FUSE × Shalom] compartición ${ok ? 'aceptada' : 'rechazada'} por FUSE (${endpoint}).`);
  return result;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== 'share-session') return;
  shareSession()
    .then((result) => sendResponse(result))
    .catch(() => sendResponse({ ok: false, message: MSG.unexpected, at: new Date().toISOString() }));
  return true; // la respuesta es asíncrona
});
