import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { EmitPendingOrdersUseCase } from '../application/use-cases/emit-pending-orders.use-case';

/**
 * HU-004 — Programador de emisión automática de documentos BSale.
 * Barre las órdenes pendientes cada 5 minutos con el mismo caso de uso que
 * dispara el endpoint manual POST /api/sales/emit-pending.
 */
@Injectable()
export class EmitPendingOrdersScheduler {
  private readonly logger = new Logger(EmitPendingOrdersScheduler.name);
  private isRunning = false;

  constructor(private readonly emitUseCase: EmitPendingOrdersUseCase) {}

  @Cron('*/5 * * * *')
  async handleCron() {
    // PAUSA (decisión del usuario 21/11): la emisión automática por cron está DESACTIVADA
    // por defecto hasta completar la configuración de BSale (paymentTypeId + variantes del
    // sandbox). Disparo manual sigue disponible en POST /api/sales/emit-pending.
    if (process.env.EMISSION_CRON !== 'on') {
      return;
    }
    if (this.isRunning) return;
    this.isRunning = true;
    try {
      const result = await this.emitUseCase.execute({ actorRole: 'Sistema' });
      if (result.aborted) {
        this.logger.error(
          `[EMIT CRON] Corrida abortada (${result.abortReason || 'sin detalle'}). Emitidas: ${result.emitted}.`,
        );
        return;
      }
      if (result.processed > 0 || result.skipped > 0) {
        this.logger.log(
          `[EMIT CRON] Emitidas: ${result.emitted} | Revisión: ${result.reviewRequired} | ` +
            `Conciliando: ${result.reconciling} | Omitidas: ${result.skipped}`,
        );
      }
    } catch (err: any) {
      this.logger.error(`[EMIT CRON] Error inesperado: ${err?.message || err}`);
    } finally {
      this.isRunning = false;
    }
  }
}
