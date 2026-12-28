import { AuthUser } from '@fuse/shared-types';

/** Retención por contracargo (HU-007 CA-5): actor + motivo normalizados. */
export function fraudHoldActor(user?: AuthUser): string {
  return String(user?.fullName || user?.role || 'Sistema');
}

export function fraudHoldReason(held: boolean, reason: string | undefined): string | null {
  return held ? String(reason ?? '').trim() || null : null;
}

export interface FraudHoldPersisted {
  fraud_hold?: unknown;
  fraud_hold_reason?: unknown;
  fraud_hold_by?: unknown;
  fraud_hold_at?: unknown;
  fraud_hold_released_by?: unknown;
  fraud_hold_released_at?: unknown;
}

/** Respuesta honesta: lo PERSISTIDO, nunca el eco del request. */
export function fraudHoldResponse(
  persisted: FraudHoldPersisted,
  held: boolean,
): {
  fraudHold: boolean;
  fraudHoldReason: string | null;
  fraudHoldBy: string | null;
  fraudHoldAt: Date | string | null;
  fraudHoldReleasedBy: string | null;
  fraudHoldReleasedAt: Date | string | null;
  message: string;
} {
  return {
    fraudHold: persisted.fraud_hold === true,
    fraudHoldReason: (persisted.fraud_hold_reason as string | null) ?? null,
    fraudHoldBy: (persisted.fraud_hold_by as string | null) ?? null,
    fraudHoldAt: (persisted.fraud_hold_at as Date | string | null) ?? null,
    fraudHoldReleasedBy: (persisted.fraud_hold_released_by as string | null) ?? null,
    fraudHoldReleasedAt: (persisted.fraud_hold_released_at as Date | string | null) ?? null,
    message: held
      ? 'Pedido en retención por contracargo: no se emite guía ni se despacha hasta liberarlo.'
      : 'Retención por contracargo liberada: el pedido vuelve a su flujo normal.',
  };
}

/** Texto de historial de la auditoría (es-PE). */
export function fraudHoldAuditText(held: boolean, reason: string | null): string {
  return held
    ? `Retención por contracargo aplicada${reason ? ` — ${reason}` : ''}`
    : 'Retención por contracargo liberada — el pedido vuelve a su flujo normal';
}
