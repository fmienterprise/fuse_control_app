/**
 * Auto-recuperación acotada de la bandeja de revisión (HU-004) — módulo
 * extraído de `emit-pending-orders.use-case.ts` (G-06): las órdenes en
 * REVIEW_REQUIRED por un fallo sistémico/config vuelven UNA vez a VALIDATED
 * (máx. 3 intentos) cuando el disparo es manual o EMISSION_AUTO_RETRY está
 * activo. Recibe sus dependencias por parámetro; sin estado propio.
 */
import { Logger } from '@nestjs/common';
import { OrderState } from '@fuse/shared-types';
import { ISalesEmitConfigPort } from '../../../../shared/ports/sales-emit-config.port';
import { OrderIngestionStateMachine } from '../../domain/order-ingestion-state-machine';
import {
  EmissionActorContext,
  IEmissionJournalRepository,
  MAX_AUTO_RETRY_ATTEMPTS,
  isRetryableEmissionError,
} from './emit-pending-orders.contracts';

export interface ReviewRecoveryDeps {
  repo: IEmissionJournalRepository;
  stateMachine: OrderIngestionStateMachine;
  emitConfig?: ISalesEmitConfigPort;
  logger: Logger;
}

  /**
   * Auto-recuperación acotada (HU-004): órdenes en REVIEW_REQUIRED por un
   * fallo de emisión sistémico/config vuelven UNA vez a VALIDATED (máx. 3
   * intentos por orden, contador en reviewContext) para reintentar emisión.
   * La transición REVIEW_REQUIRED → VALIDATED es legal en la máquina de estados.
   */export async function recoverRetryableReviews(
  deps: ReviewRecoveryDeps,
  ctx: EmissionActorContext,
): Promise<number> {
    // PAUSA (decisión del usuario 21/11): el auto-reintento automático está DESACTIVADO
    // por defecto (cron → EMISSION_AUTO_RETRY off). Motivo: reintentaba cada 5 min contra
    // una configuración/instancia BSale pendiente y llenaba la bandeja de errores.
    // Excepción: el disparo MANUAL (POST /api/sales/emit-pending, ctx.manual) es una
    // acción humana explícita y sí recupera los reintentables de una vez.
    if (!ctx.manual && !deps.emitConfig?.isAutoRetryEnabled()) {
      return 0;
    }
    let recovered = 0;

    try {
      const reviewOrders = await deps.repo.findReviewRequired();

      for (const order of reviewOrders) {
        if (!isRetryableEmissionError(order.errorCode)) continue;

        const attempts = Number(order.reviewContext?.autoRetryAttempts ?? 0);
        if (attempts >= MAX_AUTO_RETRY_ATTEMPTS) {
          deps.logger.warn(
            `[EMIT] ${order.orderNumber}: tope de ${MAX_AUTO_RETRY_ATTEMPTS} auto-reintentos alcanzado (${order.errorCode}). Requiere intervención.`,
          );
          continue;
        }

        try {
          const next = deps.stateMachine.transition(order.state, OrderState.VALIDATED);
          await deps.repo.saveState(order.id, next, {
            errorCode: null,
            reviewContext: {
              ...(order.reviewContext ?? {}),
              source: 'SALE_EMISSION_FAILED',
              errorCode: order.errorCode,
              autoRetryAttempts: attempts + 1,
              lastAutoRetryAt: new Date().toISOString(),
            },
          });
          recovered++;
          deps.logger.log(
            `[EMIT] ↻ ${order.orderNumber}: auto-recuperada a VALIDATED ` +
              `(intento ${attempts + 1}/${MAX_AUTO_RETRY_ATTEMPTS}) por ${order.errorCode}.`,
          );
        } catch (err: any) {
          deps.logger.error(
            `[EMIT] ↻ ${order.orderNumber}: no se pudo recuperar (${err?.message || err}).`,
          );
        }
      }
    } catch (err: any) {
      deps.logger.error(`[EMIT] Auto-recuperación falló: ${err?.message || err}`);
    }

    if (recovered > 0) {
      deps.logger.log(
        `[EMIT] ↻ ${recovered} orden(es) devueltas a VALIDATED para reintentar emisión.`,
      );
    }
    void ctx;
    return recovered;
}
