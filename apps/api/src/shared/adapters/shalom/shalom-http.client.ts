import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CaptchaSolver, createCaptchaSolver } from './captcha-solver';

export interface ShalomHttpClient {
  post<T = any>(path: string, body: any): Promise<ShalomApiResponse<T>>;
  get<T = any>(path: string): Promise<ShalomApiResponse<T>>;
  delete<T = any>(path: string): Promise<ShalomApiResponse<T>>;
  checkSessionStatus(): Promise<ShalomApiResponse<{ status: string; ttlRemainingSeconds: number }>>;
  getSession(): ShalomSession | null;
  isAuthenticated(): boolean;
}

export interface ShalomSession {
  instanceId: string;
  sessionCookie: string;
  xsrfToken: string;
  expiresAt: Date;
  /** 'manual' = sesión importada por el operador (pro.shalom.pe a mano). */
  source?: 'manual' | 'portal';
  /** Cuándo se importó la sesión manual (para mostrarla en la UI). */
  importedAt?: Date;
  user: {
    id: number;
    name: string;
    document: string;
    phone: string;
  };
}

/**
 * Mensaje honesto cuando la sesión muere (401/409) y NO hay
 * CAPTCHA_SOLVER_API_KEY: sin solver no se intenta captcha y se pide al
 * operador que importe una nueva sesión manual.
 */
export const MANUAL_SESSION_REQUIRED_MSG =
  'Sesión Shalom vencida — importe una nueva sesión manual';

export interface ShalomApiResponse<T = any> {
  success: boolean;
  message?: string;
  /** Error crudo devuelto por el portal (p. ej. al rechazar la emisión) */
  error?: string;
  data?: T;
  instanceId?: string;
  status?: string;
  expiresAt?: string;
  ttlSeconds?: number;
  user?: {
    id: number;
    name: string;
    document: string;
    phone: string;
  };
  rawHeaders?: Record<string, string>;
  url?: string;
}

/** Timeout mínimo documentado para el flujo pesado de Shalom (login 90–120 s). */
const SHALOM_LOGIN_TIMEOUT_MS = 150_000;
const SESSION_TTL_MS = 48 * 60 * 60 * 1000;

/**
 * Cliente HTTP de pro.shalom.pe.
 *
 * - Credenciales: SHALOM_EMAIL / SHALOM_PASSWORD (exactamente esos nombres de
 *   .env; SHALOM_API_KEY es opcional y solo se envía si existe).
 * - Login real contra el portal (Laravel Sanctum): GET /sanctum/csrf-cookie →
 *   POST /api/v1/auth/login con X-XSRF-TOKEN + cookies de sesión.
 * - Re-login automático ante 401/409 (sesión vencida/perdida).
 * - Si el portal exige reCAPTCHA y hay CAPTCHA_SOLVER_API_KEY, se usa el solver
 *   intercambiable (createTask→poll→token). Sin solver, el error crudo del
 *   portal se propaga honestamente (fallback: registro manual de guía).
 * - La contraseña NUNCA se registra en logs.
 */
@Injectable()
export class ShalomHttpClient implements OnModuleInit {
  private readonly logger = new Logger(ShalomHttpClient.name);
  private session: ShalomSession | null = null;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly email: string;
  private readonly password: string;
  private readonly solver: CaptchaSolver | null;
  private refreshTimer: NodeJS.Timeout | null = null;
  /**
   * El login directo por API contra pro.shalom.pe exige reCAPTCHA. Sin solver
   * (decisión 2026-11-24: no se contrata solver) esa vía queda fuera de
   * servicio: el motivo cacheado evita golpear el portal en cada llamada y
   * señala las soluciones propias de Shalom (captura de sesión por Playwright,
   * importación manual de la sesión del portal o registro manual de guía).
   */
  private loginBlockedReason: string | null = null;
  private loginBlockedByCaptcha = false;

  constructor(
    private readonly configService?: ConfigService,
    solver?: CaptchaSolver | null,
  ) {
    this.baseUrl = (
      this.configService?.get<string>('SHALOM_BASE_URL') ||
      process.env.SHALOM_BASE_URL ||
      'https://pro.shalom.pe/api/v1'
    ).replace(/\/$/, '');
    this.apiKey =
      this.configService?.get<string>('SHALOM_API_KEY') || process.env.SHALOM_API_KEY || '';
    this.email =
      this.configService?.get<string>('SHALOM_EMAIL') || process.env.SHALOM_EMAIL || '';
    this.password =
      this.configService?.get<string>('SHALOM_PASSWORD') || process.env.SHALOM_PASSWORD || '';
    this.solver =
      solver !== undefined
        ? solver
        : createCaptchaSolver(process.env.CAPTCHA_SOLVER_API_KEY || '');
  }

