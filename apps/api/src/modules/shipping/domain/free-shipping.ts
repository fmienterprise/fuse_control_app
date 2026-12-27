/**
 * F5 hallazgo #3 — el pago del flete lo decide el BACKEND.
 *
 * El umbral de envío gratis (S/ 500.00) estaba duplicado en el navegador
 * (`apps/web …/sales/view/page.tsx`: `qualifiesFreeShipping` e `isFreeShipping`
 * con `>= 500`) mientras la API ya lo aplicaba en `shipment-mapper.service.ts`.
 * El dominio pasa a ser la única fuente de la regla: el mapper importa estas
 * constantes y estas funciones, y las queries de ventas componen desde aquí
 * los campos del DTO (`shippingPaymentMode`, `isFreeShipping`,
 * `paidShippingAmountPen`, `hasShippingPaymentInfo`) que la vista solo muestra.
 *
 * Auditoría L17 #3/#17 — `paidShippingAmountPen` es la ÚNICA fuente del monto
 * de flete pagado: la Σ que el front recalculaba (`paidShippingLinesAmountPen`
 * = Σ líneas de envío × cantidad − descuento asignado, page.tsx:3531-3543) es
 * EXACTAMENTE `sumShippingServiceLines` del backend, y `effectiveShippingPaymentMode`
 * (page.tsx:3556-3558) se deriva de estos campos del DTO SIN recomputar:
 * la V2 jamás vuelve a sumar fletes ni a aplicar el umbral en el navegador.
 *
 * Regla heredada, portada VERBATIM de `shipment-mapper.service.ts`
 * (`const isFreeByThreshold = orderTotalNum >= 500` con `Number(x) || 0`):
 * el flete es gratis cuando el total del pedido llega al umbral; si no,
 * tarifa estándar Lima y Callao S/ 12.00 y provincia S/ 17.00.
 *
 * Módulo puro: datos + consultas. Sin I/O, sin Nest, sin Prisma.
 */

/** S/ 500.00 — umbral de envío gratis (regla de Shopify). */
export const FREE_SHIPPING_THRESHOLD_PEN = 500;

/** Tarifa estándar Lima y Callao cuando el pedido NO califica. */
export const LIMA_FREIGHT_PEN = 12.0;

/** Tarifa estándar provincia cuando el pedido NO califica. */
export const PROVINCIA_FREIGHT_PEN = 17.0;

/** Quién paga el flete: FUSE por adelantado o el destinatario al recoger. */
export type ShippingPaymentMode = 'PREPAID' | 'DESTINATION';

/** Campos del DTO de venta que resuelven el pago del flete (los muestra el front). */
export interface ShippingPaymentDecision {
  shippingPaymentMode: ShippingPaymentMode;
  /** Línea de envío a S/ 0.00 en un pedido que califica (>= umbral). */
  isFreeShipping: boolean;
  /** Importe cobrado por las líneas de servicio de envío (0 sin línea). */
  paidShippingAmountPen: number;
  /**
   * L17 #3/#17 — ¿hay al menos una línea de servicio de envío?
   * (`shippingLines.length > 0` del front, page.tsx:3546): el DTO lo publica
   * para que la V2 derive `effectiveShippingPaymentMode` sin recalcular nada.
   */
  hasShippingPaymentInfo: boolean;
}

export interface ShippingPaymentSource {
  orderGrossPen: unknown;
  paidShippingAmountPen: number;
  /** ¿Existe al menos una línea de servicio de envío en el pedido? */
  hasShippingLine: boolean;
}

/**
 * El pedido califica para envío gratis: `Number(grossTotalPen) || 0 >= 500`.
 * La misma guarda numérica que usaba el mapper (Decimal de Prisma, string
 * serializado o número pasan igual; lo no numérico aporta 0 y no califica).
 */
export function isFreeShippingOrder(orderGrossPen: unknown): boolean {
  return (Number(orderGrossPen) || 0) >= FREE_SHIPPING_THRESHOLD_PEN;
}

/**
 * Resuelve el pago del flete de un pedido para el DTO de ventas.
 *
 * - `paidShippingAmountPen > 0` → el cliente ya pagó el flete (PREPAID);
 * - línea a S/ 0.00 en pedido que califica → envío gratis (PREPAID);
 * - sin línea o por debajo del umbral → paga en destino/agencia (DESTINATION),
 *   que es el caso «PAGAR EN AGENCIA»: una línea a S/ 0.00 en un pedido
 *   barato NO es envío gratis.
 *
 * Nunca se infiere el pago de `grossTotal − productos`: esa diferencia no es
 * flete («la UI no debe decir no pagado» ni «pagado» sin la línea real).
 */
export function decideShippingPayment(source: ShippingPaymentSource): ShippingPaymentDecision {
  const paidShippingAmountPen = Number(source.paidShippingAmountPen) || 0;
  const isFreeShipping =
    source.hasShippingLine &&
    paidShippingAmountPen === 0 &&
    isFreeShippingOrder(source.orderGrossPen);
  const shippingPaymentMode: ShippingPaymentMode =
    paidShippingAmountPen > 0 || isFreeShipping ? 'PREPAID' : 'DESTINATION';
  return {
    shippingPaymentMode,
    isFreeShipping,
    paidShippingAmountPen,
    hasShippingPaymentInfo: source.hasShippingLine === true,
  };
}
