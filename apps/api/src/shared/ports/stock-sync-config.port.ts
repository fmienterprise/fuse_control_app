/**
 * Puerto de configuración del ciclo de sincronización de stock (G-07).
 *
 * La capa de aplicación nunca lee `process.env`: el valor de BSALE_OFFICE_ID
 * se resuelve en infraestructura (`EnvStockSyncConfig`) y llega al caso de uso
 * por inyección, con los mismos defaults que la lectura directa anterior.
 */
export interface IStockSyncConfigPort {
  /**
   * Oficina de BSale que consulta el ciclo cuando la corrida no trae
   * `officeId` explícito (`BSALE_OFFICE_ID`, default 1).
   */
  getOfficeId(): number;
}

export const STOCK_SYNC_CONFIG_PORT = Symbol('IStockSyncConfigPort');