  /** Origen del portal (fuera del prefijo /api/v1) para rutas raíz tipo /sanctum. */
  private get origin(): string {
    return this.baseUrl.replace(/\/api\/v1$/, '');
  }

  async onModuleInit(): Promise<void> {
    if (this.session) {
      // T18d — sesión manual restaurada desde courier_sessions: NO se
      // reintenta el login (su fallo limpiaría la sesión restaurada en cada
      // arranque). El probe la valida; si el portal la rechaza, los
      // reintentos de cada llamada se encargan como antes.
      this.scheduleAutoRefresh();
      return;
    }
    if (this.email && this.password) {
      try {
        await this.initializeSession();
        this.scheduleAutoRefresh();
      } catch (err: any) {
        // Nunca interrumpe el boot. Si el portal exige reCAPTCHA y no hay
        // solver, la vía está cerrada por decisión: initializeSession ya
        // avisó y no se reintenta en cada llamada.
        if (this.loginBlockedReason) return;
        this.logger.error(
          `Shalom login no disponible (se reintentará en cada llamada): ${err.message}`,
        );
      }
    } else {
      this.logger.error('ShalomHttpClient: credenciales no configuradas');
    }
  }

  /**
   * Login real contra el portal Shalom Pro. Lanza con el estado HTTP y el
   * mensaje crudo de la courier cuando falla (p. ej.422 reCAPTCHA).
   */
  async initializeSession(): Promise<ShalomSession> {
    if (this.loginBlockedReason) {
      // Vía cerrada: no se vuelve a golpear el portal. Se propaga el mismo
      // motivo honesto en lugar de un 422 nuevo en cada llamada.
      throw new Error(this.loginBlockedReason);
    }
    if (!this.email || !this.password) {
      const err = new Error('ShalomHttpClient: credenciales no configuradas');
      this.logger.error(err.message);
      throw err;
    }
    const startTime = Date.now();
    try {
      // 0) Ruta corporativa documentada (ARQ-SHALOM-002 §1.1): POST /instances
      //    con X-API-KEY — no pasa por reCAPTCHA. Solo con clave configurada;
      //    si se rechaza se cae al login del portal.
      if (this.apiKey) {
        const inst = await this.postInstances();
        if (inst.ok) {
          const session = this.sessionFromInstances(inst);
          if (session) {
            this.session = session;
            await this.fillUserBestEffort();
            this.logger.log(
              `Shalom session initialized via POST /instances in ${Date.now() - startTime}ms (user: ${session.user.name || 'cuenta corporativa'})`,
            );
            return session;
          }
        } else {
          this.logger.warn(
            `POST /instances rechazado (HTTP ${inst.status}): se intenta el login del portal.`,
          );
        }
      }

      // 1) Cookie de sesión + token XSRF (Sanctum)
      const csrf = await this.rawFetch(`${this.origin}/sanctum/csrf-cookie`, {
        method: 'GET',
        redirect: 'manual',
      });
      const jar = this.collectCookies([
        ...(typeof (csrf.headers as any).getSetCookie === 'function'
          ? (csrf.headers as any).getSetCookie()
          : [csrf.headers.get('set-cookie')].filter(Boolean)),
      ]);
      const xsrf = jar['XSRF-TOKEN'] ? decodeURIComponent(jar['XSRF-TOKEN']) : '';

      // 2) Login con credenciales (timeout >= 150 s por el flujo pesado)
      let loginRes = await this.postLogin(xsrf, jar, undefined);

      // 3) ¿El portal pidió reCAPTCHA? → solver intercambiable si está configurado
      if (loginRes.status === 422 && this.looksLikeCaptcha(loginRes.body)) {
        if (!this.solver) {
          this.loginBlockedByCaptcha = true;
          this.logger.warn(
            'Shalom exige reCAPTCHA en el login y no hay solver (decisión 2026-11-24: no se contrata solver de reCAPTCHA). El login directo por API queda fuera de servicio: la vía soportada es la captura/importación de sesión (Playwright) o el registro manual de guía.',
          );
        } else {
          const token = await this.solver.solve('login');
          if (token) {
            loginRes = await this.postLogin(xsrf, jar, token);
          } else {
            this.logger.warn(
              `El solver de CAPTCHA no devolvió token (${(this.solver as any).lastError || 'sin detalle'}): se propaga el 422 del portal.`,
            );
          }
        }
      }

      if (loginRes.status < 200 || loginRes.status >= 300) {
        const msg =
          (loginRes.body && (loginRes.body.message || loginRes.body.error)) ||
          loginRes.text.slice(0, 300);
        const raw = `SHALOM_LOGIN_HTTP_${loginRes.status}: ${msg}`;
        if (this.loginBlockedByCaptcha) {
          this.loginBlockedReason = `${raw}. El login directo por API está fuera de servicio (decisión 2026-11-24: no se contrata solver de reCAPTCHA): usa la captura de sesión por Playwright (POST /api/shipping/couriers/shalom-session/capture), la importación manual de la sesión del portal o el registro manual de guía.`;
          throw new Error(this.loginBlockedReason);
        }
        throw new Error(raw);
      }

      const sessionCookie =
        jar['enviashalom_session'] ||
        loginRes.cookies['enviashalom_session'] ||
        Object.entries(loginRes.cookies).find(([k]) => k.includes('session'))?.[1];
      const sessionXsrf = loginRes.cookies['XSRF-TOKEN']
        ? decodeURIComponent(loginRes.cookies['XSRF-TOKEN'])
        : xsrf;
      if (!sessionCookie) {
        throw new Error('SHALOM_LOGIN_FAILED: el portal no devolvió cookie de sesión');
      }

      this.session = {
        instanceId: 'portal-session',
        sessionCookie: `enviashalom_session=${sessionCookie}`,
        xsrfToken: sessionXsrf,
        expiresAt: new Date(Date.now() + SESSION_TTL_MS),
        user: { id: 0, name: '', document: '', phone: '' },
      };

      // 3) Identidad de la cuenta (best-effort — la sesión ya es válida)
      await this.fillUserBestEffort();

      this.logger.log(
        `Shalom session initialized in ${Date.now() - startTime}ms (user: ${this.session.user.name || 'portal'})`,
      );
      return this.session;
    } catch (error: any) {
      if (this.loginBlockedReason) {
        this.logger.warn(`Shalom login directo fuera de servicio: ${error.message}`);
      } else {
        this.logger.error(`Failed to initialize Shalom session: ${error.message}`);
      }
      // T18d — un login fallido NUNCA borra una sesión manual ya aplicada
      // (la restaurada al arranque o la importada); solo se limpia la
      // sesión propia del portal, que sí quedó inválida.
      if (this.session?.source !== 'manual') this.session = null;
      throw error;
    }
  }

