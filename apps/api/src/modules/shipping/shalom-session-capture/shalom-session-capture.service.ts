import { Injectable, Logger } from '@nestjs/common';
import { execFile } from 'child_process';
import * as path from 'path';
import { AuthUser } from '@fuse/shared-types';
import { ShalomSessionService } from '../infrastructure/shalom-session.service';

/**
 * T18c — Captura AUTOMÁTICA de la sesión Shalom («lo más simple para el
 * usuario común»): FUSE lanza el script Playwright que
 *   1. abre https://pro.shalom.pe/login en Chromium (headless por defecto;
 *      HEADED=1 abre la ventana en ESTE equipo para que una persona complete
 *      el login si hace falta);
 *   2. acuña el token reCAPTCHA v3 EN la página (el site key solo acepta el
 *      dominio pro.shalom.pe — desde FUSE sería «Invalid domain»);
 *   3. envía el login mismo-origin con SHALOM_EMAIL / SHALOM_PASSWORD;
 *   4. serializa las cookies de sesión y las devuelve por stdout.
 *
 * Este servicio solo orquesta: lanza el script (200 s headless · más tiempo
 * en headed, porque una persona completa el login), interpreta SU stdout y
 * delega el guardado en ShalomSessionService (persiste + inyecta + probe +
 * auditoría SHALOM_SESSION_IMPORTED quién/cuándo).
 *
 * Higiene de secretos: el stdout/cookie JAMÁS se registra en logs; los
 * mensajes son de negocio en español. Mutex: una sola captura a la vez.
 */

/** Timeout del spawn: ~200 s en headless (especificación T18c). */
const HEADLESS_TIMEOUT_MS = 200_000;
/** Headed: una persona completa el login en la ventana → margen holgado. */
const HEADED_TIMEOUT_MS = 600_000;
const MAX_BUFFER = 8 * 1024 * 1024;

export const CAPTURE_MSG = {
  busy: 'Ya hay una conexión con Shalom en curso: espera unos segundos e inténtalo de nuevo.',
  timeout: 'La conexión con Shalom tardó más de lo esperado. Inténtalo de nuevo en unos minutos.',
  broken: 'No se pudo leer la respuesta de la conexión con Shalom. Inténtalo de nuevo.',
  notSaved: 'La sesión se abrió pero FUSE no pudo guardarla. Inténtalo de nuevo.',
  suggestion:
    'Si Shalom rechazó la verificación automática, prueba con «Abrir navegador para iniciar sesión» o conecta la sesión a mano.',
  /**
   * Shalom rechaza el login headless de Playwright con reCAPTCHA incluso
   * desde una IP residencial; la IP de datacenter del VPS es una restricción
   * adicional, no la única causa. La vía fiable es la sesión real de Chromium.
   */
  securitySuggestion:
    'Shalom rechazó la verificación automática (reCAPTCHA): el login headless de Playwright es rechazado incluso desde una IP residencial, y la IP de datacenter del VPS es una restricción adicional. Inicia sesión en pro.shalom.pe con tu Chromium real y compártela con la extensión FUSE × Shalom (1 clic) o con el script local (SHALOM_SHARE_URL). También puedes «Abrir navegador para iniciar sesión» o conectar la sesión a mano.',
} as const;

/**
 * Sugerencia según el motivo del fallo: si el portal rechazó la verificación
 * de seguridad, la única vía que funciona es la del navegador del operador.
 */
export function captureSuggestionFor(message: string): string {
  if (/verificaci[oó]n de seguridad|recaptcha|captcha/i.test(String(message || ''))) {
    return CAPTURE_MSG.securitySuggestion;
  }
  return CAPTURE_MSG.suggestion;
}

export interface ShalomCaptureResult {
  ok: boolean;
  message: string;
  importedAt?: string;
  suggestion?: string;
}

interface ScriptOutcome {
  stdout: string;
  stderr: string;
  error: (Error & { code?: any; killed?: boolean; signal?: string }) | null;
}

/** Última línea de stdout que sea JSON con campo `ok` booleano. */
function parseScriptResult(stdout: string): Record<string, any> | null {
  const lines = String(stdout ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const value = JSON.parse(lines[i]);
      if (value && typeof value === 'object' && typeof value.ok === 'boolean') return value;
    } catch {
      // línea que no es el resultado → se sigue buscando
    }
  }
  return null;
}

@Injectable()
export class ShalomSessionCaptureService {
  private readonly logger = new Logger(ShalomSessionCaptureService.name);
  /** Mutex: una sola captura automática a la vez por proceso. */
  private inFlight = false;

