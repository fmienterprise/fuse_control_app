#!/usr/bin/env node
/**
 * T18c — Captura AUTOMÁTICA de la sesión Shalom (Playwright).
 *
 * Lo hace todo dentro de un Chromium real sobre pro.shalom.pe:
 *   1. abre https://pro.shalom.pe/login (networkidle, hasta 150 s);
 *   2. acuña el token reCAPTCHA v3 EN la página — el site key solo acepta el
 *      dominio pro.shalom.pe («Invalid domain» desde FUSE o localhost);
 *   3. envía el login mismo-origin (fetch sin CORS) con las credenciales de
 *      SHALOM_EMAIL / SHALOM_PASSWORD (NUNCA impresas) y el X-XSRF-TOKEN
 *      decodificado de la galleta;
 *   4. serializa las cookies de sesión de pro.shalom.pe a un encabezado
 *      Cookie crudo.
 *
 * Contrato de salida (lo consume apps/api ShalomSessionCaptureService):
 *   · ÉXITO → UNA línea JSON {ok:true, cookie:"…"} en STDOUT y exit 0;
 *   · FALLO → UNA línea JSON {ok:false, message:"…"} en STDOUT y exit 1.
 * La cookie NUNCA se escribe en stderr ni en ningún otro sitio.
 *
 * MODO «COMPARTIR» (equipo del operador, contra un FUSE remoto):
 *   Con SHALOM_SHARE_URL (y opcionalmente SHALOM_SHARE_TOKEN) la sesión
 *   capturada se envía al FUSE indicado por la misma vía pública que usa la
 *   extensión, y el STDOUT NO lleva la cookie: solo {ok:true, shared:true}.
 *   Es la vía que funciona desde un VPS, donde Shalom rechaza el reCAPTCHA
 *   del servidor (IP de datacenter) pero el login humano sí se acepta.
 *
 * HEADED=1 → la ventana se abre en ESTE equipo; si el intento automático es
 * rechazado (score de reCAPTCHA v3), el formulario queda relleno y se espera
 * a que una persona complete el login; la captura de cookies es la misma.
 */
import { writeSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { shareSessionCookie, loginToFuse } from './shalom-session-share.mjs';

const LOGIN_URL = 'https://pro.shalom.pe/login';
const ORIGIN = 'https://pro.shalom.pe';
const HEADED = process.env.HEADED === '1';

/** La navegación puede tardar (documentado: login de Shalom 90–150 s). */
const NAV_TIMEOUT_MS = 150_000;
const TOKEN_WAIT_MS = 30_000;
const LOGIN_FETCH_TIMEOUT_MS = 60_000;
/** Watchdog general: por debajo de la timeout del spawn en apps/api. */
const HEADLESS_WATCHDOG_MS = 190_000;
const HEADED_WATCHDOG_MS = 570_000;
/** Margen para que una persona complete el login en la ventana (headed). */
const HUMAN_WAIT_MS = 240_000;

const MSG = {
  noCredentials:
    'El servidor FUSE no tiene configuradas las credenciales de Shalom (SHALOM_EMAIL / SHALOM_PASSWORD).',
  noToken:
    'Shalom no cargó la verificación de seguridad en este equipo. Inténtalo de nuevo o usa «Abrir navegador para iniciar sesión».',
  network: (detail) =>
    `No se pudo conectar con pro.shalom.pe (${detail}). Revisa tu conexión e inténtalo de nuevo.`,
  humanTimeout:
    'No se completó el inicio de sesión en la ventana abierta. Vuelve a intentarlo o conecta la sesión a mano.',
  noCookies:
    'Shalom confirmó el inicio de sesión pero no devolvió cookies de sesión. Inténtalo de nuevo.',
  watchdog: HEADED
    ? 'La conexión con Shalom desde la ventana abierta tardó demasiado. Vuelve a intentarlo.'
    : 'La conexión con Shalom tardó más de lo esperado. Inténtalo de nuevo en unos minutos.',
  unexpected: 'No se pudo completar la conexión con Shalom desde FUSE.',
};

/**
 * Motivo real de un fallo, en una línea y sin datos sensibles: un error
 * genérico («inténtalo de nuevo») no permite diagnosticar nada. Se ocultan
 * valores que pudieran ser cookies, tokens o cabeceras.
 */
function safeReason(err) {
  const raw = String((err && err.message) || err || '').trim();
  if (!raw) return '';
  const firstLine = raw.split('\n')[0].slice(0, 220);
  return firstLine.replace(
    /\b(cookie|token|session|authorization|password|secret)\b\s*[=:]\s*\S+/gi,
    '$1=[oculto]',
  );
}

let emitted = false;
/** ÚNICA escritura en STDOUT: una línea JSON. El stderr es solo diagnóstico. */
function emit(payload, code) {
  if (emitted) return;
  emitted = true;
  try {
    writeSync(1, JSON.stringify(payload) + '\n');
  } catch {
    /* sin stdout disponible: aún así salir con el código correcto */
  }
  process.exit(code);
}
function fail(message) {
  return { ok: false, message: String(message).slice(0, 400) };
}
/** Diagnóstico por stderr SIN secretos (nunca cookie, correo ni contraseña). */
function log(note) {
  try {
    writeSync(2, `[shalom-capture] ${note}\n`);
  } catch {
    /* sin stderr: seguir */
  }
}

const watchdog = setTimeout(() => {
  log('watchdog: tiempo agotado');
  emit(fail(MSG.watchdog), 1);
}, HEADED ? HEADED_WATCHDOG_MS : HEADLESS_WATCHDOG_MS);

// ---------------------------------------------------------------- utilidades

/** Token v3 minteado EN pro.shalom.pe (único host permitido por el site key). */
async function mintRecaptchaToken(page) {
  try {
    await page.waitForFunction(
      () =>
        Boolean(
          window.grecaptcha &&
            window.RECAPTCHA_SITE_KEY &&
            typeof window.grecaptcha.execute === 'function',
        ),
      { timeout: TOKEN_WAIT_MS },
    );
  } catch {
    log('grecaptcha aún no está listo tras la espera');
  }
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const token = await page.evaluate(() =>
        window.grecaptcha.execute(window.RECAPTCHA_SITE_KEY, { action: 'login' }),
      );
      if (typeof token === 'string' && token.length > 0) return token;
      log(`intento ${attempt} de verificación sin token`);
    } catch (err) {
      log(`intento ${attempt} de verificación falló (${err?.name || 'error'})`);
    }
    if (attempt === 1) await page.waitForTimeout(3000); // reintento único
  }
  return null;
}

/** X-XSRF-TOKEN: valor URL-decodificado de la galleta XSRF-TOKEN. */
async function readXsrf(context) {
  try {
    const cookies = await context.cookies(ORIGIN);
    const raw = cookies.find((c) => c.name === 'XSRF-TOKEN');
    return raw && raw.value ? decodeURIComponent(raw.value) : '';
  } catch {
    return '';
  }
}

/** Login mismo-origin desde la página (sin CORS) con las credenciales del runtime. */
async function postLogin(page, { email, password, token, xsrf }) {
  return page.evaluate(
    async ({ email, password, token, xsrf }) => {
      let header = xsrf || '';
      try {
        const found = document.cookie
          .split('; ')
          .find((c) => c.indexOf('XSRF-TOKEN=') === 0);
        if (found) header = decodeURIComponent(found.slice('XSRF-TOKEN='.length));
      } catch {
        /* sin galleta legible: se usa el valor precargado */
      }
      try {
        const res = await fetch('/api/v1/auth/login', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            ...(header ? { 'X-XSRF-TOKEN': header } : {}),
          },
          body: JSON.stringify({
            email,
            password,
            remember: false,
            recaptcha_token: token || '',
          }),
          signal: AbortSignal.timeout(60000),
        });
        const text = await res.text();
        let body = null;
        try {
          body = JSON.parse(text);
        } catch {
          body = null;
        }
        return { status: res.status, body, text: text.slice(0, 600) };
      } catch (err) {
        return { status: 0, error: String((err && err.message) || err).slice(0, 160) };
      }
    },
    { email, password, token, xsrf },
  );
}