  /** POST /instances (corporativo) contra ambas bases documentadas. */
  private async postInstances(): Promise<{
    ok: boolean;
    status: number;
    body: any;
    cookies: Record<string, string>;
  }> {
    const urls = [`${this.origin}/instances`, `${this.baseUrl}/instances`];
    let last = { ok: false, status: 0, body: null as any, cookies: {} as Record<string, string> };
    for (const url of urls) {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(this.apiKey ? { 'X-API-KEY': this.apiKey } : {}),
        },
        body: JSON.stringify({ email: this.email, password: this.password }),
        signal: AbortSignal.timeout(SHALOM_LOGIN_TIMEOUT_MS),
      });
      const text = await res.text();
      let body: any = null;
      try {
        body = JSON.parse(text);
      } catch {
        /* HTML o vacío */
      }
      const setCookies =
        typeof (res.headers as any).getSetCookie === 'function'
          ? (res.headers as any).getSetCookie()
          : [res.headers.get('set-cookie')].filter(Boolean);
      last = { ok: res.ok && Boolean(body?.success), status: res.status, body, cookies: this.collectCookies(setCookies) };
      if (res.status !== 404) return last; // 404 → probar la otra base
    }
    return last;
  }

  private sessionFromInstances(inst: {
    body: any;
    cookies: Record<string, string>;
  }): ShalomSession | null {
    const sessionCookie =
      inst.cookies['enviashalom_session'] ||
      Object.entries(inst.cookies).find(([k]) => k.includes('session'))?.[1];
    if (!sessionCookie) return null;
    const ttl = Number(inst.body?.ttlSeconds || 0);
    return {
      instanceId: String(inst.body?.instanceId || 'portal-session'),
      sessionCookie: `enviashalom_session=${sessionCookie}`,
      xsrfToken: inst.cookies['XSRF-TOKEN']
        ? decodeURIComponent(inst.cookies['XSRF-TOKEN'])
        : '',
      expiresAt: new Date(Date.now() + (ttl > 0 ? ttl * 1000 : SESSION_TTL_MS)),
      user: {
        id: Number(inst.body?.user?.id || 0),
        name: String(inst.body?.user?.name || ''),
        document: String(inst.body?.user?.document || ''),
        phone: String(inst.body?.user?.phone || ''),
      },
    };
  }

  /** Identidad de la cuenta vía GET /auth/me (best-effort, nunca bloquea). */
  private async fillUserBestEffort(): Promise<void> {
    if (!this.session) return;
    try {
      const me = await fetch(`${this.baseUrl}/auth/me`, {
        method: 'GET',
        headers: this.getAuthHeaders(),
      });
      const meBody: any = await me.json().catch(() => ({}));
      const u = meBody?.data?.user || meBody?.user;
      if (u && this.session) {
        this.session.user = {
          id: Number(u.id || 0),
          name: String(u.name || u.fullName || ''),
          document: String(u.document || ''),
          phone: String(u.phone || ''),
        };
      }
    } catch {
      // best-effort
    }
  }

  private looksLikeCaptcha(body: any): boolean {
    const msg = JSON.stringify(body || {}).toLowerCase();
    return msg.includes('captcha') || msg.includes('recaptcha');
  }

  private async postLogin(
    xsrf: string,
    jar: Record<string, string>,
    recaptchaToken?: string,
  ): Promise<{ status: number; body: any; text: string; cookies: Record<string, string> }> {
    const cookieHeader = Object.entries(jar)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
    const res = await this.rawFetch(`${this.baseUrl}/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        ...(xsrf ? { 'X-XSRF-TOKEN': xsrf } : {}),
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
        ...(this.apiKey ? { 'X-API-KEY': this.apiKey } : {}),
      },
      body: JSON.stringify({
        email: this.email,
        password: this.password,
        ...(recaptchaToken ? { recaptcha_token: recaptchaToken } : {}),
      }),
      signal: AbortSignal.timeout(SHALOM_LOGIN_TIMEOUT_MS),
    });
    const text = await res.text();
    let body: any = null;
    try {
      body = JSON.parse(text);
    } catch {
      /* HTML o vacío */
    }
    const cookies: Record<string, string> = {};
    const setCookies =
      typeof (res.headers as any).getSetCookie === 'function'
        ? (res.headers as any).getSetCookie()
        : [res.headers.get('set-cookie')].filter(Boolean);
    for (const c of this.collectCookiePairs(setCookies)) {
      cookies[c.name] = c.value;
    }
    return { status: res.status, body, text, cookies };
  }

  private async rawFetch(url: string, init: RequestInit): Promise<Response> {
    const res = await fetch(url, init);
    if (res.status === 401 || res.status === 409) {
      // Sesión perdida/vencida: el caller decide re-login (ver request())
    }
    return res;
  }

  private collectCookies(setCookieHeaders: string[]): Record<string, string> {
    const jar: Record<string, string> = {};
    for (const h of setCookieHeaders) {
      if (!h) continue;
      for (const part of String(h).split(/,(?=[^ ;]+=)/)) {
        const kv = part.split(';')[0];
        const i = kv.indexOf('=');
        if (i > 0) jar[kv.slice(0, i).trim()] = kv.slice(i + 1).trim();
      }
    }
    return jar;
  }

  private collectCookiePairs(setCookieHeaders: string[]): Array<{ name: string; value: string }> {
    return Object.entries(this.collectCookies(setCookieHeaders)).map(([name, value]) => ({
      name,
      value,
    }));
  }

  private getAuthHeaders(): Record<string, string> {
    if (!this.session) throw new Error('No active session');
    return {
      Cookie: this.session.sessionCookie,
      'X-XSRF-TOKEN': this.session.xsrfToken,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(this.apiKey ? { 'X-API-KEY': this.apiKey } : {}),
    };
  }

  async refreshSession(): Promise<void> {
    // El portal no expone /instances/refresh: se renueva con un login nuevo.
    await this.initializeSession();
  }

  async ensureValidSession(): Promise<ShalomSession> {
    if (!this.session || this.isSessionExpiringSoon()) {
      await this.refreshSession();
    }
    return this.session!;
  }

  private isSessionExpiringSoon(): boolean {
    if (!this.session) return true;
    return this.session.expiresAt.getTime() - Date.now() < 60 * 60 * 1000;
  }

  private scheduleAutoRefresh(): void {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.refreshTimer = setInterval(
      async () => {
        if (this.session && this.isSessionExpiringSoon()) {
          try {
            await this.refreshSession();
          } catch (error: any) {
            this.logger.error(`Auto-refresh failed: ${error.message}`);
            this.session = null;
          }
        }
      },
      5 * 60 * 1000,
    );
    // No debe mantener vivo el proceso (ni los workers de test).
    this.refreshTimer.unref?.();
  }

  /** Ejecuta una llamada autenticada; ante 401/409 re-loguea una vez y reintenta. */
  private async request<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: any,
    isRetry = false,
  ): Promise<T> {
    await this.ensureValidSession();
    const url = `${this.baseUrl}${path}`;
    const res = await fetch(url, {
      method,
      headers: this.getAuthHeaders(),
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    if ((res.status === 401 || res.status === 409) && !isRetry) {
      this.session = null;
      this.logger.warn(`Shalom sesión rechazada (${res.status}) en ${path}: re-login…`);
      try {
        return await this.request<T>(method, path, body, true);
      } catch (err) {
        // Sin solver: jamás se intenta captcha y se pide la sesión manual.
        throw this.honestSessionError(err);
      }
    }

    const text = await res.text();
    try {
      return JSON.parse(text) as T;
    } catch {
      return { success: res.ok, message: text.slice(0, 300) } as unknown as T;
    }
  }

  /**
   * Convierte el fallo de re-login en el mensaje honesto de sesión manual
   * cuando NO hay solver configurado (el caso real: el portal exige CAPTCHA).
   * Otros fallos (red, etc.) se propagan tal cual.
   */
  private honestSessionError(err: unknown): unknown {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    const noSolver = !process.env.CAPTCHA_SOLVER_API_KEY;
    const loginBlocked = /SHALOM_LOGIN|reCAPTCHA|captcha|\b422\b/i.test(msg);
    const noCredentials = !this.email || !this.password;
    if (noSolver && (loginBlocked || noCredentials)) {
      return new Error(MANUAL_SESSION_REQUIRED_MSG);
    }
    return err;
  }

  /**
   * Inyecta una sesión COPIADA A MANO por el operador desde su navegador
   * (pro.shalom.pe → DevTools → Cookie) como sesión templada. El valor de la
   * cookie NUNCA se registra en logs.
   */
  applyManualSession(cookieHeader: string, importedAt: Date = new Date()): ShalomSession {
    const jar: Record<string, string> = {};
    for (const part of String(cookieHeader).split(';')) {
      const i = part.indexOf('=');
      if (i > 0) jar[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
    const session: ShalomSession = {
      instanceId: 'manual-import',
      // Se usa el encabezado crudo tal cual en el header Cookie
      sessionCookie: String(cookieHeader),
      xsrfToken: jar['XSRF-TOKEN'] ? decodeURIComponent(jar['XSRF-TOKEN']) : '',
      // El TTL real lo decide el portal: la validez la establece el probe
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
      source: 'manual',
      importedAt,
      user: { id: 0, name: '', document: '', phone: '' },
    };
    this.session = session;
    // Nunca se registra el valor de la cookie — solo la fecha de importación.
    this.logger.log(`Shalom sesión manual importada el ${importedAt.toISOString()}.`);
    return session;
  }

  /** Restaura la sesión anterior (p. ej. tras un probe fallido de importación). */
  restoreSession(session: ShalomSession | null): void {
    this.session = session;
  }

  /** true si la sesión ACTIVA es una sesión manual importada. */
  isManualSessionActive(): boolean {
    return this.session?.source === 'manual';
  }

  /**
   * Descarga BINARIA del portal (p. ej. `GET /rotulo/pdf/{ose_id}?token=…` o
   * la URL firmada del rótulo) con la sesión activa del servidor: la cookie
   * JAMÁS sale de aquí ni se registra en logs.
   *
   * · ruta relativa → se pide a la base del portal con la sesión;
   * · URL absoluta → se respeta tal cual (URL firmada con token); si el portal
   *   responde 401/403 y el host es el del portal, se reintenta con sesión.
   */
  async getBinary(pathOrUrl: string): Promise<{
    status: number;
    contentType: string;
    body: Buffer;
  }> {
    const isAbsolute = /^https?:\/\//i.test(pathOrUrl);
    const url = isAbsolute ? pathOrUrl : `${this.baseUrl}${pathOrUrl}`;
    let sameHost = false;
    try {
      sameHost = new URL(url).host === new URL(this.baseUrl).host;
    } catch {
      sameHost = false;
    }
    const wantsSession = !isAbsolute || sameHost;

    const send = (headers: Record<string, string>): Promise<Response> =>
      fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(30_000) });

    await this.ensureValidSession();
    let res = await send(wantsSession ? this.getAuthHeaders() : { Accept: '*/*' });
    if (
      (res.status === 401 || res.status === 409 || res.status === 403) &&
      wantsSession &&
      this.session?.source !== 'manual'
    ) {
      // Sesión del portal caducada: re-login una vez y reintenta. La sesión
      // MANUAL (importada por el operador) NUNCA se descarta aquí.
      try {
        this.session = null;
        await this.ensureValidSession();
        res = await send(this.getAuthHeaders());
      } catch {
        /* se devuelve el estado real de abajo */
      }
    }

    const body = Buffer.from(await res.arrayBuffer());
    return {
      status: res.status,
      contentType: res.headers.get('content-type') || 'application/octet-stream',
      body,
    };
  }

  async post<T = any>(path: string, body: any): Promise<ShalomApiResponse<T>> {
    return this.request<ShalomApiResponse<T>>('POST', path, body);
  }

  async get<T = any>(path: string): Promise<ShalomApiResponse<T>> {
    return this.request<ShalomApiResponse<T>>('GET', path);
  }

  async delete<T = any>(path: string): Promise<ShalomApiResponse<T>> {
    return this.request<ShalomApiResponse<T>>('DELETE', path);
  }

  // Health check — /auth/me es el endpoint de sesión real del portal
  async checkSessionStatus(): Promise<
    ShalomApiResponse<{ status: string; ttlRemainingSeconds: number }>
  > {
    const res = await this.request<any>('GET', '/auth/me');
    const ttl = this.session
      ? Math.max(0, Math.floor((this.session.expiresAt.getTime() - Date.now()) / 1000))
      : 0;
    return {
      success: !!res?.success || !!res?.data,
      data: { status: this.isAuthenticated() ? 'READY' : 'EXPIRED', ttlRemainingSeconds: ttl },
    };
  }

  /**
   * Sondeo de solo lectura con el estado HTTP exacto del portal
   * (GET /api/v1/auth/me con la sesión activa). Nunca expone credenciales.
   */
  async probeSession(): Promise<{
    configured: boolean;
    ok: boolean;
    httpStatus: number;
    user?: string;
    message?: string;
    /** Solo presencia: nunca el valor de la clave */
    captchaSolverConfigured: boolean;
  }> {
    const configured = Boolean(this.email && this.password);
    const captchaSolverConfigured = Boolean(process.env.CAPTCHA_SOLVER_API_KEY);
    if (!configured && !this.session) {
      return {
        configured,
        ok: false,
        httpStatus: 0,
        captchaSolverConfigured,
        message: 'SHALOM_EMAIL/SHALOM_PASSWORD no configurados',
      };
    }
    try {
      if (!this.session) await this.initializeSession();
      const res = await fetch(`${this.baseUrl}/auth/me`, {
        method: 'GET',
        headers: this.getAuthHeaders(),
      });
      const body: any = await res.json().catch(() => ({}));
      const u = body?.data?.user || body?.user;
      const message =
        (res.status === 401 || res.status === 409) &&
        !process.env.CAPTCHA_SOLVER_API_KEY
          ? MANUAL_SESSION_REQUIRED_MSG
          : body?.message || body?.error || undefined;
      return {
        configured,
        ok: res.ok,
        httpStatus: res.status,
        captchaSolverConfigured,
        user: u?.name || this.session?.user?.name || undefined,
        ...(res.ok ? {} : { message }),
      };
    } catch (err: any) {
      const converted = this.honestSessionError(err);
      return {
        configured,
        ok: false,
        httpStatus: 0,
        captchaSolverConfigured,
        message: converted instanceof Error ? converted.message : String(converted),
      };
    }
  }

  getSession(): ShalomSession | null {
    return this.session;
  }

  isAuthenticated(): boolean {
    return !!this.session && !this.isSessionExpiringSoon();
  }

  onModuleDestroy(): void {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
  }
}
