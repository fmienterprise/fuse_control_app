import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { AuthUser } from '@fuse/shared-types';
import { ShalomSessionService } from '../infrastructure/shalom-session.service';

/**
 * T18 — Proxy de inicio de sesión de Shalom (ruta EMBEBIDA elegida por el
 * usuario): FUSE sirve la página de pro.shalom.pe bajo SU propio origen y
 * captura las cookies en el SERVIDOR → cero DevTools y cero pegar cookies.
 *
 * Por qué un proxy y no un iframe cruzado: un iframe en otro origen NO puede
 * leer las cookies que fija pro.shalom.pe (diseño del navegador), así que
 * FUSE hace de intermediario y guarda la sesión vía ShalomSessionService
 * (auditoría SHALOM_SESSION_IMPORTED: solo quién y cuándo; NUNCA la cookie).
 *
 * Riesgo conocido y aceptado por el usuario: reCAPTCHA valida el hostname y
 * un token emitido desde el origen de FUSE puede ser rechazado (422). En ese
 * caso el flujo falla HONESTO con el motivo + respaldo de un clic (abrir
 * pro.shalom.pe en otra pestaña y formulario manual de importación).
 *
 * Higiene de secretos: el valor de las cookies jamás se registra en logs ni
 * en la auditoría; solo quién y cuándo.
 */

/** Namespace de rutas del proxy (el prefijo /api lo pone Nest). */
export const SHALOM_LOGIN_NS = '/api/shipping/couriers/shalom-login';
/** Origen del portal Shalom — ÚNICO host permitido (lista blanca SSRF). */
export const SHALOM_PORTAL_ORIGIN = 'https://pro.shalom.pe';
export const SHALOM_PORTAL_HOST = 'pro.shalom.pe';
/**
 * El login real del portal: el SPA (axios) publica `POST /auth/login` con
 * baseURL "/api/v1" → https://pro.shalom.pe/api/v1/auth/login con JSON
 * {email, password, recaptcha_token} + X-XSRF-TOKEN (Sanctum). Es el mismo
 * endpoint que usa ShalomHttpClient (initializeSession).
 */
export const SHALOM_PORTAL_LOGIN_PATH = '/api/v1/auth/login';

/** Timeout mínimo documentado para el flujo pesado de Shalom (login 90–120 s). */
const SHALOM_LOGIN_TIMEOUT_MS = 150_000;
const CSRF_TIMEOUT_MS = 30_000;
const PAGE_TIMEOUT_MS = 60_000;
const ASSET_TIMEOUT_MS = 45_000;
/** Cada intento vive 15 minutos y es AISLADO (una ventana = una galleta). */
const ATTEMPT_TTL_MS = 15 * 60 * 1000;
const ATTEMPT_MAX = 500;
const MAX_REDIRECT_HOPS = 3;

export const MSG = {
  success: 'Sesión lista ✅',
  expired: 'Este intento expiró: vuelve a abrir la ventana de Shalom.',
  missingData: 'Escribe tu correo y tu contraseña en la ventana de Shalom.',
  captchaRejected: 'El portal rechazó la verificación desde esta ventana',
  badCredentials: 'Correo o contraseña incorrectos.',
  portalRejected: 'El portal no aceptó el inicio de sesión desde esta ventana.',
  notConfirmed:
    'Shalom no confirmó la sesión desde esta ventana. Revisa tu correo y contraseña e inténtalo de nuevo.',
  unreachablePage: 'No se pudo abrir pro.shalom.pe en este momento. Revisa tu conexión e inténtalo de nuevo.',
  unreachableSubmit: 'No se pudo conectar con pro.shalom.pe. Revisa tu conexión e inténtalo de nuevo.',
  timedOut: 'El portal tardó demasiado en responder. Inténtalo de nuevo en unos segundos.',
  forbidden: 'Esa dirección no pertenece a pro.shalom.pe.',
} as const;

export type SubmitResult = 'stored' | 'rejected';

