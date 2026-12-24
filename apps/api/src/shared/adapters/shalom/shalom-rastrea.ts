/**
 * Tracking autenticado de Shalom (G-06, T26/S22): descifrado AES-256-CBC
 * de `/web/rastrea/estados` con la clave de sesión y lectura por OSE.
 */
import { createDecipheriv, randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { ShalomHttpClient, ShalomSession } from './shalom-http.client';
import { findFieldBy, unwrapData } from './shalom-response';

/**
 * T26 (S22) — Descifra la respuesta `{ encrypted: true, data: base64 }` de
 * `https://shalom.com.pe/api/v1/web/rastrea/estados`.
 * Formato real del portal web: AES-256-CBC con clave de 32 bytes (Base64 en
 * `X-Session-Key`), IV en los primeros 16 bytes del payload Base64 y padding PKCS7.
 */
export function decryptShalomRastreaPayload(
  encryptedBase64: string,
  sessionKeyBase64: string,
): unknown {
  const key = Buffer.from(String(sessionKeyBase64 || '').trim(), 'base64');
  if (key.length !== 32) {
    throw new Error('SHALOM_RASTREA_INVALID_KEY: sessionKey must decode to 32 bytes');
  }
  const raw = Buffer.from(String(encryptedBase64 || '').trim(), 'base64');
  if (raw.length <= 16) {
    throw new Error('SHALOM_RASTREA_INVALID_PAYLOAD: encrypted payload is too short');
  }
  const iv = raw.subarray(0, 16);
  const ciphertext = raw.subarray(16);
  const decipher = createDecipheriv('aes-256-cbc', key, iv);
  const utf8 = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  try {
    return JSON.parse(utf8);
  } catch {
    return utf8;
  }
}

/**
 * Desenvuelve una respuesta de `shalom.com.pe/api/v1/web/rastrea/*`:
 * si viene cifrada `{ encrypted: true, data: "..." }`, la descifra con la clave
 * de sesión vigente; si ya viene en JSON plano, la devuelve tal cual.
 */
export function unwrapRastreaResponse(
  payload: unknown,
  sessionKeyBase64?: string | null,
): any {
  if (
    payload &&
    typeof payload === 'object' &&
    !Array.isArray(payload) &&
    (payload as Record<string, unknown>).encrypted === true &&
    typeof (payload as Record<string, unknown>).data === 'string'
  ) {
    if (!sessionKeyBase64) return null;
    return decryptShalomRastreaPayload(
      (payload as Record<string, unknown>).data as string,
      sessionKeyBase64,
    );
  }
  return payload;
}

const DEFAULT_SHALOM_RASTREA_ESTADOS_URL =
  'https://shalom.com.pe/api/v1/web/rastrea/estados';

function extractSetCookies(headers: Headers): string[] {
  const getter = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof getter === 'function') {
    return getter.call(headers).map((c) => c.split(';')[0].trim()).filter(Boolean);
  }
  const single = headers.get('set-cookie');
  if (!single) return [];
  return single
    .split(/,(?=[^ ;]+=)/)
    .map((part) => part.split(';')[0].trim())
    .filter(Boolean);
}

/**
 * T26 (S22) — Tracking autenticado contra
 * `POST https://shalom.com.pe/api/v1/web/rastrea/estados` con `{ ose_id }` y
 * credenciales de sesión desde variables de entorno o `ShalomHttpClient`
 * (nunca secretos hardcodeados). Descifra `{ encrypted: true, data }` si aplica.
 */
