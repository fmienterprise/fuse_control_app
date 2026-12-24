/**
 * Harness compartido por los specs split de shipment-mapper (G-06):
 * fábrica de órdenes del journal, Prisma mock con el dispatch EXACTO por
 * SQL de cada describe original y source mock de destinos.
 */

export interface ShipmentPrismaQueryOpts {
  audits?: any[];
  deliveryChoices?: any[];
  guides?: any[];
  carriers?: any[];
  customerAddress?: any[];
  fraudHold?: any[];
}

/**
 * Prisma mock: despacha cada consulta cruda por su SQL en el MISMO orden que
 * los describes originales (T28: audit_logs → delivery_mode IS NOT NULL →
 * shipping_security_code → shipping_carrier IS NOT NULL; S3: shipping_carrier
 * IS NOT NULL → customer_address; HU-007: fraud_hold). Las ramas sin opts
 * devuelven [] — el comportamiento exacto del mockOriginal de T23/T28.
 */
export const makePrisma = (orders: any[], opts: ShipmentPrismaQueryOpts = {}) => ({
  orderJournal: { findMany: jest.fn().mockResolvedValue(orders) },
  $queryRaw: jest.fn((strings: TemplateStringsArray) => {
    const sql = strings.join(' ');
    if (sql.includes('audit_logs')) return opts.audits ?? [];
    if (sql.includes('delivery_mode IS NOT NULL')) return opts.deliveryChoices ?? [];
    if (sql.includes('shipping_security_code')) return opts.guides ?? [];
    if (sql.includes('shipping_carrier IS NOT NULL')) return opts.carriers ?? [];
    if (sql.includes('customer_address')) return opts.customerAddress ?? [];
    if (sql.includes('fraud_hold')) return opts.fraudHold ?? [];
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
