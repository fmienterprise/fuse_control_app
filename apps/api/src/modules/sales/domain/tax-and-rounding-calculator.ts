import Decimal from 'decimal.js';

export class RoundingUnrepresentableException extends Error {
  constructor(message?: string) {
    super(
      message ||
        'El payload BSale no representa exactamente precio, descuento y total Shopify. No crear ni compensar importes.',
    );
    this.name = 'RoundingUnrepresentableException';
  }
}

export interface LineAmountsInput {
  unitPrice: number | string;
  quantity: number;
  allocatedDiscount?: number | string;
}

export interface LineAmountsResult {
  netUnitValue: number;
  discountPercent: number;
  finalTotalPen: number;
  wireGrossPen: number;
  wireDiscountPen: number;
}

// Configuración estricta de precisión arbitraria Decimal (RES-003 shopify_sale.py)
Decimal.set({ precision: 50, rounding: Decimal.ROUND_HALF_UP });
const IGV_DIVISOR = new Decimal('1.18');

function cents(val: Decimal): Decimal {
  return val.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/**
 * Calculadora de Impuestos y Redondeos Exactos (TaxAndRoundingCalculator)
 * Rescata la función line_amounts de la laptop ASUS (shopify_sale.py:32-58):
 * - Convierte precios brutos con IGV 18% a netUnitValue y porcentaje de descuento.
 * - Valida invariantes al centavo estricto (cents(wire_gross) == gross y total == gross - discount).
 * - Cero tolerancia a descuadres de centavos.
 */
export class TaxAndRoundingCalculator {
  public calculateLineAmounts(input: LineAmountsInput): LineAmountsResult {
    const price = new Decimal(input.unitPrice);
    const quantity = new Decimal(input.quantity);
    const discount = new Decimal(input.allocatedDiscount || 0);

    const gross = price.mul(quantity);

    if (quantity.lte(0) || price.lt(0) || discount.lt(0) || discount.gt(gross)) {
      throw new Error('INVALID_LINE_AMOUNT');
    }

    // net = round(price / 1.18, 12)
    const net = price.div(IGV_DIVISOR).toDecimalPlaces(12, Decimal.ROUND_HALF_UP);

    // percent = round(discount / gross * 100, 12)
    const percent = gross.gt(0)
      ? discount.div(gross).mul(100).toDecimalPlaces(12, Decimal.ROUND_HALF_UP)
      : new Decimal(0);

    // Los campos JSON hacia BSale viajan como números binarios (float)
    const fields = {
      netUnitValue: net.toNumber(),
      discountPercent: percent.toNumber(),
    };

    const wireNet = new Decimal(fields.netUnitValue);
    const wirePercent = new Decimal(fields.discountPercent);

    const wireGross = wireNet.mul(quantity).mul(IGV_DIVISOR);
    const rawDiscountedNet = wireNet.mul(quantity).mul(new Decimal(1).minus(wirePercent.div(100)));
    const total = cents(rawDiscountedNet.mul(IGV_DIVISOR));

    // Verificación de invariantes innegociables de BSale
    const isGrossMatched = cents(wireGross).equals(cents(gross));
    const isDiscountMatched = cents(wireGross.mul(wirePercent).div(100)).equals(cents(discount));
    const isTotalMatched = total.equals(cents(gross.minus(discount)));

    if (!isGrossMatched || !isDiscountMatched || !isTotalMatched) {
      throw new RoundingUnrepresentableException();
    }

    return {
      netUnitValue: fields.netUnitValue,
      discountPercent: fields.discountPercent,
      finalTotalPen: total.toNumber(),
      wireGrossPen: cents(wireGross).toNumber(),
      wireDiscountPen: cents(discount).toNumber(),
    };
  }
}
