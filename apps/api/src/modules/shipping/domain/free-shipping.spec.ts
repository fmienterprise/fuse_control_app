import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  decideShippingPayment,
  FREE_SHIPPING_THRESHOLD_PEN,
  isFreeShippingOrder,
  LIMA_FREIGHT_PEN,
  PROVINCIA_FREIGHT_PEN,
} from './free-shipping';

/**
 * F5 hallazgo #3 — el umbral de envío gratis (S/ 500.00) estaba duplicado en
 * `apps/web …/sales/view/page.tsx` (`qualifiesFreeShipping` / `isFreeShipping`
 * con `>= 500`). Este spec fija la regla en el dominio y la paridad con la
 * única regla que el servidor ya aplicaba (`shipment-mapper.service.ts`).
 */
describe('free-shipping (F5 hallazgo #3 — el umbral lo posee el backend)', () => {
  describe('regla heredada del servidor: gratis desde S/ 500.00', () => {
    it('expone el umbral y las tarifas estándar de la regla', () => {
      expect(FREE_SHIPPING_THRESHOLD_PEN).toBe(500);
      expect(LIMA_FREIGHT_PEN).toBe(12.0);
      expect(PROVINCIA_FREIGHT_PEN).toBe(17.0);
    });

    it('califica desde el umbral exacto (>= 500), no por encima', () => {
      expect(isFreeShippingOrder(500)).toBe(true);
      expect(isFreeShippingOrder('500.00')).toBe(true);
      expect(isFreeShippingOrder(1000)).toBe(true);
      expect(isFreeShippingOrder(499.99)).toBe(false);
      expect(isFreeShippingOrder('499.99')).toBe(false);
      expect(isFreeShippingOrder(0)).toBe(false);
    });

    it('lo no numérico nunca califica (misma guarda que Number(x) || 0)', () => {
      expect(isFreeShippingOrder(null)).toBe(false);
      expect(isFreeShippingOrder(undefined)).toBe(false);
      expect(isFreeShippingOrder('')).toBe(false);
      expect(isFreeShippingOrder('abc')).toBe(false);
      expect(isFreeShippingOrder(Number.NaN)).toBe(false);
    });

    it('shipment-mapper delega la regla en el dominio (fuente única, sin umbral propio)', () => {
      const mapperSource = readFileSync(
        join(__dirname, '..', 'infrastructure', 'shipment-mapper.service.ts'),
        'utf8',
      );
      expect(mapperSource).toContain("from '../domain/free-shipping'");
      expect(mapperSource).not.toMatch(/>=\s*500\b/);
      expect(mapperSource).not.toMatch(/\b12\.0\b/);
      expect(mapperSource).not.toMatch(/\b17\.0\b/);
    });
  });

  describe('decideShippingPayment (campos que viajan en el DTO de ventas)', () => {
    const shippingLine = [{ isShippingService: true, shopifyUnitPricePen: '12.00', quantity: 1 }];

    it('flete cobrado → PREPAID, no gratis y con el importe cobrado', () => {
      expect(
        decideShippingPayment({
          orderGrossPen: '159.00',
          paidShippingAmountPen: 12,
          hasShippingLine: shippingLine.length > 0,
        }),
      ).toEqual({
        shippingPaymentMode: 'PREPAID',
        isFreeShipping: false,
        paidShippingAmountPen: 12,
      });
    });

    it('línea a S/ 0.00 en pedido >= S/ 500 → PREPAID + envío gratis', () => {
      expect(
        decideShippingPayment({
          orderGrossPen: '500.00',
          paidShippingAmountPen: 0,
          hasShippingLine: true,
        }),
      ).toEqual({
        shippingPaymentMode: 'PREPAID',
        isFreeShipping: true,
        paidShippingAmountPen: 0,
      });
    });

    it('línea a S/ 0.00 en pedido < S/ 500 → DESTINATION y NO gratis (PAGAR EN AGENCIA)', () => {
      expect(
        decideShippingPayment({
          orderGrossPen: '159.00',
          paidShippingAmountPen: 0,
          hasShippingLine: true,
        }),
      ).toEqual({
        shippingPaymentMode: 'DESTINATION',
        isFreeShipping: false,
        paidShippingAmountPen: 0,
      });
    });

    it('sin línea de envío el pedido NUNCA es gratis, aunque supere el umbral', () => {
      expect(
        decideShippingPayment({
          orderGrossPen: '900.00',
          paidShippingAmountPen: 0,
          hasShippingLine: false,
        }),
      ).toEqual({
        shippingPaymentMode: 'DESTINATION',
        isFreeShipping: false,
        paidShippingAmountPen: 0,
      });
    });

    it('importe no finito se trata como 0 (nunca PREPAID por artefacto)', () => {
      expect(
        decideShippingPayment({
          orderGrossPen: '159.00',
          paidShippingAmountPen: Number.NaN,
          hasShippingLine: true,
        }),
      ).toEqual({
        shippingPaymentMode: 'DESTINATION',
        isFreeShipping: false,
        paidShippingAmountPen: 0,
      });
    });
  });
});
