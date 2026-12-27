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
 * Simulador MINIMO del `UPDATE orders_journal` sobre la fixture: aplica los
 * `SET` a la MISMA forma en que lo haría Postgres para las expresiones que
 * usan estas rutas (`?`, literales, NOW(), CASE WHEN, COALESCE/NULLIF), de
 * modo que la lectura de vuelta (y el espejo tipado `writeTypedState`, que
 * relee la fila legada YA escrita) devuelvan el valor REAL persistido.
 * Expresiones no reconocidas dejan la columna intacta (nunca inventan).
 */
export const applyUpdateToFixture = (sql: string, args: any[], fixture: any): void => {
  if (!fixture || !/UPDATE\s+orders_journal/i.test(sql)) return;
  const setIdx = sql.search(/\bSET\b/i);
  if (setIdx < 0) return;
  const whereRel = sql.slice(setIdx).search(/\bWHERE\b/i);
  const whereAbs = whereRel >= 0 ? setIdx + whereRel : sql.length;
  const clause = sql.slice(setIdx + 3, whereAbs);
  const items: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of clause) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      items.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) items.push(cur);
  const idx = { n: 0 };
  const unquote = (name: string) => name.replace(/"/g, '').trim();
  for (const item of items) {
    const eq = item.indexOf('=');
    if (eq < 0) continue;
    const column = unquote(item.slice(0, eq));
    const expr = item.slice(eq + 1).trim();
    const current = fixture[column];
    let m: RegExpMatchArray | null;
    let value: any;
    if ((m = expr.match(/^\?\s*::(\w+)$/))) {
      const raw = args[idx.n];
      idx.n += 1;
      if (m[1] === 'jsonb' && typeof raw === 'string') {
        try {
          value = JSON.parse(raw);
        } catch {
          value = raw;
        }
      } else {
        value = raw;
      }
    } else if ((m = expr.match(/^\?\s*$/))) {
      value = args[idx.n];
      idx.n += 1;
    } else if (/^NULL$/i.test(expr)) {
      value = null;
    } else if (/^TRUE$/i.test(expr)) {
      value = true;
    } else if (/^FALSE$/i.test(expr)) {
      value = false;
    } else if (/^NOW\(\)$/i.test(expr)) {
      value = new Date();
    } else if ((m = expr.match(/^'((?:[^']|'')*)'$/))) {
      value = m[1].replace(/''/g, "'");
    } else if (
      (m = expr.match(
        /^CASE\s+WHEN\s+\?\s*<>\s*''\s+THEN\s+\?\s+ELSE\s+("[\w]+"|[\w]+)\s+END$/i,
      ))
    ) {
      const a = args[idx.n];
      const b = args[idx.n + 1];
      idx.n += 2;
      value = a !== '' ? b : current;
    } else if (
      (m = expr.match(/^CASE\s+WHEN\s+\?\s+THEN\s+\?\s+ELSE\s+("[\w]+"|[\w]+)\s+END$/i))
    ) {
      const a = args[idx.n];
      const b = args[idx.n + 1];
      idx.n += 2;
      value = a ? b : current;
    } else if ((m = expr.match(/^COALESCE\(\s*\?\s*,\s*("[\w]+"|[\w]+)\s*\)$/i))) {
      const a = args[idx.n];
      idx.n += 1;
      value = a ?? current;
    } else if ((m = expr.match(/^COALESCE\(\s*("[\w]+"|[\w]+)\s*,\s*\?\s*\)$/i))) {
      const a = args[idx.n];
      idx.n += 1;
      value = current ?? a;
    } else if (
      (m = expr.match(
        /^COALESCE\(\s*NULLIF\(\s*("[\w]+"|[\w]+)\s*,\s*''\s*\)\s*,\s*\?\s*\)$/i,
      ))
    ) {
      const a = args[idx.n];
      idx.n += 1;
      const kept = typeof current === 'string' && current.trim() !== '' ? current : null;
      value = kept ?? a;
    } else if (
      (m = expr.match(
        /^COALESCE\(\s*("[\w]+"|[\w]+)\s*,\s*NULLIF\(\s*\?\s*,\s*''\s*\)\s*\)$/i,
      ))
    ) {
      const a = args[idx.n];
      idx.n += 1;
      const next = typeof a === 'string' && a.trim() !== '' ? a : null;
      value = current ?? next;
    } else if (
      (m = expr.match(/^COALESCE\(\s*("[\w]+"|[\w]+)\s*,\s*NOW\(\)\s*\)$/i))
    ) {
      value = current ?? new Date();
    } else {
      continue;
    }
    fixture[column] = value;
  }
};

/**
 * Prisma simulado con la misma forma que guide-flow-actions.spec:
 *  - $queryRaw con SELECT … FROM orders_journal WHERE id → carga del pedido
 *  - $executeRaw  → UPDATE (se registra la sentencia para aserciones y se
 *    simula sobre la fixture para que las lecturas de vuelta y el espejo
 *    tipado vean el valor persistido)
 *  - $queryRaw con SELECT de lectura → devuelve lo que el UPDATE persistió
 *
 * Fase 3: las lecturas de flujo/retención son tipadas (orders +
 * order_shipments) y se alimentan de la MISMA fixture legada.
 * Fase 4: superficie tipada de ESCRITURA (order/orderShipment upsert) para
 * el espejo `writeTypedState` de las rutas migradas.
 */
export const makePrisma = (order: ReturnType<typeof makeOrder> | null) => {
  const prisma: any = {
    $executeRaw: jest.fn().mockImplementation((strings: TemplateStringsArray, ...args: any[]) => {
      applyUpdateToFixture(strings.join('?'), args, order);
      return Promise.resolve(1);
    }),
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
        .mockImplementation(async () =>
          order ? { id: `typed-${order.id}`, ...typedFromFlowOrder(order) } : null,
        ),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockImplementation(async (args: any) => ({ id: `typed-${order?.id}`, ...args?.create })),
    },
    orderShipment: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockImplementation(async (args: any) => ({ ...args?.create })),
    },
    orderObservation: { findMany: jest.fn().mockResolvedValue([]) },
    auditLog: { findMany: jest.fn().mockResolvedValue([]) },
    // A4: deliver-store cuenta evidencia vía el delegate tipado (la regla es
    // ≥1 evidencia; el DDL del request path fue retirado). Los specs que
    // prueban el flujo asumen evidencia presente (como
    // revert-and-switch-pickup.flow-action.spec.ts:55).
    deliveryEvidence: { count: jest.fn().mockResolvedValue(1) },
  };
  prisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
    const sql = strings.join('?');
    // Carga del pedido por id
    if (sql.includes('SELECT id')) {
      return order ? [{ ...order, salesId: 'SALES-FLOW' }] : [];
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
