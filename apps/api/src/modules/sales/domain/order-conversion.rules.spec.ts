import {
  pickupConversionRejection,
  shippingConversionRejection,
} from './order-conversion.rules';

describe('shippingConversionRejection (RT 49 → Envío 50)', () => {
  const order = (documentTypeId: number | null) => ({
    orderNumber: '#1801',
    documentTypeId,
  });

  it('acepta el recojo Web 49', () => {
    expect(shippingConversionRejection(order(49))).toBeNull();
  });

  it('rechaza BSale Redes (51) con el mensaje operativo exacto', () => {
    expect(shippingConversionRejection(order(51))).toMatch(
      /^BSALE_REDES_USE_OPERATIONAL_SWITCH: la orden #1801 es de BSale Redes \(doc 51\)/,
    );
    expect(shippingConversionRejection(order(51))).toContain('TK05');
  });

  it('rechaza documentos que ya son envío (50/45)', () => {
    expect(shippingConversionRejection(order(50))).toBe(
      'ALREADY_SHIPPING: la orden #1801 ya es un envío (documento 50).',
    );
    expect(shippingConversionRejection(order(45))).toBe(
      'ALREADY_SHIPPING: la orden #1801 ya es un envío (documento 45).',
    );
  });

  it('rechaza cualquier otro tipo de documento con INVALID_DOCUMENT_TYPE', () => {
    expect(shippingConversionRejection(order(52))).toMatch(
      /^INVALID_DOCUMENT_TYPE: la orden #1801 tiene tipo de documento 52/,
    );
    expect(shippingConversionRejection(order(null))).toMatch(/^INVALID_DOCUMENT_TYPE/);
  });
});

describe('pickupConversionRejection (Envío 50 → RT 49)', () => {
  const order = (documentTypeId: number | null) => ({
    orderNumber: '#1811',
    documentTypeId,
  });

  it('acepta el envío Web 50', () => {
    expect(pickupConversionRejection(order(50))).toBeNull();
  });

  it('rechaza BSale Redes (45) con el mensaje operativo exacto', () => {
    expect(pickupConversionRejection(order(45))).toMatch(
      /^BSALE_REDES_USE_OPERATIONAL_SWITCH: la orden #1811 es de BSale Redes \(doc 45\)/,
    );
    expect(pickupConversionRejection(order(45))).toContain('TK09');
  });

  it('rechaza recojos ya existentes (49/51) con ALREADY_PICKUP', () => {
    expect(pickupConversionRejection(order(49))).toBe(
      'ALREADY_PICKUP: la orden #1811 ya es un recojo en tienda (documento RT 49/51).',
    );
    expect(pickupConversionRejection(order(51))).toMatch(/^ALREADY_PICKUP/);
  });

  it('rechaza cualquier otro tipo de documento con INVALID_DOCUMENT_TYPE', () => {
    expect(pickupConversionRejection(order(44))).toMatch(
      /^INVALID_DOCUMENT_TYPE: la orden #1811 tiene tipo de documento 44/,
    );
  });
});
