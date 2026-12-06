import {
  OrderIngestionStateMachine,
  InvalidStateTransitionException,
} from './order-ingestion-state-machine';
import { OrderState } from '@fuse/shared-types';

describe('OrderIngestionStateMachine (TDD Suite — Máquina de Estados Anti-Duplicados / RES-003)', () => {
  let sm: OrderIngestionStateMachine;

  beforeEach(() => {
    sm = new OrderIngestionStateMachine();
  });

  describe('1. Transiciones del Camino Feliz', () => {
    it('debe permitir la secuencia normal: RECEIVED -> VALIDATED -> MAY_WRITE -> COMPLETED', () => {
      let state = OrderState.RECEIVED;

      // 1. Validación de orden
      state = sm.transition(state, OrderState.VALIDATED);
      expect(state).toBe(OrderState.VALIDATED);

      // 2. Adquisición de lock previo a la llamada de red
      state = sm.transition(state, OrderState.MAY_WRITE);
      expect(state).toBe(OrderState.MAY_WRITE);

      // 3. Emisión exitosa en BSale con documentId
      state = sm.transition(state, OrderState.COMPLETED, { bsaleDocumentId: 89412 });
      expect(state).toBe(OrderState.COMPLETED);
    });

    it('debe exigir bsaleDocumentId para poder transicionar a COMPLETED', () => {
      expect(() => {
        sm.transition(OrderState.MAY_WRITE, OrderState.COMPLETED, { bsaleDocumentId: null as any });
      }).toThrow('COMPLETED_REQUIRES_BSALE_DOC_ID');
    });
  });

  describe('2. Manejo de Excepciones de Identidad y Bandeja REVIEW', () => {
    it('debe permitir transicionar a REVIEW_REQUIRED desde RECEIVED ante DNI inválido', () => {
      const state = sm.transition(OrderState.RECEIVED, OrderState.REVIEW_REQUIRED, {
        reasonCode: 'IDENTITY_MISMATCH',
      });
      expect(state).toBe(OrderState.REVIEW_REQUIRED);
    });

    it('debe permitir transicionar de REVIEW_REQUIRED a VALIDATED tras corrección humana en Dashboard', () => {
      const state = sm.transition(OrderState.REVIEW_REQUIRED, OrderState.VALIDATED);
      expect(state).toBe(OrderState.VALIDATED);
    });
  });

  describe('3. Protección Estricta contra Duplicados ante Timeouts (Regla Anti-Doble-POST)', () => {
    it('debe transicionar obligatoriamente a RECONCILING ante timeout en MAY_WRITE', () => {
      const state = sm.transition(OrderState.MAY_WRITE, OrderState.RECONCILING, {
        reasonCode: 'POST_AMBIGUOUS_TIMEOUT',
      });
      expect(state).toBe(OrderState.RECONCILING);
    });

    it('PROHIBIDO: jamás permitir reintentar directamente el POST desde MAY_WRITE sin pasar por RECONCILING', () => {
      expect(() => {
        sm.transition(OrderState.MAY_WRITE, OrderState.VALIDATED);
      }).toThrow(InvalidStateTransitionException);
    });

    it('debe permitir pasar de RECONCILING a COMPLETED si la reconciliación encuentra el salesId en BSale', () => {
      const state = sm.transition(OrderState.RECONCILING, OrderState.COMPLETED, {
        bsaleDocumentId: 89412,
      });
      expect(state).toBe(OrderState.COMPLETED);
    });

    it('debe permitir pasar de RECONCILING a VALIDATED únicamente si se verificó la ausencia del documento en BSale', () => {
      const state = sm.transition(OrderState.RECONCILING, OrderState.VALIDATED, {
        absenceVerified: true,
      });
      expect(state).toBe(OrderState.VALIDATED);
    });

    it('debe rechazar pasar de RECONCILING a VALIDATED si no se certificó la ausencia verificada', () => {
      expect(() => {
        sm.transition(OrderState.RECONCILING, OrderState.VALIDATED, { absenceVerified: false });
      }).toThrow('RECONCILING_REQUIRES_VERIFIED_ABSENCE');
    });
  });

  describe('4. Inmutabilidad de Estados Finales', () => {
    it('el estado COMPLETED es inmutable y no puede transicionar a ningún otro estado', () => {
      expect(() => {
        sm.transition(OrderState.COMPLETED, OrderState.VALIDATED);
      }).toThrow(InvalidStateTransitionException);

      expect(() => {
        sm.transition(OrderState.COMPLETED, OrderState.MAY_WRITE);
      }).toThrow(InvalidStateTransitionException);
    });
  });
});
