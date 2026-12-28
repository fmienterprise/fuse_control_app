import { IStockSyncConfigPort } from '../../../shared/ports/stock-sync-config.port';

/**
 * Resolución de `BSALE_OFFICE_ID` desde el entorno (G-07).
 *
 * Misma lectura y fallback que tenía `SyncOfficeStockUseCase` antes de la
 * remediación: `Number(process.env.BSALE_OFFICE_ID) || 1`, evaluada en cada
 * corrida (no al arrancar), para que el comportamiento byte a byte no cambie.
 */
export class EnvStockSyncConfig implements IStockSyncConfigPort {
  getOfficeId(): number {
    return Number(process.env.BSALE_OFFICE_ID) || 1;
  }
}
