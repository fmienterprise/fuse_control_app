/**
 * Harness compartido por los specs split de shipment-mapper (G-06):
 * fábrica de órdenes del journal, Prisma mock con el dispatch EXACTO por
 * SQL de cada describe original y source mock de destinos.
 *
 * Fase 3 (T5): guías/couriers/contacto/retención salen del modelo tipado
 * `orders` + `order_shipments`, así que el harness convierte los fixtures
 * (con la MISMA data legada) a filas tipadas cruzadas por `salesId`; el SQL
 * crudo que permanece es solo el que el producto conserva a propósito
 * (elección de entrega §4.1 y eventos de audit_logs).
 */

export interface ShipmentPrismaQueryOpts {
  audits?: any[];
  deliveryChoices?: any[];
  guides?: any[];
  carriers?: any[];
  customerAddress?: any[];
  fraudHold?: any[];
}

/** emptyToNull del espejo (mismo criterio que dual-write-orders.service). */
const emptyToNull = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
};

/** Mapa §4.2 de courier codes → el par tipado (courierVerificationCode/pickupPin). */
const forwardCourierCodes = (
  securityRaw: unknown,
  claveRaw: unknown,
  carrier: string | null,
): { courierVerificationCode: string | null; pickupPin: string | null } => {
  const security = emptyToNull(securityRaw);
  const clave = emptyToNull(claveRaw);
  if (security === null) return { courierVerificationCode: null, pickupPin: clave };
  if (carrier === 'shalom' || clave !== null) {
    return { courierVerificationCode: security, pickupPin: clave };
  }
  if (/^[0-9]{4}$/.test(security)) {
    return { courierVerificationCode: null, pickupPin: security };
  }
  return { courierVerificationCode: security, pickupPin: null };
};

/**
 * Convierte los fixtures legados (misma data) en filas tipadas
 * `orders` + `order_shipments` indexadas por `salesId`, que es como la
 * lectura real del producto cruza `orders_journal` con el modelo tipado.
 */
const toTypedRows = (orders: any[], opts: ShipmentPrismaQueryOpts): any[] => {
  const salesIdById = new Map<string, string>(
    orders.map((order) => [String(order.id), String(order.salesId)]),
  );
  const rowsBySalesId = new Map<string, any>();
  const rowFor = (legacyId: string): any | null => {
    const salesId = salesIdById.get(String(legacyId));
    if (!salesId) return null;
    if (!rowsBySalesId.has(salesId)) {
      rowsBySalesId.set(salesId, {
        salesId,
        isFraudHeld: false,
        fraudHoldMeta: null,
        customerPhone: null,
        shipment: null,
      });
    }
    return rowsBySalesId.get(salesId);
  };
  const shipmentOf = (row: any): any => {
    row.shipment ??= {
      flowState: null,
      carrier: null,
      guideNumber: null,
      courierVerificationCode: null,
      pickupPin: null,
      destination: null,
      quote: null,
    };
    return row.shipment;
  };

  for (const guide of opts.guides ?? []) {
    const row = rowFor(guide.id);
    if (!row) continue;
    const shipment = shipmentOf(row);
    shipment.flowState = guide.shipping_flow_state ?? null;
    if (guide.shipping_carrier !== undefined) shipment.carrier = guide.shipping_carrier ?? null;
    if (guide.shipping_guide_number !== undefined) {
      shipment.guideNumber = guide.shipping_guide_number ?? null;
    }
    const codes = forwardCourierCodes(
      guide.shipping_security_code ?? null,
      guide.shipping_shalom_clave ?? null,
      shipment.carrier,
    );
    shipment.courierVerificationCode = codes.courierVerificationCode;
    shipment.pickupPin = codes.pickupPin;
  }
  for (const carrier of opts.carriers ?? []) {
    const row = rowFor(carrier.id);
    if (!row) continue;
    shipmentOf(row).carrier = carrier.shipping_carrier ?? null;
  }
  for (const contact of opts.customerAddress ?? []) {
    const row = rowFor(contact.id);
    if (!row) continue;
    row.customerPhone = contact.customer_phone ?? null;
    const shipment = shipmentOf(row);
    shipment.destination = {
      address: contact.customer_address ?? null,
      district: contact.customer_district ?? null,
      province: contact.customer_province ?? null,
    };
    shipment.quote = { carrierHint: contact.customer_carrier_hint ?? null };
  }
  for (const fraud of opts.fraudHold ?? []) {
    const row = rowFor(fraud.id);
    if (!row) continue;
    row.isFraudHeld = fraud.fraud_hold === true;
    row.fraudHoldMeta =
      fraud.fraud_hold_reason ?? null
        ? { reason: fraud.fraud_hold_reason ?? null }
        : null;
  }
  return [...rowsBySalesId.values()];
};

/**
 * Prisma mock: el modelo tipado alimenta guías/couriers/contacto/retención
 * y el SQL crudo despacha SOLO lo que el producto conserva a propósito
 * (audit_logs → delivery_mode IS NOT NULL §4.1). Las ramas sin opts
 * devuelven [] — el comportamiento exacto del mockOriginal de T23/T28.
 */
export const makePrisma = (orders: any[], opts: ShipmentPrismaQueryOpts = {}) => ({
  orderJournal: { findMany: jest.fn().mockResolvedValue(orders) },
  order: { findMany: jest.fn().mockResolvedValue(toTypedRows(orders, opts)) },
  $queryRaw: jest.fn((strings: TemplateStringsArray) => {
    const sql = strings.join(' ');
    if (sql.includes('audit_logs')) return opts.audits ?? [];
    if (sql.includes('delivery_mode IS NOT NULL')) return opts.deliveryChoices ?? [];
    return [];
  }),
  $executeRaw: jest.fn().mockResolvedValue(1),
} as any);

/**
 * Orden del journal con los defaults compartidos (los mismos del makeOrder
 * original de T23); `defaults` aplica el delta por describe (p. ej. el
 * customerName de T28) antes de los overrides de cada test.
 */
export const makeOrder = (
  orderNumber: string,
  overrides: any = {},
  defaults: any = {},
) => ({
  id: `uuid-${orderNumber}`,
  salesId: `SALES-${orderNumber}`,
  orderNumber,
  state: 'COMPLETED',
  documentTypeId: 50,
  shippingServiceVariantId: 454,
  customerName: 'Cliente FUSE',
  customerDniRuc: '72471355',
  grossTotalPen: 126.65,
  createdAt: new Date('2026-11-20T10:00:00Z'),
  updatedAt: new Date('2026-11-21T10:00:00Z'),
  ...defaults,
  ...overrides,
});

export const sourceFor = (destinations: any) => ({
  getDestinations: jest.fn().mockResolvedValue(destinations),
});
