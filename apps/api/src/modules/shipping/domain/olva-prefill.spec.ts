import {
  pickupPinFor,
  receiverDocumentType,
  resolveDeliveryType,
  roundDeclaredValuePen,
  senderDocumentType,
  splitReceiverName,
  stripPeruPhonePrefix,
} from './olva-prefill';

describe('domain/olva-prefill — datos saneados para la extensión fuse-x-olva (S8/T8a)', () => {
  it('documento del remitente: 8 dígitos → DNI, el resto → RUC', () => {
    expect(senderDocumentType('12345678')).toBe('DNI');
    expect(senderDocumentType('20611213388')).toBe('RUC');
    expect(senderDocumentType('')).toBe('RUC');
  });

  it('documento del receptor: 11 → RUC, 8 o vacío → DNI, resto → CE', () => {
    expect(receiverDocumentType('71234567890')).toBe('RUC');
    expect(receiverDocumentType('71234567')).toBe('DNI');
    expect(receiverDocumentType('')).toBe('DNI');
    expect(receiverDocumentType('12345')).toBe('CE');
  });

  it('nombre completo → nombres y apellidos (los 2 últimos tokens)', () => {
    expect(splitReceiverName('Ana Maria Perez Gomez')).toEqual({
      firstNames: 'Ana Maria',
      lastName: 'Perez Gomez',
    });
    expect(splitReceiverName('Ana Gomez')).toEqual({ firstNames: 'Ana', lastName: 'Gomez' });
    expect(splitReceiverName('Prince')).toEqual({ firstNames: 'Prince', lastName: '' });
  });

  it('teléfono sin prefijo +51 (Shalom exige 9 dígitos)', () => {
    expect(stripPeruPhonePrefix('+51 987 654 321')).toBe('987 654 321');
    expect(stripPeruPhonePrefix('987654321')).toBe('987654321');
  });

  it('valor declarado redondeado a 2 decimales; sin valor real → 0', () => {
    expect(roundDeclaredValuePen(149.996)).toBe(150);
    expect(roundDeclaredValuePen(149.9)).toBe(149.9);
    expect(roundDeclaredValuePen(0)).toBe(0);
    expect(roundDeclaredValuePen(Number.NaN)).toBe(0);
  });

  it('modalidad: solo courier_branch es tienda/agente (O)', () => {
    expect(resolveDeliveryType('courier_branch')).toBe('O');
    expect(resolveDeliveryType('home_delivery')).toBe('D');
    expect(resolveDeliveryType(null)).toBe('D');
  });

  it('PIN de recojo: solo en modalidad O y si es un PIN real de 4 dígitos', () => {
    expect(pickupPinFor('O', '4827')).toBe('4827');
    expect(pickupPinFor('O', 'PTT7')).toBeNull();
    expect(pickupPinFor('D', '4827')).toBeNull();
  });
});