/** Mensaje HONESTO del portal (o clasificado) — jamás incluye la contraseña. */
function serverMessage(result) {
  if (result.status === 0) return MSG.network(result.error || 'sin respuesta');
  const body = result.body;
  if (body) {
    if (typeof body.message === 'string' && body.message.trim()) return body.message;
    if (typeof body.error === 'string' && body.error.trim()) return body.error;
    if (body.errors && typeof body.errors === 'object') {
      const parts = [];
      for (const value of Object.values(body.errors)) {
        if (Array.isArray(value)) parts.push(...value.map(String));
        else if (typeof value === 'string') parts.push(value);
      }
      if (parts.length) return parts.join(' · ');
    }
  }
  if (result.status === 419) return 'La sesión del portal expiró. Inténtalo de nuevo.';
  if (result.status === 401 || result.status === 403) return 'Correo o contraseña incorrectos.';
  const text = String(result.text || '').trim();
  if (text && text.length <= 200) return text;
  return `Shalom respondió con un error (HTTP ${result.status}). Inténtalo de nuevo.`;
}

/** Encabezado Cookie crudo con TODAS las galletas de pro.shalom.pe. */
async function serializeCookies(context) {
  try {
    const cookies = await context.cookies(ORIGIN);
    return cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  } catch {
    return '';
  }
}

async function isLoggedIn(page) {
  try {
    const status = await page.evaluate(() =>
      fetch('/api/v1/auth/me', {
        credentials: 'include',
        headers: { Accept: 'application/json' },
      })
        .then((r) => r.status)
        .catch(() => 0),
    );
    return status === 200;
  } catch {
    return false;
  }
}

/** Rellena el formulario para que una persona solo tenga que pulsar entrar. */
async function prefillForm(page, email, password) {
  try {
    await page.locator('input[type="email"], input[name="email"]').first().fill(email, {
      timeout: 10_000,
    });
    await page.locator('input[type="password"], input[name="password"]').first().fill(password, {
      timeout: 10_000,
    });
    return true;
  } catch {
    log('no se pudo rellenar el formulario de la ventana');
    return false;
  }
}

/** Espera a que la persona inicie sesión en la ventana abierta (solo headed). */
async function waitForHumanLogin(page) {
  log('esperando a que la persona complete el inicio de sesión en la ventana');
  const deadline = Date.now() + HUMAN_WAIT_MS;
  while (Date.now() < deadline) {
    if (await isLoggedIn(page)) return true;
    await page.waitForTimeout(2500);
  }
  return false;
}

// ------------------------------------------------------------------- flujo

