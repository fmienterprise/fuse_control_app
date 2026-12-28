import {
  fraudHoldActor,
  fraudHoldAuditText,
  fraudHoldReason,
  fraudHoldResponse,
} from './fraud-hold';

describe('domain/fraud-hold — retención por contracargo (HU-007 CA-5)', () => {
  const user = { id: 'u1', fullName: 'Samir', role: 'OWNER' } as any;

  it('actor y motivo normalizados según quién ejecuta y qué se pide', () => {
    expect(fraudHoldActor(user)).toBe('Samir');
    expect(fraudHoldActor({ role: 'OPERATOR' } as any)).toBe('OPERATOR');
    expect(fraudHoldActor(undefined)).toBe('Sistema');
    expect(fraudHoldReason(true, '  Banco confirmó  ')).toBe('Banco confirmó');
    expect(fraudHoldReason(true, '   ')).toBeNull();
    expect(fraudHoldReason(false, 'ignorado')).toBeNull();
  });

  it('la respuesta refleja lo PERSISTIDO, nunca el eco del request', () => {
    const held = fraudHoldResponse(
      {
        fraud_hold: true,
        fraud_hold_reason: 'Contracargo',
        fraud_hold_by: 'Samir',
        fraud_hold_at: '2026-12-01T10:00:00.000Z',
        fraud_hold_released_by: null,
        fraud_hold_released_at: null,
      },
      true,
    );
    expect(held.fraudHold).toBe(true);
    expect(held.fraudHoldReason).toBe('Contracargo');
    expect(held.message).toBe(
      'Pedido en retención por contracargo: no se emite guía ni se despacha hasta liberarlo.',
    );

    const released = fraudHoldResponse({ fraud_hold: false }, false);
    expect(released.fraudHold).toBe(false);
    expect(released.fraudHoldReleasedBy).toBeNull();
    expect(released.message).toBe(
      'Retención por contracargo liberada: el pedido vuelve a su flujo normal.',
    );
  });

  it('texto de auditoría honesto con y sin motivo', () => {
    expect(fraudHoldAuditText(true, 'Banco')).toBe('Retención por contracargo aplicada — Banco');
    expect(fraudHoldAuditText(true, null)).toBe('Retención por contracargo aplicada');
    expect(fraudHoldAuditText(false, null)).toBe(
      'Retención por contracargo liberada — el pedido vuelve a su flujo normal',
    );
  });
});
