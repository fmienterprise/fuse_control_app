import { digitsOnly, evaluateRecipientMatch, phoneLast9 } from './label-routing';

describe('domain/label-routing — el rótulo Olva va al pedido que corresponde (S8)', () => {
  it('solo dígitos y últimos 9 para comparar teléfonos', () => {
    expect(digitsOnly('+51 987 654 321')).toBe('51987654321');
    expect(phoneLast9('51987654321')).toBe('987654321');
  });

  it('coincidencia por teléfono (últimos 9) y por documento exacto', () => {
    expect(
      evaluateRecipientMatch({
        receiverPhone: '987 654 321',
        receiverDocument: '71234567',
        activePhone: '+51 987654321',
        activeDocument: '71234567',
      }),
    ).toEqual({ phoneMismatch: false, docMismatch: false });

    expect(
      evaluateRecipientMatch({
        receiverPhone: '911 222 333',
        receiverDocument: '70000001',
        activePhone: '987654321',
        activeDocument: '71234567',
      }),
    ).toEqual({ phoneMismatch: true, docMismatch: true });
  });

  it('datos insuficientes → se abstiene de juzgar (nunca un mismatch inventado)', () => {
    expect(
      evaluateRecipientMatch({
        receiverPhone: '12',
        receiverDocument: '12',
        activePhone: '987654321',
        activeDocument: '71234567',
      }),
    ).toEqual({ phoneMismatch: false, docMismatch: false });

    expect(
      evaluateRecipientMatch({
        receiverPhone: '',
        receiverDocument: '',
        activePhone: '',
        activeDocument: '',
      }),
    ).toEqual({ phoneMismatch: false, docMismatch: false });
  });

  it('ignora el RUC y teléfono del remitente (FUSE) cuando Olva los devuelve en data.person (incidente TK05-2040)', () => {
    expect(
      evaluateRecipientMatch({
        receiverPhone: '920593947',
        receiverDocument: '20611213388',
        activePhone: '954183382',
        activeDocument: '71876030',
        senderPhone: '920593947',
        senderDocument: '20611213388',
      }),
    ).toEqual({ phoneMismatch: false, docMismatch: false });

    // Si es otro cliente distinto al remitente, sigue detectando el mismatch real
    expect(
      evaluateRecipientMatch({
        receiverPhone: '911222333',
        receiverDocument: '70000001',
        activePhone: '954183382',
        activeDocument: '71876030',
        senderPhone: '920593947',
        senderDocument: '20611213388',
      }),
    ).toEqual({ phoneMismatch: true, docMismatch: true });
  });
});