async function main() {
  const email = process.env.SHALOM_EMAIL || '';
  const password = process.env.SHALOM_PASSWORD || '';
  if (!email || !password) return fail(MSG.noCredentials);

  log(`abriendo ${LOGIN_URL} (${HEADED ? 'con ventana' : 'sin ventana'})`);
  const browser = await chromium.launch({
    headless: !HEADED,
    // En el contenedor (Docker) Chromium no puede levantar su sandbox: el
    // proceso corre como usuario no-root con seccomp restringido. Por eso el
    // compose del servidor activa SHALOM_CAPTURE_NO_SANDBOX=1; fuera del
    // contenedor el sandbox sigue activo.
    args: process.env.SHALOM_CAPTURE_NO_SANDBOX === '1' ? ['--no-sandbox'] : [],
  });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      await page.goto(LOGIN_URL, { waitUntil: 'networkidle', timeout: NAV_TIMEOUT_MS });
    } catch (err) {
      // networkidle puede no alcanzarse (reCAPTCHA mantiene conexión): se
      // espera al menos la carga completa antes de continuar.
      log(`networkidle no se alcanzó (${err?.name || 'error'}): se espera la carga`);
      await page.waitForLoadState('load', { timeout: 30_000 }).catch(() => {});
    }

    if (HEADED) await prefillForm(page, email, password);

    const token = await mintRecaptchaToken(page);
    if (!token && !HEADED) return fail(MSG.noToken);

    const xsrf = await readXsrf(context);
    const result = token
      ? await postLogin(page, { email, password, token, xsrf })
      : { status: 0, error: 'sin-token' };
    let loggedIn = result.status >= 200 && result.status < 300;
    log(`login automático → HTTP ${result.status}`);

    if (!loggedIn && HEADED) {
      // Fallback honesto: la persona completa el login en la ventana abierta
      loggedIn = await waitForHumanLogin(page);
      if (loggedIn) log('inicio de sesión completado en la ventana');
    }
    if (!loggedIn) {
      if (HEADED) {
        // La ventana siguió abierta y nadie completó el login: mensaje propio
        // (+ el motivo automático si lo hubo, sin el detalle «sin-token»).
        const detail =
          result.status === 0 && result.error === 'sin-token' ? null : serverMessage(result);
        return fail(detail ? `${MSG.humanTimeout} (${detail})` : MSG.humanTimeout);
      }
      return fail(serverMessage(result));
    }

    const cookie = await serializeCookies(context);
    if (!cookie) return fail(MSG.noCookies);

    // Modo compartir: la sesión va directa al FUSE indicado y NO sale por
    // STDOUT (así tampoco queda en la salida del proceso).
    const shareUrl = (process.env.SHALOM_SHARE_URL || '').trim();
    if (shareUrl) {
      // Sin token a mano: el script inicia sesión en FUSE por su cuenta con
      // SHALOM_FUSE_EMAIL / SHALOM_FUSE_PASSWORD (así nadie tiene que
      // copiar el JWT de las DevTools).
      let token = (process.env.SHALOM_SHARE_TOKEN || '').trim();
      if (!token) {
        const fuseEmail = (process.env.SHALOM_FUSE_EMAIL || '').trim();
        const fusePassword = process.env.SHALOM_FUSE_PASSWORD || '';
        if (fuseEmail && fusePassword) {
          const login = await loginToFuse({
            baseUrl: shareUrl,
            email: fuseEmail,
            password: fusePassword,
          });
          if (!login.ok) return fail(login.message);
          token = login.token;
          log('sesión de FUSE iniciada automáticamente (sin copiar el token a mano)');
        }
      }
      const shared = await shareSessionCookie({
        baseUrl: shareUrl,
        token,
        cookie,
      });
      if (!shared.ok) return fail(shared.message);
      log(`sesión compartida con ${shareUrl}`);
      return { ok: true, shared: true, message: shared.message };
    }

    // ÚNICA vez que aparece la cookie: una línea JSON en STDOUT (exit 0)
    return { ok: true, cookie };
  } finally {
    await browser.close().catch(() => {});
    clearTimeout(watchdog);
  }
}

main()
  .then((payload) => emit(payload, payload.ok ? 0 : 1))
  .catch((err) => {
    // Sin volcar el objeto de error (podría contener datos de la página), pero
    // sí el motivo en una línea: sin él no hay forma de diagnosticar.
    const reason = safeReason(err);
    log(`error inesperado (${err?.name || 'error'})${reason ? `: ${reason}` : ''}`);
    emit(fail(reason ? `${MSG.unexpected} Detalle: ${reason}` : `${MSG.unexpected} Inténtalo de nuevo.`), 1);
  });
