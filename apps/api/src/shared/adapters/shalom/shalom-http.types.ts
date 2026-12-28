/**
 * Contratos del cliente HTTP de pro.shalom.pe (G-06): la forma de la sesión
 * del portal, la forma de la respuesta `{success, …}` y el mensaje honesto
 * cuando la sesión muere. Solo datos/contratos — la implementación (login,
 * refresh, retry, binarios) vive en `shalom-http.client.ts`.
 */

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
