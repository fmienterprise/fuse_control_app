/**
 * Harness compartido por los specs split de sales-flow-actions (G-06):
 * usuario de sesión, fixture de orden con columnas añadidas por SQL plano,
 * Prisma simulado (lectura del UPDATE), utilidades de aserción SQL y doble
 * de auditoría. Los specs temáticos mantienen títulos y cuerpos verbatim.
 */
/**
 * T15 — Acciones REALES del flujo de envíos/recojos con persistencia + auditoría.
 *
 * Cada acción tiene: happy path · validaciones (nombre vacío, modalidad
 * incorrecta, guía ausente) · auditoría escrita · reflejo BSale no fatal
 * (HU-011: si el espejo falla se audita REFLECTION_PENDING y la acción local
 * NUNCA falla).
 *
 * Columnas AÑADIDAS con SQL plano (nada de prisma db push/migrate):
 *   orders_journal.shipping_flow_state · quote_bulto · quote_zona · quote_tariff_pen
 * `state` (fiscal, OrderState) JAMÁS se toca: COMPLETED es terminal.
 */
export const user = {
  id: 'user-uuid-9',
  email: 'samir@fuseapprl.com',
  fullName: 'Samir (Dirección FUSE)',
  role: 'Ow',
} as any;

export interface FlowOrderOverrides {
  id?: string;
  orderNumber?: string;
  shopifyOrderId?: string | null;
  documentTypeId?: number;
  bsaleDocumentId?: number | null;
  shipping_flow_state?: string | null;
  shipping_carrier?: string | null;
  shipping_guide_number?: string | null;
  responsibleName?: string | null;
  responsibleAt?: Date | null;
  quote_bulto?: string | null;
  quote_zona?: string | null;
  quote_tariff_pen?: string | null;
  customer_address?: string | null;
}

export const makeOrder = (overrides: FlowOrderOverrides = {}) => ({
  id: 'uuid-#1725',
  orderNumber: '#1725',
  documentTypeId: 49,
  bsaleDocumentId: 65930 as number | null,
  shipping_flow_state: null as string | null,
  shipping_carrier: null as string | null,
  shipping_guide_number: null as string | null,
  responsibleName: null as string | null,
  responsibleAt: null as Date | null,
  quote_bulto: null as string | null,
  quote_zona: null as string | null,
  quote_tariff_pen: null as string | null,
  customer_address: null as string | null,
  ...overrides,
});

/**
 * Fase 3 (T5): convierte la fixture legada de flujo (MISMA data) al par
 * tipado `orders` + `order_shipments` que las lecturas del flujo hacen ahora
 * (`loadSalesFlowOrder`, `loadFraudHold`, `loadPersistedCarrier`,
 * `loadQuoteBulto`), cruzado por `salesId`.
 */
export const typedFromFlowOrder = (order: any) => ({
  salesId: 'SALES-FLOW',
  customerPhone: order?.customer_phone ?? null,
  isFraudHeld: order?.fraud_hold === true,
  fraudHoldMeta: order?.fraud_hold_reason ? { reason: order.fraud_hold_reason } : null,
  shipment: {
    flowState: order?.shipping_flow_state ?? null,
    carrier: order?.shipping_carrier ?? null,
    guideNumber: order?.shipping_guide_number ?? null,
    courierVerificationCode: null,
    pickupPin: null,
    dispatchSerial: order?.shipping_dispatch_serial ?? null,
    dispatchRetry: order?.shipping_dispatch_retry ?? null,
    preparedBy: order?.responsibleName ?? null,
    preparedAt: order?.responsibleAt ?? null,
    deliveryMode: order?.delivery_mode ?? null,
    destination:
      order?.customer_address != null || order?.customer_district != null
        ? {
            address: order?.customer_address ?? null,
            district: order?.customer_district ?? null,
            province: order?.customer_province ?? null,
            branch: null,
          }
        : null,
    quote: {
      bulto: order?.quote_bulto ?? null,
      zona: order?.quote_zona ?? null,
      tariffPen: order?.quote_tariff_pen ?? null,
    },
    emittedAt: null,
    courierOseId: null,
    trackingSnapshot: null,
  },
});

/**
 * Prisma simulado con la misma forma que guide-flow-actions.spec:
 *  - $queryRaw con SELECT … FROM orders_journal WHERE id → carga del pedido
 *  - $executeRaw  → UPDATE (se registra la sentencia para aserciones)
 *  - $queryRaw con SELECT de lectura → devuelve lo que el UPDATE persistió
 *
 * Fase 3: las lecturas de flujo/retención son tipadas (orders +
 * order_shipments) y se alimentan de la MISMA fixture legada.
 */
export const makePrisma = (order: ReturnType<typeof makeOrder> | null) => {
  const prisma: any = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn(),
    orderJournal: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn().mockImplementation((args: any) =>
        Promise.resolve(
          order
            ? {
                id: order.id,
                orderNumber: order.orderNumber,
                shopifyOrderId: order.shopifyOrderId ?? null,
                documentTypeId: order.documentTypeId ?? null,
                bsaleDocumentId: order.bsaleDocumentId ?? null,
                salesId: 'SALES-FLOW',
              }
            : null,
        ),
      ),
    },
    order: {
      findUnique: jest
        .fn()
        .mockImplementation(async () => (order ? typedFromFlowOrder(order) : null)),
      findMany: jest.fn().mockResolvedValue([]),
    },
    orderShipment: { findMany: jest.fn().mockResolvedValue([]) },
    orderObservation: { findMany: jest.fn().mockResolvedValue([]) },
    auditLog: { findMany: jest.fn().mockResolvedValue([]) },
  };
  prisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
    const sql = strings.join('?');
    // Carga del pedido por id
    if (sql.includes('SELECT id')) {
      return order ? [{ ...order }] : [];
    }
    // Lectura de vuelta tras el UPDATE (prepare) → devuelve el timestamp real
    if (sql.includes('responsibleAt')) {
      return [
        {
          ...order,
          responsibleAt: order?.responsibleAt ?? new Date('2026-11-21T20:15:00.000Z'),
        },
      ];
    }
    return [];
  });
  return prisma;
};

export const sqlOf = (mock: jest.Mock, call = 0) => mock.mock.calls[call][0].join('?');
export const argsOf = (mock: jest.Mock, call = 0) => mock.mock.calls[call].slice(1);

export const makeAudit = () => ({ write: jest.fn().mockResolvedValue({}) });
