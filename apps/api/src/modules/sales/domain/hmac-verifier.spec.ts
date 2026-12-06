import { HmacVerifier } from './hmac-verifier';
import * as crypto from 'crypto';

describe('HmacVerifier (TDD Suite — Validación Criptográfica HMAC Base64 / RES-001)', () => {
  let verifier: HmacVerifier;
  const SECRET = 'shopify_test_secret_key_12345';
  const RAW_PAYLOAD = Buffer.from(JSON.stringify({ id: 1842, financial_status: 'paid', total_price: '171.00' }));

  beforeEach(() => {
    verifier = new HmacVerifier();
  });

  it('debe validar exitosamente cuando la firma HMAC-SHA256 en Base64 es auténtica', () => {
    // Generar firma real de Shopify en Base64
    const validHmac = crypto
      .createHmac('sha256', SECRET)
      .update(RAW_PAYLOAD)
      .digest('base64');

    const isValid = verifier.verify(RAW_PAYLOAD, validHmac, SECRET);

    expect(isValid).toBe(true);
  });

  it('debe rechazar si el payload fue alterado en tránsito (ataque de manipulación)', () => {
    const validHmac = crypto
      .createHmac('sha256', SECRET)
      .update(RAW_PAYLOAD)
      .digest('base64');

    const alteredPayload = Buffer.from(
      JSON.stringify({ id: 1842, financial_status: 'paid', total_price: '1.00' }), // precio alterado
    );

    const isValid = verifier.verify(alteredPayload, validHmac, SECRET);

    expect(isValid).toBe(false);
  });

  it('debe rechazar si la firma HMAC es incorrecta o está corrupta', () => {
    const corruptedHmac = 'BVDkqV85D8y4p7U3rA3j+lgAeAfpx83HWUJvry8QiqA=';

    const isValid = verifier.verify(RAW_PAYLOAD, corruptedHmac, SECRET);

    expect(isValid).toBe(false);
  });

  it('debe rechazar si el secreto configurado es incorrecto', () => {
    const validHmac = crypto
      .createHmac('sha256', SECRET)
      .update(RAW_PAYLOAD)
      .digest('base64');

    const isValid = verifier.verify(RAW_PAYLOAD, validHmac, 'wrong_secret');

    expect(isValid).toBe(false);
  });

  it('debe rechazar de inmediato sin lanzar excepción si la cabecera o el secreto están vacíos', () => {
    expect(verifier.verify(RAW_PAYLOAD, '', SECRET)).toBe(false);
    expect(verifier.verify(RAW_PAYLOAD, null as any, SECRET)).toBe(false);
    expect(verifier.verify(RAW_PAYLOAD, 'any_hmac', '')).toBe(false);
  });
});