export async function fetchAuthenticatedRastreaEstados(
  oseId: number | string,
  options?: {
    httpClient?: { getSession?: () => ShalomSession | null } | null;
    fetchImpl?: typeof fetch;
    env?: NodeJS.ProcessEnv;
    logger?: { warn?: (msg: string) => void; error?: (msg: string) => void };
  },
): Promise<any | null> {
  const cleanOse = String(oseId ?? '').trim();
  if (!cleanOse) return null;
  const oseValue = /^\d+$/.test(cleanOse) ? Number(cleanOse) : cleanOse;

  const env = options?.env ?? process.env;
  const fetchFn = options?.fetchImpl ?? fetch;
  const logger = options?.logger;

  const rastreaUrl = (
    env.SHALOM_RASTREA_ESTADOS_URL || DEFAULT_SHALOM_RASTREA_ESTADOS_URL
  ).trim();
  const origin = new URL(rastreaUrl).origin;
  const sessionUrl = (env.SHALOM_RASTREA_SESSION_URL || `${origin}/api/local/session`).trim();

  const sessionKey =
    (env.SHALOM_RASTREA_SESSION_KEY || '').trim() || randomBytes(32).toString('base64');
  let proxyToken = (env.SHALOM_RASTREA_PROXY_TOKEN || '').trim();
  const authToken = (
    env.SHALOM_RASTREA_TOKEN ||
    env.SHALOM_WEB_AUTH_TOKEN ||
    ''
  ).trim();
  const clientSession = options?.httpClient?.getSession?.() ?? null;
  const cookieParts: string[] = [];
  const envCookie = (env.SHALOM_RASTREA_COOKIE || '').trim();
  if (envCookie) cookieParts.push(envCookie);
  if (clientSession?.sessionCookie) cookieParts.push(clientSession.sessionCookie);

  try {
    if (!proxyToken) {
      const sessionRes = await fetchFn(sessionUrl, {
        method: 'GET',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          'X-Session-Key': sessionKey,
          Origin: origin,
          Referer: `${origin}/rastrea/`,
        },
        signal: AbortSignal.timeout(15_000),
      });
      if (sessionRes.ok) {
        const sessionJson = (await sessionRes.json().catch(() => null)) as Record<
          string,
          unknown
        > | null;
        if (typeof sessionJson?.csrf === 'string' && sessionJson.csrf.trim()) {
          proxyToken = sessionJson.csrf.trim();
        }
        cookieParts.push(...extractSetCookies(sessionRes.headers));
      } else {
        logger?.warn?.(
          `[SHALOM] Handshake /api/local/session devolvió HTTP ${sessionRes.status}`,
        );
        if (!authToken && cookieParts.length === 0) {
          return null;
        }
      }
    }

    const cookieHeader = cookieParts.filter(Boolean).join('; ');
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: origin,
      Referer: `${origin}/rastrea/`,
      'X-Requested-With': 'XMLHttpRequest',
      'X-Session-Key': sessionKey,
      ...(proxyToken ? { 'X-Proxy-Token': proxyToken } : {}),
      ...(authToken ? { 'X-Auth-Token': authToken } : {}),
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...(clientSession?.xsrfToken ? { 'X-XSRF-TOKEN': clientSession.xsrfToken } : {}),
    };

    const res = await fetchFn(rastreaUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ose_id: oseValue }),
      signal: AbortSignal.timeout(20_000),
    });

    const rawJson = await res.json().catch(() => null);
    const unwrapped = rawJson ? unwrapRastreaResponse(rawJson, sessionKey) : null;

    if (!res.ok || !unwrapped || unwrapped?.success === false) {
      logger?.warn?.(
        `[SHALOM] /web/rastrea/estados OSE ${cleanOse} → HTTP ${res.status}` +
          (unwrapped?.message ? ` (${String(unwrapped.message)})` : ''),
      );
      return null;
    }

    return unwrapped;
  } catch (err: any) {
    logger?.error?.(
      `[SHALOM] Error en tracking autenticado /web/rastrea/estados: ${err?.message || err}`,
    );
    return null;
  }
}

export async function trackShalomByOse(
  httpClient: ShalomHttpClient,
  logger: Logger,
  oseId: number | string,
): Promise<{
  oseId: number;
  trackingNumber: string;
  guideNumber: string;
  status: string;
} | null> {
  const response = await fetchAuthenticatedRastreaEstados(oseId, { httpClient, logger });
  if (!response) return null;

  const data = unwrapData(response?.data ?? response);
  const guide = String(
    data?.numero_orden ??
      data?.guia ??
      data?.guide_number ??
      data?.tracking_number ??
      findFieldBy(data, /^(numero_orden|guia|guide_number|tracking_number)$/i) ??
      '',
  ).trim();
  const status = String(
    response?.message ??
      data?.estado ??
      data?.status ??
      (data?.entregado
        ? 'Entregado'
        : data?.reparto
          ? 'En reparto'
          : data?.destino
            ? 'En destino'
            : data?.transito
              ? 'En tránsito'
              : data?.origen
                ? 'En origen'
                : data?.registrado
                  ? 'Registrado'
                  : ''),
  ).trim();

  if (!status && !guide) return null;
  return {
    oseId: Number(oseId),
    trackingNumber: guide,
    guideNumber: guide,
    status,
  };
}
