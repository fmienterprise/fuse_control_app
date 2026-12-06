import { OrderState } from '@fuse/shared-types';

export class InvalidStateTransitionException extends Error {
  constructor(from: OrderState, to: OrderState, message?: string) {
    super(
      message ||
        `Transición de estado inválida: no se permite transicionar de [${from}] a [${to}]`,
    );
    this.name = 'InvalidStateTransitionException';
  }
}

export interface TransitionContext {
  bsaleDocumentId?: number | null;
  reasonCode?: string;
  absenceVerified?: boolean;
}

/**
 * Máquina de Estados Transaccional de Ingesta de Ventas
 * Rescata y formaliza las reglas de emisión y reconciliación de la laptop ASUS (RES-003):
 * 1. Prohíbe cualquier doble POST tras un timeout o respuesta ambigua.
 * 2. Exige verificación en BSale por salesId o ausencia confirmada antes de permitir reintentos.
 * 3. Garantiza inmutabilidad del estado COMPLETED.
 */
export class OrderIngestionStateMachine {
  private static readonly ALLOWED_TRANSITIONS: Record<OrderState, OrderState[]> = {
    [OrderState.RECEIVED]: [OrderState.VALIDATED, OrderState.REVIEW_REQUIRED, OrderState.FAILED],
    [OrderState.VALIDATED]: [OrderState.MAY_WRITE, OrderState.FAILED],
    [OrderState.MAY_WRITE]: [OrderState.COMPLETED, OrderState.RECONCILING, OrderState.FAILED],
    [OrderState.RECONCILING]: [OrderState.COMPLETED, OrderState.VALIDATED, OrderState.REVIEW_REQUIRED, OrderState.FAILED],
    [OrderState.REVIEW_REQUIRED]: [OrderState.VALIDATED, OrderState.FAILED],
    [OrderState.COMPLETED]: [], // Estado terminal inmutable
    [OrderState.FAILED]: [OrderState.VALIDATED], // Solo reanudable por intervención
  };

  public transition(
    currentState: OrderState,
    targetState: OrderState,
    context?: TransitionContext,
  ): OrderState {
    const allowed = OrderIngestionStateMachine.ALLOWED_TRANSITIONS[currentState] || [];

    if (!allowed.includes(targetState)) {
      throw new InvalidStateTransitionException(currentState, targetState);
    }

    // Precondición 1: COMPLETED exige un ID de documento generado en BSale
    if (targetState === OrderState.COMPLETED) {
      if (!context?.bsaleDocumentId || context.bsaleDocumentId <= 0) {
        throw new Error('COMPLETED_REQUIRES_BSALE_DOC_ID');
      }
    }

    // Precondición 2: Reintentar desde RECONCILING hacia VALIDATED exige ausencia 100% verificada
    if (currentState === OrderState.RECONCILING && targetState === OrderState.VALIDATED) {
      if (context?.absenceVerified !== true) {
        throw new Error('RECONCILING_REQUIRES_VERIFIED_ABSENCE');
      }
    }

    return targetState;
  }
}
