import {
  INVALID_CARRIER_MESSAGE,
  carrierSwitchAuditText,
  carrierSwitchRejection,
  carrierSwitchSuccessMessage,
  parseRequestedCarrier,
  quoteCarrierNotExposedMessage,
} from './carrier-switch';

describe('domain/carrier-switch — cambio de courier antes de emitir (T28)', () => {
  it('solo acepta shalom u olva, normalizados', () => {
    expect(parseRequestedCarrier(' Shalom ')).toBe('shalom');
    expect(parseRequestedCarrier('OLVA')).toBe('olva');
    expect(parseRequestedCarrier('dhl')).toBeNull();
    expect(parseRequestedCarrier(undefined)).toBeNull();
    expect(INVALID_CARRIER_MESSAGE).toBe("carrier inválido: use 'shalom' u 'olva'.");
  });

  it('recojo en tienda → no lleva courier de paquetería', () => {
    const rejection = carrierSwitchRejection({
      orderNumber: '#1744',
      documentTypeId: 51,
      delivery_mode: null,
    });
    expect(rejection).toBe('#1744 es recojo en tienda: no lleva courier de paquetería.');
  });

  it('guía ya emitida → FUSE jamás cambia la courier de una guía existente', () => {
    const rejection = carrierSwitchRejection({
      orderNumber: '#1731',
      documentTypeId: 50,
      shipping_carrier: 'shalom',
      shipping_guide_number: '106612405',
    });
    expect(rejection).toBe(
      '#1731 ya tiene la guía 106612405 emitida con Shalom Pro: FUSE no cambia la courier de una guía existente.',
    );
  });

  it('pedido shippable sin guía → no hay rechazo', () => {
    expect(
      carrierSwitchRejection({
        orderNumber: '#1731',
        documentTypeId: 50,
        shipping_carrier: 'olva',
        shipping_guide_number: '   ',
      }),
    ).toBeNull();
  });

  it('mensajes de éxito/auditoría en es-PE con el nombre de negocio', () => {
    expect(carrierSwitchAuditText('olva')).toBe(
      'Courier cambiada a Olva Courier — guía pendiente de emisión',
    );
    expect(carrierSwitchSuccessMessage('shalom')).toBe(
      'Transportista cambiado exitosamente a Shalom Pro',
    );
  });

  it('el cotizador expuesto es SOLO el oficial de Olva', () => {
    expect(quoteCarrierNotExposedMessage('dhl')).toBe(
      'El cotizador oficial de — no está expuesto en esta ruta: POST /api/shipping/quote cotiza OLVA con su tarifario oficial.',
    );
    expect(quoteCarrierNotExposedMessage('shalom')).toContain('Shalom Pro');
  });
});
