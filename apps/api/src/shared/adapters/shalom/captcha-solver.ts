/**
 * Solver de CAPTCHA intercambiable (pluggable) — compatibles con la API
 * estilo CapSolver (createTask → poll getTaskResult → token).
 *
 * Contexto: el portal Shalom Pro exige un token reCAPTCHA v3 en el login y en
 * ciertas consultas de tracking. FUSE NO construye un solver propio ni evade
 * el control de forma no autorizada: solo consume, cuando el negocio contrata
 * y configura CAPTCHA_SOLVER_API_KEY, el servicio ya usado por los wrappers
 * del mercado. Sin la clave → sin solver → se propaga el error crudo del
 * portal y se usa el flujo manual de registro de guía.
 *
 * El estado de un desafío resuelto se cachea por referencia (guid) para no
 * repetir la resolución por cada consulta de la misma guía.
 */

export interface CaptchaSolver {
  /** Devuelve el token del desafío o null si no hay solver/resolución. */
  solve(action: string, opts?: { guid?: string; websiteURL?: string }): Promise<string | null>;
}

export const SHALOM_PORTAL_SITE_KEY = '6LeGp5EtAAAAADF5427odqjDKEoxPudnerojGTt2';
export const SHALOM_PORTAL_URL = 'https://pro.shalom.pe/';
/** Página de LOGIN del portal — websiteURL oficial del desafío (revisión externa c). */
export const SHALOM_PORTAL_LOGIN_URL = 'https://pro.shalom.pe/login';

/**
 * Revisión externa (a): los tokens reCAPTCHA son de USO ÚNICO y expiran en
 * ~120 s. Un token cacheado solo se entrega si NUNCA se entregó y tiene
 * ≤90 s; el cache existe únicamente para suprimir duplicados CONCURRENTES.
 */
const TOKEN_MAX_AGE_MS = 90_000;

const DEFAULT_POLL_INTERVAL_MS = 2000;
const DEFAULT_TIMEOUT_MS = 120_000;

export class CapsolverCompatibleSolver implements CaptchaSolver {
  /** Tokens emitidos: solo se entregan una vez y nunca con >90 s de edad. */
  private readonly cache = new Map<string, { token: string; createdAt: number; handedOut: boolean }>();
  /** Resoluciones EN VUELO por clave: supresión de duplicados concurrentes. */
  private readonly inFlight = new Map<string, Promise<string | null>>();
  /** Detección api.js vs enterprise.js cacheada por URL de la página. */
  private taskTypeByPage: { url: string; enterprise: boolean } | null = null;
  /** Último error visto (sin la clave) — para diagnóstico honesto en logs. */
  lastError?: string;

  constructor(
    private readonly apiKey: string,
    private readonly options: {
      endpoint?: string;
      websiteKey?: string;
      websiteURL?: string;
      fetchImpl?: typeof fetch;
      pollIntervalMs?: number;
      timeoutMs?: number;
    } = {},
  ) {}

  async solve(
    action: string,
    opts: { guid?: string; websiteURL?: string } = {},
  ): Promise<string | null> {
    if (!this.apiKey) return null;
    const cacheKey = `${opts.guid || 'global'}:${action}`;
    this.lastError = undefined;

    // (a) Entrega ÚNICA: un token ya entregado o con >90 s jamás se reentrega.
    const hit = this.cache.get(cacheKey);
    if (hit) {
      const usable = !hit.handedOut && Date.now() - hit.createdAt <= TOKEN_MAX_AGE_MS;
      if (usable) {
        hit.handedOut = true;
        return hit.token;
      }
      this.cache.delete(cacheKey);
    }

    // Supresión de duplicados CONCURRENTES: la misma resolución en vuelo.
    const pending = this.inFlight.get(cacheKey);
    if (pending) return pending;

    const task = this.resolveFreshToken(action, opts, cacheKey);
    this.inFlight.set(cacheKey, task);
    try {
      return await task;
    } finally {
      this.inFlight.delete(cacheKey);
    }
  }

