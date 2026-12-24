/**
 * Puerto de configuración de la emisión de órdenes (G-07).
 *
 * La capa de aplicación nunca lee `process.env`: `EMISSION_AUTO_RETRY` se
 * resuelve fuera de la aplicación (`EnvSalesEmitConfig`) y llega al caso de
 * uso por inyección, con el mismo default de apagado que la lectura directa
 * anterior.
 */
export interface ISalesEmitConfigPort {
  /**
   * `true` solo cuando `EMISSION_AUTO_RETRY === 'on'` (default: apagado;
   * el disparo manual `ctx.manual` no depende de esta bandera).
   */
  isAutoRetryEnabled(): boolean;
}

export const SALES_EMIT_CONFIG_PORT = Symbol('ISalesEmitConfigPort');

/**
 * Implementación respaldada por el entorno, colocada junto al puerto porque
 * la superficie de remediación de este módulo no incluye
 * `sales/infrastructure/`. La lectura vive aquí, nunca en `application/`.
 */
export class EnvSalesEmitConfig implements ISalesEmitConfigPort {
  isAutoRetryEnabled(): boolean {
    return process.env.EMISSION_AUTO_RETRY === 'on';
  }
}
