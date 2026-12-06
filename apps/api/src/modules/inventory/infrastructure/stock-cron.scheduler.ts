import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { SyncOfficeStockUseCase } from '../application/sync-office-stock.use-case';

@Injectable()
export class StockCronScheduler {
  private readonly logger = new Logger(StockCronScheduler.name);
  private isRunning = false;

  constructor(private readonly syncUseCase: SyncOfficeStockUseCase) {}

  /**
   * Modo de ejecución del cron.
   *
   * Fail-safe: una variable ausente o con valor desconocido NUNCA habilita
   * escrituras en Shopify. Sin EXECUTION_MODE configurado el cron queda en
   * "shadow" (solo lectura) y lo avisa por log. Para escribir en Shopify hay
   * que configurar EXECUTION_MODE=live de forma explícita.
   */
  private resolveMode(): 'shadow' | 'live' {
    const raw = (process.env.EXECUTION_MODE || '').trim().toLowerCase();

    if (raw === 'live') return 'live';
    if (raw === 'shadow') return 'shadow';

    this.logger.warn(
      '[STOCK CRON] EXECUTION_MODE no está configurado o tiene un valor desconocido. Se usa "shadow" (sin escrituras en Shopify) por seguridad.',
    );
    return 'shadow';
  }

  // Se ejecuta exactamente cada 5 minutos (300 segundos)
  @Cron(CronExpression.EVERY_5_MINUTES)
  async handleCron() {
    if (this.isRunning) {
      this.logger.warn('[STOCK CRON] El ciclo anterior sigue en ejecución. Omitiendo este turno.');
      return;
    }

    this.isRunning = true;
    const mode = this.resolveMode();

    try {
      this.logger.log(`[STOCK CRON] Iniciando sincronización de stock en modo [${mode}]...`);
      const summary = await this.syncUseCase.execute({ mode });
      this.logger.log(
        `[STOCK CRON] Ciclo completado en ${summary.executionTimeMs}ms. Oficina ${summary.officeId}. Evaluadas: ${summary.totalEvaluated}, Deltas enviados: ${summary.liveWritesExecuted}, Omitidas: ${summary.omittedCount}`,
      );
    } catch (err: any) {
      const detail =
        (err && typeof err.message === 'string' && err.message.trim()) ||
        String(err) ||
        'error desconocido';
      this.logger.error(`[STOCK CRON] Error en sincronización de stock: ${detail}`, err?.stack);
    } finally {
      this.isRunning = false;
    }
  }

  // Método manual para invocar desde el Dashboard
  async triggerManualSync(mode?: 'shadow' | 'live') {
    return this.syncUseCase.execute({
      mode: mode || this.resolveMode(),
    });
  }
}