  constructor(private readonly sessions: ShalomSessionService) {}

  /**
   * Lanza el script de captura e interpreta su resultado.
   * `headed: true` → el navegador se abre en esta máquina y una persona
   * puede completar el login (la captura de cookies es la misma).
   */
  async capture(headed: boolean, user: AuthUser): Promise<ShalomCaptureResult> {
    if (this.inFlight) return { ok: false, message: CAPTURE_MSG.busy };
    this.inFlight = true;
    try {
      const { script, cwd } = resolveShalomCaptureScript(process.env, __dirname);
      const outcome = await this.runScript(script, cwd, headed);

      const parsed = parseScriptResult(outcome.stdout);
      if (!parsed) {
        // NUNCA se registra el stdout (podría contener cookies): solo el
        // motivo del spawn, truncado y sin secretos.
        const reason = outcome.error
          ? outcome.error.killed || outcome.error.signal
            ? 'timeout'
            : String(outcome.error.code ?? outcome.error.name ?? 'error')
          : 'sin-respuesta';
        this.logger.warn(
          `Captura automática Shalom sin respuesta legible del script (${reason}).`,
        );
        if (outcome.error && (outcome.error.killed || outcome.error.signal)) {
          return { ok: false, message: CAPTURE_MSG.timeout, suggestion: CAPTURE_MSG.suggestion };
        }
        return { ok: false, message: CAPTURE_MSG.broken, suggestion: CAPTURE_MSG.suggestion };
      }

      if (parsed.ok && typeof parsed.cookie === 'string' && parsed.cookie.trim()) {
        let stored: { ok: boolean; message?: string; importedAt?: string };
        try {
          stored = await this.sessions.importSession(parsed.cookie, user);
        } catch {
          // Sin volcar el motivo por si acaso contiene el payload: higiene
          // de secretos ante todo.
          this.logger.error('No se pudo guardar la sesión Shalom capturada.');
          return { ok: false, message: CAPTURE_MSG.notSaved, suggestion: CAPTURE_MSG.suggestion };
        }
        if (stored.ok) {
          this.logger.log(
            `Sesión Shalom capturada automáticamente por ${user?.email ?? 'desconocido'}.`,
          );
          return { ok: true, message: 'Sesión lista ✅', importedAt: stored.importedAt };
        }
        return {
          ok: false,
          message: `Shalom abrió la sesión pero no la confirmó: ${stored.message || 'intentalo de nuevo'}`,
          suggestion: CAPTURE_MSG.suggestion,
        };
      }

      // Fallo reportado por el propio script (mensaje honesto del portal)
      const message =
        typeof parsed.message === 'string' && parsed.message.trim()
          ? parsed.message
          : CAPTURE_MSG.broken;
      return { ok: false, message, suggestion: captureSuggestionFor(message) };
    } finally {
      this.inFlight = false;
    }
  }

  /** execFile con la timeout según el modo; el stdout solo lo consume capture(). */
  private runScript(script: string, cwd: string, headed: boolean): Promise<ScriptOutcome> {
    return new Promise((resolve) => {
      execFile(
        process.execPath,
        [script],
        {
          cwd,
          env: { ...process.env, ...(headed ? { HEADED: '1' } : {}) },
          timeout: headed ? HEADED_TIMEOUT_MS : HEADLESS_TIMEOUT_MS,
          maxBuffer: MAX_BUFFER,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          resolve({
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? ''),
            error: (error as ScriptOutcome['error']) ?? null,
          });
        },
      );
    });
  }
}

/**
 * Resuelve dónde vive el script de captura de sesión (T18c).
 *
 * - En el contenedor la ruta del monorepo no existe: el script se copia a la
 *   imagen y se declara con SHALOM_CAPTURE_SCRIPT.
 * - En el monorepo se resuelve relativo al modulo compilado.
 *
 * El cwd es el directorio del script en el contenedor y el directorio web en
 * el monorepo (donde el script espera ejecutarse).
 */
export function resolveShalomCaptureScript(
  env: NodeJS.ProcessEnv,
  moduleDir: string,
): { script: string; cwd: string } {
  const declarada = (env.SHALOM_CAPTURE_SCRIPT ?? '').trim();
  if (declarada) {
    return { script: declarada, cwd: path.dirname(declarada) };
  }
  const webDir = path.resolve(moduleDir, '../../../../../web');
  return { script: path.join(webDir, 'scripts', 'shalom-session-capture.mjs'), cwd: webDir };
}
