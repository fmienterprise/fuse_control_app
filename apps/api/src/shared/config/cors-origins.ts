/**
 * Orígenes CORS que el panel permite.
 *
 * El dominio de producción es el único que queda declarado en el código
 * (`fusecontrolapp.fuseops.app`); el resto llega por `FRONTEND_URL`, que el
 * entorno de cada instalación define (el `.env` del servidor, el del DEV).
 */
export const DEFAULT_CORS_ORIGINS = [
  'http://localhost:3020',
  'http://localhost:3000',
  'https://fusecontrolapp.fuseops.app',
  'http://fusecontrolapp.fuseops.app',
];

export function resolveCorsOrigins(envValue: string | undefined): string[] {
  const envOrigins = (envValue || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  return Array.from(new Set([...DEFAULT_CORS_ORIGINS, ...envOrigins]));
}

/**
 * Prefijo de origin de las extensiones de navegador.
 *
 * La extensión «FUSE × Shalom» (extensions/shalom-bridge) habla con el API
 * desde un origin `chrome-extension://<id>`. Sin permiso, el preflight
 * responde 404 y la extensión NO puede compartir la sesión (verificado en
 * vivo contra el VPS: `OPTIONS /api/shipping/couriers/shalom-session` → 404
 * con Origin de extensión, 204 con Origin del panel).
 */
export const EXTENSION_ORIGIN_PREFIX = 'chrome-extension://';

export interface CorsPolicy {
  /** Origins del panel (defaults + FRONTEND_URL). */
  allowedOrigins: string[];
  /** Origins de extensión permitidos de forma explícita. */
  extensionOrigins: string[];
  /**
   * true solo cuando no se configuró una lista Y no estamos en producción:
   * se admite cualquier extensión (R2.5 — en producción falla cerrado).
   */
  allowAnyExtension: boolean;
}

/**
 * Política CORS completa: panel + extensiones.
 *
 * `FUSE_EXTENSION_ORIGINS` acota las extensiones (lista separada por comas).
 * R2.5 — fail-closed: en producción (NODE_ENV=production) SIN esa variable NO
 * se admite NINGÚN origin `chrome-extension://` y se avisa al arrancar; el
 * permiso amplio queda solo fuera de producción (desarrollo), porque con
 * `credentials: true` cualquier extensión habría llamado al API con la cookie
 * de sesión del usuario. Una lista explícita se respeta igual en cualquier
 * entorno.
 */
export function resolveCorsPolicy(
  frontendUrl?: string,
  extensionOrigins?: string,
): CorsPolicy {
  const extOrigins = (extensionOrigins || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  const isProduction = process.env.NODE_ENV === 'production';
  if (isProduction && extOrigins.length === 0) {
    console.warn(
      '[CORS][R2.5] FUSE_EXTENSION_ORIGINS no está definido en producción: se rechazan TODOS los orígenes chrome-extension:// (fail-closed). Define FUSE_EXTENSION_ORIGINS con los origins exactos de la extensión para habilitarla.',
    );
  }

  return {
    allowedOrigins: resolveCorsOrigins(frontendUrl),
    extensionOrigins: Array.from(new Set(extOrigins)),
    allowAnyExtension: extOrigins.length === 0 && !isProduction,
  };
}

/**
 * ¿Este origin puede llamar al API?
 *
 * - sin origin no hay cross-origin (curl, backend a backend) → permitido;
 * - origin del panel → permitido;
 * - origin de extensión → permitido según la política;
 * - cualquier otro → rechazado (la respuesta NO lleva cabeceras CORS).
 */
export function isAllowedCorsOrigin(origin: string | undefined, policy: CorsPolicy): boolean {
  if (!origin) return true;
  if (policy.allowedOrigins.includes(origin)) return true;
  if (policy.allowedOrigins.includes('*')) return true;
  if (origin.startsWith(EXTENSION_ORIGIN_PREFIX)) {
    return policy.allowAnyExtension || policy.extensionOrigins.includes(origin);
  }
  return false;
}