export interface SubmitOutcome {
  ok: boolean;
  status: number;
  result: SubmitResult;
  /** Mensaje en español de negocio (sin jerga) — es lo que ve la persona. */
  message: string;
  importedAt?: string;
  /** Cuerpo para el navegador: el del portal (si lo hay) + fuse_message. */
  body: any;
}

export interface ProxiedAsset {
  status: number;
  contentType: string;
  body: Buffer;
}

export interface LoginPage {
  html: string;
  attemptId: string | null;
}

/** Lista blanta SSRF: solo https://pro.shalom.pe (sin credenciales ni puertos raros). */
export function isAllowedUrl(u: URL): boolean {
  return (
    u.protocol === 'https:' &&
    u.hostname === SHALOM_PORTAL_HOST &&
    !u.username &&
    !u.password &&
    (u.port === '' || u.port === '443')
  );
}

/** Destino permitido desde el query `?u=` del proxy. */
export function resolveAllowedTarget(raw: string | undefined | null): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  return isAllowedUrl(parsed) ? parsed.toString() : null;
}

/**
 * Destino por ruta (forma usada por los imports dinámicos del SPA, que se
 * resuelven contra la URL del módulo). Queda ANCLADO al origen del portal:
 * cada segmento debe ser simple y no contener separadores tras decodificar.
 */