  /** Crea la tarea, hace polling y cachea el token como YA ENTREGADO. */
  private async resolveFreshToken(
    action: string,
    opts: { guid?: string; websiteURL?: string },
    cacheKey: string,
  ): Promise<string | null> {
    const endpoint = this.options.endpoint || 'https://api.capsolver.com';
    const fetchImpl = this.options.fetchImpl || fetch;
    const websiteURL = opts.websiteURL || this.options.websiteURL || SHALOM_PORTAL_LOGIN_URL;
    const websiteKey = this.options.websiteKey || SHALOM_PORTAL_SITE_KEY;

    try {
      // (b) Tipo de tarea: enterprise.js vs api.js (override CAPTCHA_V3_ENTERPRISE)
      const type = await this.resolveTaskType(websiteURL, fetchImpl);
      const createRes = await fetchImpl(`${endpoint}/createTask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientKey: this.apiKey,
          task: {
            type,
            websiteURL,
            websiteKey,
            // (c) pageAction oficial del login de pro.shalom.pe
            pageAction: action,
          },
        }),
      });
      const createBody: any = await createRes.json();
      if (createBody.errorId && createBody.errorId !== 0) {
        this.lastError = `createTask errorId=${createBody.errorId}: ${createBody.errorDescription || createBody.errorCode || ''}`;
        return null;
      }
      const taskId = createBody.taskId;
      if (!taskId) {
        this.lastError = `createTask sin taskId (HTTP ${createRes.status})`;
        return null;
      }

      const deadline = Date.now() + (this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      const interval = this.options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, interval));
        const pollRes = await fetchImpl(`${endpoint}/getTaskResult`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clientKey: this.apiKey, taskId }),
        });
        const pollBody: any = await pollRes.json();
        if (pollBody.status === 'ready') {
          // (c) solution.gRecaptchaResponse → lo que el login mapea a recaptcha_token
          const token =
            pollBody.solution?.gRecaptchaResponse || pollBody.solution?.token || null;
          if (token) {
            this.cache.set(cacheKey, {
              token,
              createdAt: Date.now(),
              handedOut: true, // entrega única: jamás se reentrega
            });
            return token;
          }
          return null;
        }
        if (pollBody.errorId && pollBody.errorId !== 0) {
          this.lastError = `getTaskResult errorId=${pollBody.errorId}: ${pollBody.errorDescription || pollBody.errorCode || ''}`;
          return null;
        }
      }
      this.lastError = `timeout tras ${Math.round((this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000)}s`;
      return null;
    } catch (err: any) {
      this.lastError = err?.message || 'error de red';
      return null;
    }
  }

  /** (b) enterprise.js → tarea enterprise; api.js → clásica; env gana. */
  private async resolveTaskType(
    websiteURL: string,
    fetchImpl: typeof fetch,
  ): Promise<'ReCaptchaV3TaskProxyLess' | 'ReCaptchaV3EnterpriseTaskProxyLess'> {
    const enterprise = await this.isEnterprisePage(websiteURL, fetchImpl);
    return enterprise
      ? 'ReCaptchaV3EnterpriseTaskProxyLess'
      : 'ReCaptchaV3TaskProxyLess';
  }

  private async isEnterprisePage(websiteURL: string, fetchImpl: typeof fetch): Promise<boolean> {
    const env = process.env.CAPTCHA_V3_ENTERPRISE;
    if (env === 'true') return true;
    if (env === 'false') return false;
    if (this.taskTypeByPage && this.taskTypeByPage.url === websiteURL) {
      return this.taskTypeByPage.enterprise;
    }
    let enterprise = false;
    try {
      const res = await fetchImpl(websiteURL, { method: 'GET' });
      const html = await res.text();
      enterprise = html.includes('recaptcha/enterprise.js');
    } catch {
      // Sin página: tipo clásico (fallback honesto, el portal lo rechazará si aplica)
      enterprise = false;
    }
    this.taskTypeByPage = { url: websiteURL, enterprise };
    return enterprise;
  }
}

/**
 * Factory: solo instancia un solver si hay clave configurada.
 * Sin CAPTCHA_SOLVER_API_KEY → null (flujo honesto sin solver).
 */
export function createCaptchaSolver(
  apiKey: string | undefined,
  options: ConstructorParameters<typeof CapsolverCompatibleSolver>[1] = {},
): CaptchaSolver | null {
  if (!apiKey) return null;
  return new CapsolverCompatibleSolver(apiKey, options);
}
