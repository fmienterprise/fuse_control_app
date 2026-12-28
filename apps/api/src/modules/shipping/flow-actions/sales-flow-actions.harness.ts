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
 *
 * Fase 4 (contract §4.2): proyecta TAMBIÉN los hechos que antes solo
 * existían en columnas dropeadas (códigos §2.2, rama §4.1, documento DB-02,
 * emisión) con las MISMAS reglas de los mappers del mapa §4.2.
 */
export const typedFromFlowOrder = (order: any) => {
  // §2.2 — forward de `mapCourierCodes` sobre el par legado security/clave.
  const carrier = order?.shipping_carrier ?? null;
  const rawSecurity = order?.shipping_security_code;
  const rawClave = order?.shipping_shalom_clave;
  const security =
    rawSecurity === null || rawSecurity === undefined || rawSecurity === ''
      ? null
      : String(rawSecurity);
  const clave =
    rawClave === null || rawClave === undefined || rawClave === '' ? null : String(rawClave);
  let courierVerificationCode: string | null = null;
  let pickupPin: string | null = null;
  if (security === null) {
    pickupPin = clave;
  } else if (carrier === 'shalom' || clave !== null) {
    courierVerificationCode = security;
    pickupPin = clave;
  } else if (/^[0-9]{4}$/.test(security)) {
    pickupPin = security;
  } else {
    courierVerificationCode = security;
  }

  // §4.1 — rama de agencia (mismo criterio que `buildDestination`).
  const branchBase = {
    id: order?.delivery_branch_id ?? null,
    name: order?.delivery_branch_name ?? null,
    address: order?.delivery_branch_address ?? null,
    department: order?.delivery_branch_department ?? null,
  };
  const found = order?.delivery_branch_found;
  const branch =
    Object.values(branchBase).some((value) => value !== null) ||
    (found !== null && found !== undefined)
      ? { ...branchBase, found: found === true }
      : null;
  const coords =
    order?.delivery_latitude !== null && order?.delivery_latitude !== undefined &&
    order?.delivery_longitude !== null && order?.delivery_longitude !== undefined
      ? { lat: Number(order.delivery_latitude), lng: Number(order.delivery_longitude) }
      : null;
  const destinationValues = {
    address: order?.customer_address ?? null,
    address2Raw: order?.delivery_address2_raw ?? null,
    district: order?.customer_district ?? null,
    province: order?.customer_province ?? null,
    region: order?.delivery_region ?? null,
    zip: order?.delivery_zip ?? null,
    coords,
    branch,
  };
  const destination = Object.values(destinationValues).some((value) => value !== null)
    ? destinationValues
    : null;

  return {
    salesId: 'SALES-FLOW',
    customerPhone: order?.customer_phone ?? null,
    isFraudHeld: order?.fraud_hold === true,
    fraudHoldMeta: order?.fraud_hold_reason ? { reason: order.fraud_hold_reason } : null,
    salesChannel: order?.sales_channel ?? null,
    customerSocialHandle:
      order?.customer_instagram ?? order?.seller_name ?? null,
    shipment: {
      flowState: order?.shipping_flow_state ?? null,
      carrier,
      guideNumber: order?.shipping_guide_number ?? null,
      courierVerificationCode,
      pickupPin,
      dispatchSerial: order?.shipping_dispatch_serial ?? null,
      dispatchRetry: order?.shipping_dispatch_retry ?? null,
      preparedBy: order?.responsibleName ?? null,
      preparedAt: order?.responsibleAt ?? null,
      deliveryMode: order?.delivery_mode ?? null,
      destination,
      quote: {
        bulto: order?.quote_bulto ?? null,
        zona: order?.quote_zona ?? null,
        tariffPen: order?.quote_tariff_pen ?? null,
        courier: order?.delivery_courier ?? null,
        carrierHint: order?.customer_carrier_hint ?? null,
        choiceSource: order?.delivery_choice_source ?? null,
        choiceConflict: order?.delivery_choice_conflict === true,
      },
      documentStorageKey: order?.shipping_document_url ?? null,
      documentSha256: null,
      emittedAt: order?.shipping_emitted_at ?? null,
      emissionSource: order?.shipping_emission_source ?? null,
      courierOseId: order?.shipping_ose_id ?? null,
      trackingSnapshot: order?.shipping_tracking_snapshot ?? null,
    },
  };
};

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
  // ── Estado tipado (Fase 4/contract §4.2) ──────────────────────────────
  // El legado del fixture ya NO recibe las columnas dropeadas (las rutas
  // escriben 100% tipado); el estado tipado arranca ESPEJADO de la fixture
  // (paridad al deploy) y las escrituras de writeTypedState lo actualizan,
  // de modo que las lecturas tipadas y los read-backs ven el valor REAL
  // persistido — igual que Postgres.
  const typedOrderFields: Record<string, any> = {};
  let typedShipment: Record<string, any> | null = null;
  const baseTyped = () => typedFromFlowOrder(order);
  const shipmentRead = () =>
    typedShipment === null
      ? baseTyped().shipment
      : { ...baseTyped().shipment, ...typedShipment };
  const applyOrderData = (data: any) => {
    for (const key of ['salesChannel', 'customerSocialHandle', 'isFraudHeld', 'fraudHoldMeta']) {
      if (data && key in data) typedOrderFields[key] = data[key];
    }
  };
  const applyShipmentData = (data: any) => {
    if (!data) return;
    typedShipment = { ...(typedShipment ?? {}), ...data };
    // Simétrico a la simulación legada: el fixture también refleja el hecho
    // para las pocas aserciones que siguen leyendo la forma legada.
    if (!order) return;
    const map: Record<string, string> = {
      flowState: 'shipping_flow_state',
      carrier: 'shipping_carrier',
      guideNumber: 'shipping_guide_number',
      dispatchSerial: 'shipping_dispatch_serial',
      dispatchRetry: 'shipping_dispatch_retry',
      preparedBy: 'responsibleName',
      preparedAt: 'responsibleAt',
      deliveryMode: 'delivery_mode',
      documentStorageKey: 'shipping_document_url',
      emittedAt: 'shipping_emitted_at',
      emissionSource: 'shipping_emission_source',
      courierOseId: 'shipping_ose_id',
      trackingSnapshot: 'shipping_tracking_snapshot',
    };
    for (const [field, column] of Object.entries(map)) {
      if (field in data) (order as any)[column] = data[field] ?? null;
    }
    if ('courierVerificationCode' in data || 'pickupPin' in data) {
      (order as any).shipping_security_code = data.courierVerificationCode ?? null;
      (order as any).shipping_shalom_clave = data.pickupPin ?? null;
    }
    if ('quote' in data) {
      const quote = data.quote ?? null;
      (order as any).quote_bulto = quote?.bulto ?? null;
      (order as any).quote_zona = quote?.zona ?? null;
      (order as any).quote_tariff_pen = quote?.tariffPen ?? null;
      if (quote && 'courier' in quote) (order as any).delivery_courier = quote.courier ?? null;
    }
    if ('destination' in data) {
      const destination = data.destination ?? null;
      (order as any).customer_address = destination?.address ?? null;
      (order as any).customer_district = destination?.district ?? null;
      (order as any).customer_province = destination?.province ?? null;
      if (destination && 'branch' in destination) {
        const branch = destination.branch ?? null;
        (order as any).delivery_branch_id = branch?.id ?? null;
        (order as any).delivery_branch_name = branch?.name ?? null;
        (order as any).delivery_branch_address = branch?.address ?? null;
        (order as any).delivery_branch_department = branch?.department ?? null;
      }
    }
  };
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
          order
            ? {
                id: `typed-${order.id}`,
                ...baseTyped(),
                ...typedOrderFields,
                shipment: shipmentRead(),
              }
            : null,
        ),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockImplementation(async ({ data }: any) => {
        applyOrderData(data);
        return {};
      }),
      upsert: jest.fn().mockImplementation(async (args: any) => {
        applyOrderData(args?.create);
        return { id: `typed-${order?.id}`, ...args?.create };
      }),
    },
    orderShipment: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockImplementation(async () =>
        order && typedShipment !== null ? { orderId: `typed-${order.id}`, ...shipmentRead() } : null,
      ),
      update: jest.fn().mockImplementation(async ({ data }: any) => {
        applyShipmentData(data);
        return {};
      }),
      upsert: jest.fn().mockImplementation(async (args: any) => {
        applyShipmentData(args?.create);
        return { ...args?.create };
      }),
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