export function resolveTargetFromPath(rest: string[] | undefined | null): string | null {
  if (!Array.isArray(rest) || rest.length === 0) return null;
  const segments: string[] = [];
  for (const raw of rest) {
    const seg = String(raw ?? '');
    if (!seg || seg === '.' || seg === '..') return null;
    let decoded: string;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return null;
    }
    if (decoded.includes('/') || decoded.includes('\\') || decoded.includes('\0')) return null;
    segments.push(encodeURIComponent(decoded));
  }
  try {
    const parsed = new URL(segments.join('/'), `${SHALOM_PORTAL_ORIGIN}/`);
    return isAllowedUrl(parsed) ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/** URL absoluta del portal → URL del proxy (camino espejo + ?u= para el contrato). */
function proxyUrlFor(abs: URL): string {
  const u = encodeURIComponent(abs.toString());
  const path = abs.pathname.replace(/^\//, '');
  if (!path) return `${SHALOM_LOGIN_NS}/proxy?u=${u}`;
  return `${SHALOM_LOGIN_NS}/proxy/${path}?u=${u}`;
}

/**
 * Reescribe UNA URL del HTML: los recursos de pro.shalom.pe pasan por el
 * proxy (así los imports dinámicos del SPA siguen resolviendo contra el
 * mismo camino); los externos (Google reCAPTCHA, CDNs) quedan intactos y los
 * carga el navegador directo — el servidor NUNCA sale de la lista blanca.
 */
export function rewriteAssetUrl(raw: string): string {
  const v = String(raw ?? '').trim();
  if (!v) return String(raw ?? '');
  if (v.startsWith('#')) return String(raw);
  // data:, mailto:, javascript:, blob:, tel: … no son URLs de red
  if (/^[a-z][a-z0-9+.-]*:/i.test(v) && !/^https?:\/\//i.test(v)) return String(raw);
  let abs: URL;
  try {
    abs = new URL(v, `${SHALOM_PORTAL_ORIGIN}/login`);
  } catch {
    return String(raw);
  }
  if (!isAllowedUrl(abs)) return String(raw); // externo → el navegador lo carga
  return proxyUrlFor(abs);
}

function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function rewriteFormTag(tag: string, attemptId: string): string {
  let out = tag
    .replace(/\saction\s*=\s*("[^"]*"|'[^']*')/i, '')
    .replace(/\smethod\s*=\s*("[^"]*"|'[^']*')/i, '');
  out = out.replace(/>$/i, ` action="${SHALOM_LOGIN_NS}/submit" method="post">`);
  return `${out}<input type="hidden" name="attemptId" value="${escapeHtml(attemptId)}" />`;
}

/**
 * Interceptor inyectado ANTES de los scripts del portal. El login de Shalom
 * es un SPA (Vue) sin <form> en el HTML: el bundle envía `POST /auth/login`
 * con XHR/fetch relativos. Este parche reescribe esas llamadas al espacio del
 * proxy (con el intento en la cabecera) y traduce la respuesta del proxy en
 * un mensaje para el panel de FUSE (éxito o fallo honesto).
 */
function interceptorScript(attemptId: string): string {
  const ns = JSON.stringify(SHALOM_LOGIN_NS);
  const attempt = JSON.stringify(attemptId);
  const origin = JSON.stringify(SHALOM_PORTAL_ORIGIN);
  const src = JSON.stringify('fuse-shalom-login');
  return `<script>(function(){
var NS=${ns},ATTEMPT=${attempt},UP=${origin},SRC=${src};
function up(u){
  if(typeof u!=="string"||!u)return null;
  if(u.indexOf(NS)===0)return null;
  if(u.indexOf("/socket.io/")===0)return null;
  if(u.charAt(0)==="/"&&u.charAt(1)!=="/")return UP+u;
  if(u.slice(0,2)==="//")u="https:"+u;
  if(/^https?:\\/\\//i.test(u)){try{var x=new URL(u);if(x.hostname!=="${SHALOM_PORTAL_HOST}")return null;return x.toString();}catch(e){return null;}}
  try{return new URL(u,UP+"/login").toString();}catch(e){return null;}
}
function mp(u){var a=up(u);if(!a)return null;if(/\\/api\\/v1\\/auth\\/login(\\?|$)/.test(a))return NS+"/submit";return NS+"/proxy?u="+encodeURIComponent(a);}
function rep(x){
  try{
    if(!x.__fuse)return;
    var r=x.getResponseHeader("X-Fuse-Shalom-Result");
    if(r==="stored"){window.parent.postMessage({source:SRC,status:"success",message:${JSON.stringify(MSG.success)},importedAt:x.getResponseHeader("X-Fuse-Shalom-Imported-At")||""},"*");}
    else if(r==="rejected"){window.parent.postMessage({source:SRC,status:"failure",message:decodeURIComponent(x.getResponseHeader("X-Fuse-Shalom-Message")||"")},"*");}
  }catch(e){}
}
var XO=XMLHttpRequest.prototype.open,XH=XMLHttpRequest.prototype.setRequestHeader;
XMLHttpRequest.prototype.open=function(m,u){var t=mp(String(u));this.__fuse=(t===NS+"/submit");XO.call(this,m,t||u);try{XH.call(this,"X-Fuse-Shalom-Attempt",ATTEMPT);}catch(e){}};
var XR=XMLHttpRequest.prototype.send;
XMLHttpRequest.prototype.send=function(){var s=this;this.addEventListener("load",function(){rep(s);});return XR.apply(this,arguments);};
if(window.fetch){var OF=window.fetch;window.fetch=function(input,init){
  try{
    var u=typeof input==="string"?input:input.url;
    var t=mp(u);
    if(t){
      init=init||{};
      var h=new Headers(init.headers||(input instanceof Request?input.headers:undefined));
      h.set("X-Fuse-Shalom-Attempt",ATTEMPT);
      init.headers=h;
      input=(input instanceof Request)?new Request(t,input):t;
    }
  }catch(e){}
  return OF.call(this,input,init);
};}
})();</script>`;
}

/**
 * Reescribe TODO el HTML del portal: activos → proxy, <base> fuera, url() de
 * CSS, <form> → endpoint de envío e interceptor antes que cualquier script.
 */
export function rewriteHtml(html: string, attemptId: string): string {
  let out = String(html ?? '');
  out = out.replace(/<base\b[^>]*>/gi, '');

  // srcset (antes que el atributo genérico, que no lo entiende)
  out = out.replace(/\ssrcset\s*=\s*("([^"]*)"|'([^']*)')/gi, (_m, _q, dq, sq) => {
    const raw = dq ?? sq ?? '';
    const rewritten = raw
      .split(',')
      .map((part) => {
        const t = part.trim();
        if (!t) return '';
        const i = t.search(/\s/);
        const url = i === -1 ? t : t.slice(0, i);
        const descriptor = i === -1 ? '' : t.slice(i);
        return rewriteAssetUrl(url) + descriptor;
      })
      .filter(Boolean)
      .join(', ');
    return ` srcset="${rewritten}"`;
  });

  out = out.replace(
    /\s(src|href|action|formaction|poster|data-src|data-href)\s*=\s*("([^"]*)"|'([^']*)')/gi,
    (m, attr, _q, dq, sq) => {
      const raw = dq ?? sq ?? '';
      const rewritten = rewriteAssetUrl(raw);
      return rewritten === raw ? m : ` ${attr}="${rewritten}"`;
    },
  );

  out = out.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (m, _q, u) => {
    const rewritten = rewriteAssetUrl(u);
    return rewritten === u ? m : `url("${rewritten}")`;
  });

  out = out.replace(/<form\b[^>]*>/gi, (tag) => rewriteFormTag(tag, attemptId));

  const script = interceptorScript(attemptId);
  if (/<head[^>]*>/i.test(out)) out = out.replace(/<head[^>]*>/i, (m) => m + script);
  else out = script + out;
  return out;
}

/** CSS proxeado: url() y @import se resuelven contra la propia hoja de estilos. */
function rewriteCss(css: string, baseUrl: string): string {
  const fix = (raw: string): string => {
    const v = String(raw ?? '').trim();
    if (!v || v.startsWith('#')) return String(raw);
    if (/^[a-z][a-z0-9+.-]*:/i.test(v) && !/^https?:\/\//i.test(v)) return String(raw);
    let abs: URL;
    try {
      abs = new URL(v, baseUrl);
    } catch {
      return String(raw);
    }
    if (!isAllowedUrl(abs)) return String(raw);
    return proxyUrlFor(abs);
  };
  let out = css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (m, _q, u) => {
    const rewritten = fix(u);
    return rewritten === u ? m : `url("${rewritten}")`;
  });
  out = out.replace(/@import\s+(?:url\(\s*)?(['"])([^'"]+)\1\s*\)?/gi, (m, _q, u) => {
    const rewritten = fix(u);
    return rewritten === u ? m : `@import "${rewritten}"`;
  });
  return out;
}

/**
 * Página que ve la persona DENTRO del iframe cuando el intento termina.
 * Éxito → «Sesión lista ✅»; fallo → el motivo honesto + respaldo de un clic.
 * En ambos casos avisa al panel de FUSE (postMessage) para que actualice el
 * asistente.
 */
export function renderStatusPage(
  kind: 'success' | 'failure',
  message: string,
  importedAt?: string,
): string {
  const payload = JSON.stringify({
    source: 'fuse-shalom-login',
    status: kind === 'success' ? 'success' : 'failure',
    message,
    ...(kind === 'success' && importedAt ? { importedAt } : {}),
  }).replace(/</g, '\\u003c');
  const ok = kind === 'success';
  const title = ok ? MSG.success : 'No se pudo conectar';
  const body = ok
    ? `<p class="lead">FUSE ya tiene tu sesión de Shalom. Puedes cerrar esta ventana.</p>`
    : `<p class="lead">${escapeHtml(message)}</p>
       <p class="hint">Ábrelo en otra pestaña e inicia sesión allá, o vuelve a FUSE y conecta la sesión a mano.</p>
       <a class="btn" href="${SHALOM_PORTAL_ORIGIN}/login" target="_blank" rel="noopener noreferrer">Abrir pro.shalom.pe en otra pestaña</a>`;
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>${escapeHtml(title)}</title>
<style>
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#F3F4F6;color:#111827;margin:0;padding:32px;display:flex;justify-content:center}
main{background:#fff;border:1px solid #E5E7EB;border-radius:12px;padding:24px;max-width:460px;box-shadow:0 10px 25px rgba(0,0,0,.08)}
h1{font-size:20px;margin:0 0 8px;color:#072C2C}
.lead{font-size:14px;margin:0 0 12px;line-height:1.5}
.hint{font-size:13px;color:#4B5563;margin:0 0 16px;line-height:1.5}
.btn{display:inline-block;background:#16A34A;color:#fff;font-weight:700;font-size:14px;padding:10px 16px;border-radius:8px;text-decoration:none}
</style></head>
<body><main><h1>${escapeHtml(title)}</h1>${body}</main>
<script>try{window.parent.postMessage(${payload},"*");}catch(e){}</script>
</body></html>`;
}

function setCookieList(res: any): string[] {
  const headers = res?.headers;
  if (!headers) return [];
  if (typeof headers.getSetCookie === 'function') {
    const list = headers.getSetCookie();
    if (Array.isArray(list)) return list.filter(Boolean).map(String);
  }
  const single = typeof headers.get === 'function' ? headers.get('set-cookie') : null;
  if (!single) return [];
  return String(single)
    .split(/,(?=[^ ;]+=)/)
    .filter(Boolean);
}

/** Fusiona los Set-Cookie del portal en la galleta DEL INTENTO (nunca al revés). */
function mergeCookies(jar: Record<string, string>, list: string[]): void {
  for (const raw of list) {
    for (const part of String(raw).split(/,(?=[^ ;]+=)/)) {
      const kv = part.split(';')[0] ?? '';
      const i = kv.indexOf('=');
      if (i <= 0) continue;
      const name = kv.slice(0, i).trim();
      const value = kv.slice(i + 1).trim();
      const attrs = part.toLowerCase();
      if (!name) continue;
      if (value === '' || /max-age=0/.test(attrs)) delete jar[name];
      else jar[name] = value;
    }
  }
}

function cookieHeader(jar: Record<string, string>): string {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

interface Attempt {
  jar: Record<string, string>;
  createdAt: number;
}

function rejected(
  status: number,
  message: string,
  portalBody?: any,
  portalText?: string,
): SubmitOutcome {
  let body: any;
  if (portalBody && typeof portalBody === 'object' && !Array.isArray(portalBody)) {
    // Se conserva el cuerpo del portal (p. ej. `errors` que pinta el SPA) y se
    // agrega el motivo honesto de FUSE en claves propias.
    body = { ...portalBody, fuse_ok: false, fuse_message: message };
  } else if (portalBody !== null && portalBody !== undefined) {
    body = {
      fuse_ok: false,
      fuse_message: message,
      portal: String(portalText ?? portalBody).slice(0, 300),
    };
  } else {
    body = { fuse_ok: false, fuse_message: message };
  }
  return { ok: false, status, result: 'rejected', message, body };
}

/** Motivo honesto de un rechazo del portal, en español de negocio. */
function classifyPortalRejection(portalBody: any, portalText: string): string {
  const hay = `${JSON.stringify(portalBody ?? {})} ${portalText ?? ''}`.toLowerCase();
  if (/captcha|recaptcha|verificaci|g-recaptcha/.test(hay)) return MSG.captchaRejected;
  if (/credential|password|contrase|correo|email|usuario/.test(hay)) return MSG.badCredentials;
  return MSG.portalRejected;
}

@Injectable()
export class ShalomLoginProxyService {
  private readonly logger = new Logger(ShalomLoginProxyService.name);
  /** Intentos vivos: una ventana = una galleta aislada (sin fugas entre usuarios). */
  private readonly attempts = new Map<string, Attempt>();

  constructor(private readonly shalomSessions: ShalomSessionService) {}

  // ------------------------------------------------------------------ página

  /**
   * Trae la página de login del portal, la reescribe a nuestro origen y deja
   * lista la galleta del intento (CSRF de Sanctum incluido). Si el portal no
   * responde devuelve una página honesta con el respaldo (sin intento).
   */
  async buildLoginPage(user: AuthUser): Promise<LoginPage> {
    this.pruneAttempts();
    const attemptId = randomUUID();
    const jar: Record<string, string> = {};
    try {
      await this.portalFetch(
        `${SHALOM_PORTAL_ORIGIN}/sanctum/csrf-cookie`,
        { method: 'GET' },
        CSRF_TIMEOUT_MS,
        jar,
      );
      const pageRes = await this.portalFetch(
        `${SHALOM_PORTAL_ORIGIN}/login`,
        { method: 'GET' },
        PAGE_TIMEOUT_MS,
        jar,
      );
      if (pageRes.status < 200 || pageRes.status >= 400) {
        throw new Error(`HTTP ${pageRes.status}`);
      }
      const raw = await pageRes.text();
      this.attempts.set(attemptId, { jar, createdAt: Date.now() });
      // NUNCA se registra la galleta: solo quién abrió la ventana y cuándo.
      this.logger.log(
        `Ventana de inicio de sesión Shalom abierta (intento ${attemptId}) por ${user?.email ?? 'desconocido'}.`,
      );
      return { html: rewriteHtml(raw, attemptId), attemptId };
    } catch (err: any) {
      this.logger.error(
        `No se pudo abrir pro.shalom.pe (intento ${attemptId}): ${err?.message ?? err}`,
      );
      return { html: renderStatusPage('failure', MSG.unreachablePage), attemptId: null };
    }
  }

  // ------------------------------------------------------------------ envío

  /**
   * Reenvía el inicio de sesión al portal REAL con la galleta del intento
   * (CSRF incluido), captura TODOS los Set-Cookie y los guarda vía
   * ShalomSessionService (store + probe + auditoría quién/cuándo).
   * 422 de verificación / credenciales / intento expirado → fallo honesto.
   */
  async submitLogin(
    user: AuthUser,
    attemptId: string,
    payload: Record<string, any>,
  ): Promise<SubmitOutcome> {
    const attempt = this.getAttempt(attemptId);
    if (!attempt) return rejected(400, MSG.expired);

    const email = String(payload?.email ?? '').trim();
    const password = String(payload?.password ?? '');
    if (!email || !password) return rejected(400, MSG.missingData);

    try {
      if (!attempt.jar['XSRF-TOKEN']) {
        await this.portalFetch(
          `${SHALOM_PORTAL_ORIGIN}/sanctum/csrf-cookie`,
          { method: 'GET' },
          CSRF_TIMEOUT_MS,
          attempt.jar,
        );
      }
      const xsrf = attempt.jar['XSRF-TOKEN']
        ? decodeURIComponent(attempt.jar['XSRF-TOKEN'])
        : '';
      const body: Record<string, any> = { ...payload };
      delete body.attemptId;

      const res = await fetch(`${SHALOM_PORTAL_ORIGIN}${SHALOM_PORTAL_LOGIN_PATH}`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...(xsrf ? { 'X-XSRF-TOKEN': xsrf } : {}),
          Cookie: cookieHeader(attempt.jar),
          Origin: SHALOM_PORTAL_ORIGIN,
          Referer: `${SHALOM_PORTAL_ORIGIN}/login`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(SHALOM_LOGIN_TIMEOUT_MS),
      });
      mergeCookies(attempt.jar, setCookieList(res));

      const text = await res.text();
      let portalBody: any = null;
      try {
        portalBody = JSON.parse(text);
      } catch {
        portalBody = null;
      }

      if (res.status >= 200 && res.status < 300) {
        // Éxito del portal → TODA la galleta capturada viaja al store
        const captured = cookieHeader(attempt.jar);
        let stored: { ok: boolean; importedAt?: string } | null = null;
        try {
          stored = await this.shalomSessions.importSession(captured, user);
        } catch (err: any) {
          this.logger.error(`No se pudo guardar la sesión Shalom: ${err?.message ?? err}`);
          stored = null;
        }
        if (stored?.ok) {
          this.attempts.delete(attemptId);
          this.logger.log(
            `Sesión Shalom conectada desde la ventana embebida (intento ${attemptId}) por ${user?.email ?? 'desconocido'}.`,
          );
          return {
            ok: true,
            status: res.status,
            result: 'stored',
            message: MSG.success,
            importedAt: stored.importedAt,
            body: portalBody ?? { success: true },
          };
        }
        return rejected(res.status, MSG.notConfirmed, portalBody, text);
      }

      if (res.status === 419) return rejected(419, MSG.expired, portalBody, text);
      if (res.status === 401 || res.status === 403) {
        return rejected(res.status, MSG.badCredentials, portalBody, text);
      }
      return rejected(res.status, classifyPortalRejection(portalBody, text), portalBody, text);
    } catch (err: any) {
      const timedOut = err?.name === 'TimeoutError' || /abort|timeout/i.test(String(err?.message ?? ''));
      this.logger.error(
        `Fallo al enviar el inicio de sesión al portal (intento ${attemptId}): ${
          timedOut ? 'timeout' : String(err?.message ?? 'error de red')
        }`,
      );
      return rejected(timedOut ? 504 : 502, timedOut ? MSG.timedOut : MSG.unreachableSubmit);
    }
  }

  // ------------------------------------------------------------------ proxy

  /** Trae un recurso permitido del portal y NUNCA expone sus Set-Cookie. */
  async fetchProxied(target: string, attemptId?: string): Promise<ProxiedAsset> {
    const allowed = resolveAllowedTarget(target);
    if (!allowed) throw new BadRequestException(MSG.forbidden);

    const jar = attemptId ? this.getAttempt(attemptId)?.jar : undefined;
    let current = allowed;
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      const headers: Record<string, string> = {};
      if (jar) {
        const cookie = cookieHeader(jar);
        if (cookie) headers.Cookie = cookie;
      }
      const res = await fetch(current, {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(ASSET_TIMEOUT_MS),
      });
      if (res.status >= 300 && res.status < 400) {
        await res.text().catch(() => undefined);
        const location = res.headers.get('location');
        let next: URL | null = null;
        try {
          next = location ? new URL(location, current) : null;
        } catch {
          next = null;
        }
        if (!next || !isAllowedUrl(next)) return this.forbiddenAsset();
        current = next.toString();
        continue;
      }
      const contentType = res.headers.get('content-type') || 'application/octet-stream';
      let buf = Buffer.from(await res.arrayBuffer());
      if (/text\/css/i.test(contentType)) {
        buf = Buffer.from(rewriteCss(buf.toString('utf8'), current), 'utf8');
      }
      return { status: res.status, contentType, body: buf };
    }
    return this.forbiddenAsset();
  }

  private forbiddenAsset(): ProxiedAsset {
    return {
      status: 400,
      contentType: 'text/plain; charset=utf-8',
      body: Buffer.from(MSG.forbidden, 'utf8'),
    };
  }

  // --------------------------------------------------------------- internos

  /** GET al portal respetando la lista blanca en CADA salto de redirect. */
  private async portalFetch(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    jar?: Record<string, string>,
  ): Promise<Response> {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      const cookie = jar ? cookieHeader(jar) : '';
      const res = await fetch(current, {
        ...init,
        redirect: 'manual',
        headers: {
          ...(init.headers as Record<string, string> | undefined),
          ...(cookie ? { Cookie: cookie } : {}),
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (jar) mergeCookies(jar, setCookieList(res));
      if (res.status >= 300 && res.status < 400) {
        await res.text().catch(() => undefined);
        const location = res.headers.get('location');
        let next: URL | null = null;
        try {
          next = location ? new URL(location, current) : null;
        } catch {
          next = null;
        }
        if (!next || !isAllowedUrl(next)) throw new BadRequestException(MSG.forbidden);
        current = next.toString();
        continue;
      }
      return res;
    }
    throw new BadRequestException(MSG.forbidden);
  }

  private getAttempt(id: string): Attempt | null {
    this.pruneAttempts();
    const key = String(id ?? '').trim();
    const attempt = this.attempts.get(key);
    if (!attempt) return null;
    if (Date.now() - attempt.createdAt > ATTEMPT_TTL_MS) {
      this.attempts.delete(key);
      return null;
    }
    return attempt;
  }

  private pruneAttempts(): void {
    const now = Date.now();
    for (const [key, attempt] of this.attempts) {
      if (now - attempt.createdAt > ATTEMPT_TTL_MS) this.attempts.delete(key);
    }
    while (this.attempts.size > ATTEMPT_MAX) {
      const oldest = this.attempts.keys().next().value;
      if (oldest === undefined) break;
      this.attempts.delete(oldest);
    }
  }
}
