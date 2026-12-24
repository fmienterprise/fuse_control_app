import { Provider } from '@nestjs/common';
import { DISPATCH_SYNC_PORT } from '../application/ports/dispatch-sync.port';
import { PrismaDispatchSyncRepository } from './prisma-dispatch-sync.repository';

/**
 * Providers de la sincronización de despachos BSale (G-03): el padre los
 * fusiona en `sales.module.ts` (ese archivo no se toca en esta unidad).
 */
export const SALES_DISPATCH_SYNC_PROVIDERS: Provider[] = [
  { provide: DISPATCH_SYNC_PORT, useClass: PrismaDispatchSyncRepository },
];
