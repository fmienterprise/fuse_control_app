/**
 * Harness compartido por los specs split de sync-bsale-dispatches (G-06):
 * doble profundo de `DispatchSyncPort` (G-03), fixtures de orden/despacho y
 * `makeHarness` con su store en memoria — sin Prisma ni infraestructura.
 * Los specs temáticos mantienen títulos y cuerpos verbatim.
 */
import { DispatchSyncPort } from '../ports/dispatch-sync.port';
import { SyncBsaleDispatchesUseCase } from './sync-bsale-dispatches.use-case';
/**
 * Doble profundo de `DispatchSyncPort` (G-03): `jest.fn` en cada método,
 * sin importar Prisma ni infraestructura. Se deriva del puerto para que siga
 * su forma si el puerto cambia.
 */
type MockedPortDeep<T> = {
  [P in keyof T]: T[P] extends (...args: any[]) => any
    ? jest.MockedFunction<T[P]>
    : T[P] extends object
      ? MockedPortDeep<T[P]>
      : T[P];
};
type DispatchSyncDouble = MockedPortDeep<DispatchSyncPort>;

function valueAtPath(row: any, path: string[]) {
  return path.reduce((value, key) => value?.[key], row);
}

function matchesWhere(row: any, where: any): boolean {
  if (!where) return true;
  if (where.OR) return where.OR.some((clause: any) => matchesWhere(row, clause));
  if (where.actionCode && row.actionCode !== where.actionCode) return false;
  if (where.targetRef && row.targetRef !== where.targetRef) return false;
  if (where.payloadDiff?.path) {
    return valueAtPath(row.payloadDiff, where.payloadDiff.path) === where.payloadDiff.equals;
  }
  return true;
}

export function makeOrder(overrides: Record<string, any> = {}): Record<string, any> {
  const order: Record<string, any> = {
    id: 'order-1',
    orderNumber: '#1801',
    documentTypeId: 50,
    bsaleDocumentId: 9001,
    customerDniRuc: '72188944',
    customerName: 'Miguel Angel Rodriguez Carrasco',
    grossTotalPen: '116.00',
    paidAt: new Date('2026-12-01T15:00:00.000Z'),
    state: 'COMPLETED',
    status: 0,
    errorCode: null,
    shipping_guide_number: null,
    shipping_dispatch_serial: null,
    shipping_dispatch_retry: false,
    customer_address: 'Av. Lima 100',
    lines: [
      { bsaleVariantId: 101, quantity: 2, isShippingService: false },
      { bsaleVariantId: 453, quantity: 1, isShippingService: true },
    ],
    ...overrides,
  };
  // Fase 3 (T5): llave de puente orders_journal → modelo tipado.
  return { ...order, salesId: `SALES-${order.id}` };
}

export function makeShipping(overrides: Record<string, any> = {}) {
  return {
    id: 7001,
    guideId: 8001,
    guideNumber: 'G-8001',
    officeId: 3,
    state: 0,
    shippingDate: new Date('2026-12-02T15:00:00.000Z'),
    clientId: 77,
    clientCode: '72188944',
    recipient: 'Miguel Angel Rodriguez Carrasco',
    guideTotalAmount: 116,
    guideSerial: 'DC01-5125',
    details: [{ variantId: 101, quantity: 2 }],
    ...overrides,
  };
}

export function makeHarness({
  orders = [makeOrder()],
  creationAudits = [] as any[],
  finalFlows = {} as Record<string, string>,
  erp = undefined as any,
} = {}) {
  const audits = [...creationAudits];
  const observations: any[] = [];
  const flows = new Map<string, string | null>(orders.map((order) => [order.id, finalFlows[order.id] ?? 'PREPARED']));
  const guides = new Map<string, string>();
  const guideNumbers = new Map<string, string>();
  const retryFlags = new Map<string, boolean>();
  for (const order of orders) {
    if (order.shipping_dispatch_serial) guides.set(order.id, String(order.shipping_dispatch_serial));
    if (order.shipping_guide_number) guideNumbers.set(order.id, String(order.shipping_guide_number));
    if (order.shipping_dispatch_retry === true) retryFlags.set(order.id, true);
  }

  const isEligibleOrder = (order: any) =>
    Boolean(order.bsaleDocumentId) &&
    order.errorCode !== 'BSALE_VOIDED' &&
    !['FAILED', 'ANULADO', 'CANCELED', 'CANCELLED', 'CANCELLED_NO_STOCK'].includes(
      String(order.state ?? '').toUpperCase(),
    );

  /** Fase 3: estado tipado `order_shipments` derivado del MISMO estado del doble. */
  const shipmentState = (order: any) => ({
    flowState: flows.get(order.id) ?? null,
    guideNumber: guideNumbers.get(order.id) ?? order.shipping_guide_number ?? null,
    dispatchSerial: guides.get(order.id) ?? order.shipping_dispatch_serial ?? null,
    dispatchRetry: retryFlags.has(order.id)
      ? retryFlags.get(order.id)
      : order.shipping_dispatch_retry ?? null,
    deliveryMode: order.delivery_mode ?? null,
    destination:
      order.customer_address !== null && order.customer_address !== undefined
        ? { address: order.customer_address }
        : null,
  });

  /**
   * Fase 4/contract §4.2: las escrituras son 100% tipadas — el satélite del
   * doble refleja los MISMOS hechos que antes simulaba el UPDATE legado
   * (los specs leen los MISMOS maps de siempre).
   */
  const applyTypedShipmentData = (orderId: string, data: any) => {
    const order = orders.find((candidate: any) => `typed-${candidate.id}` === orderId);
    if (!order || !data) return;
    if ('flowState' in data && data.flowState != null) flows.set(order.id, data.flowState);
    if ('guideNumber' in data && data.guideNumber != null) {
      guideNumbers.set(order.id, data.guideNumber);
    }
    if ('dispatchSerial' in data && data.dispatchSerial != null) {
      guides.set(order.id, data.dispatchSerial);
    }
    if ('dispatchRetry' in data && data.dispatchRetry !== null && data.dispatchRetry !== undefined) {
      retryFlags.set(order.id, data.dispatchRetry === true);
    }
    if ('deliveryMode' in data) order.delivery_mode = data.deliveryMode ?? null;
  };

  /** Filtro tipo Prisma sobre `orderJournal.findMany` (fiel al WHERE del SQL). */
  const matchesJournalWhere = (order: any, where: any): boolean => {
    if (!where) return true;
    if (where.AND && !where.AND.every((clause: any) => matchesJournalWhere(order, clause))) {
      return false;
    }
    if (where.OR && !where.OR.some((clause: any) => matchesJournalWhere(order, clause))) {
      return false;
    }
    if (where.id?.in && !where.id.in.includes(order.id)) return false;
    if (where.id?.not && order.id === where.id.not) return false;
    if (where.salesId?.in && !where.salesId.in.includes(order.salesId)) return false;
    if (
      where.documentTypeId?.in &&
      !where.documentTypeId.in.includes(Number(order.documentTypeId))
    ) {
      return false;
    }
    if (where.bsaleDocumentId?.not === null && (order.bsaleDocumentId ?? null) === null) {
      return false;
    }
    if (where.state?.not !== undefined && String(order.state) === where.state.not) return false;
    if (where.state?.notIn && where.state.notIn.includes(String(order.state))) return false;
    if (where.errorCode !== undefined) {
      const filter = where.errorCode;
      // COALESCE(errorCode,'') <> … (el doble histórico sobre-incluía NULLs).
      if (filter === null) {
        if ((order.errorCode ?? null) !== null) return false;
      } else if (filter?.not !== undefined && (order.errorCode ?? '') === filter.not) {
        return false;
      }
    }
    return true;
  };

  const store: any = {
    orderJournal: {
      findUnique: jest.fn(({ where }: any) => orders.find((order) => order.id === where.id) ?? null),
      findMany: jest.fn((args: any) =>
        (orders as any[]).filter((order) => matchesJournalWhere(order, args?.where)),
      ),
    },
    // Fase 3 (T5): modelo tipado `orders` + `order_shipments` (lecturas de flujo).
    order: {
      findMany: jest.fn((args: any) =>
        (orders as any[])
          .filter((order: any) => {
            if (args?.where?.salesId?.in && !args.where.salesId.in.includes(order.salesId)) {
              return false;
            }
            if (args?.where?.shipment?.dispatchSerial !== undefined) {
              return (
                shipmentState(order).dispatchSerial === args.where.shipment.dispatchSerial
              );
            }
            return true;
          })
          .map((order: any) => ({
            salesId: order.salesId,
            shipment: shipmentState(order),
          })),
      ),
      findUnique: jest.fn((args: any) => {
        if (!args?.where?.salesId) return null;
        const order = (orders as any[]).find((candidate) => candidate.salesId === args.where.salesId);
        if (!order) return null;
        return { id: `typed-${order.id}`, salesId: order.salesId, shipment: shipmentState(order) };
      }),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockImplementation(async (args: any) => ({
        id: `typed-${args?.where?.salesId}`,
        ...args?.create,
      })),
    },
    // Fase 4: superficie tipada del espejo writeTypedState (los hechos se
    // reflejan en el estado del doble — ver applyTypedShipmentData).
    orderShipment: {
      findUnique: jest.fn((args: any) => {
        const order = (orders as any[]).find(
          (candidate) => `typed-${candidate.id}` === args?.where?.orderId,
        );
        return order ? { orderId: args.where.orderId, ...shipmentState(order) } : null;
      }),
      update: jest.fn().mockImplementation(async (args: any) => {
        applyTypedShipmentData(args?.where?.orderId, args?.data);
        return {};
      }),
      upsert: jest.fn().mockImplementation(async (args: any) => {
        applyTypedShipmentData(args?.create?.orderId, args?.create);
        return { ...args?.create };
      }),
    },
    auditLog: {
      findMany: jest.fn(({ where }: any) => audits.filter((row) => matchesWhere(row, where))),
      findFirst: jest.fn(({ where }: any) => audits.find((row) => matchesWhere(row, where)) ?? null),
      create: jest.fn(({ data }: any) => {
        const row = { id: `audit-${audits.length + 1}`, ...data };
        audits.push(row);
        return row;
      }),
    },
    orderObservation: {
      findFirst: jest.fn(({ where }: any) =>
        observations.find((row) => row.orderId === where.orderId && row.text === where.text) ?? null,
      ),
      create: jest.fn(({ data }: any) => {
        const row = { id: `observation-${observations.length + 1}`, ...data };
        observations.push(row);
        return row;
      }),
    },
  };

  store.queryRaw = jest.fn((...args: any[]) => {
    const sqlParts = args[0];
    const sql = Array.isArray(sqlParts) ? sqlParts.join('') : String(sqlParts);
    // Fase 4: fila COMPLETA por id (writeTypedState relee la fila legada ya
    // escrita para replicar el espejo §4.2).
    if (sql.includes('FROM orders_journal WHERE id =')) {
      const target = (orders as any[]).find((order) => order.id === args[1]);
      if (!target) return [];
      return [
        {
          ...target,
          shipping_guide_number: guideNumbers.get(target.id) ?? target.shipping_guide_number ?? null,
          shipping_dispatch_serial: guides.get(target.id) ?? target.shipping_dispatch_serial ?? null,
          shipping_dispatch_retry: retryFlags.get(target.id) ?? target.shipping_dispatch_retry ?? null,
          shipping_flow_state: flows.get(target.id) ?? null,
        },
      ];
    }
    // Relaciones FUSE (BSALE_SHIPPING_CREATED) — para processFuseRelation
    if (sql.includes('actionCode') && sql.includes('BSALE_SHIPPING_CREATED') && sql.includes('payloadDiff')) {
      return creationAudits
        .filter((a) => a.actionCode === 'BSALE_SHIPPING_CREATED' && a.payloadDiff?.shippingId)
        .map((a) => ({
          targetOrderId: a.targetRef,
          shippingId: Number(a.payloadDiff.shippingId),
          guideId: a.payloadDiff.guideId ? Number(a.payloadDiff.guideId) : null,
          bsaleDocumentId: a.payloadDiff.bsaleDocumentId ? Number(a.payloadDiff.bsaleDocumentId) : null,
        }));
    }
    // Backfill / fallback / retry queries - mirror SQL WHERE predicates accurately
    return (orders as any[])
      .filter((order: any) => {
        const currentGuide = guideNumbers.get(order.id) ?? order.shipping_guide_number ?? '';
        const currentSerial = guides.get(order.id) ?? order.shipping_dispatch_serial ?? '';
        const currentFlow = flows.get(order.id) ?? null;
        const currentRetry = retryFlags.get(order.id) === true;

        // Guard: el serial no puede pertenecer a otro pedido.
        if (sql.includes('shipping_dispatch_serial =') && sql.includes('id <>')) return false;

        // Recovery de seriales (T23/T24): flujo final, sin serial, sin reintento.
        if (sql.includes("shipping_flow_state IN ('DISPATCHED', 'DELIVERED_STORE')")) {
          return (
            ['DISPATCHED', 'DELIVERED_STORE'].includes(String(currentFlow)) &&
            !currentRetry &&
            !currentSerial &&
            [45, 49, 50, 51].includes(Number(order.documentTypeId)) &&
            isEligibleOrder(order)
          );
        }

        // Pending BSale dispatch retry query (T22)
        if (sql.includes('shipping_dispatch_retry = TRUE')) {
          return (
            currentRetry &&
            currentFlow === 'DISPATCHED' &&
            !currentSerial &&
            [45, 50].includes(Number(order.documentTypeId)) &&
            isEligibleOrder(order)
          );
        }
        // Check if query is for orders with NO guide number
        if (sql.includes("shipping_guide_number IS NULL OR shipping_guide_number = ''")) {
          return currentFlow === 'DISPATCHED' && !currentGuide && isEligibleOrder(order);
        }
        // Check if query is for orders WITH guide number but NO dispatch_serial
        if (
          sql.includes('shipping_guide_number IS NOT NULL') &&
          sql.includes("shipping_dispatch_serial IS NULL OR shipping_dispatch_serial = ''")
        ) {
          return (
            currentFlow === 'DISPATCHED' &&
            Boolean(currentGuide) &&
            !currentSerial &&
            isEligibleOrder(order)
          );
        }
        // Generic DISPATCHED filter (for tests that don't specify guide number conditions)
        if (
          sql.includes("shipping_flow_state = 'DISPATCHED'") &&
          !sql.includes('shipping_guide_number IS NULL') &&
          !sql.includes('shipping_guide_number IS NOT NULL')
        ) {
          if (sql.includes('shipping_dispatch_retry = FALSE') && currentRetry) return false;
          return currentFlow === 'DISPATCHED' && isEligibleOrder(order);
        }
        // loadFlowStates query: SELECT id, shipping_flow_state FROM orders_journal WHERE id IN (...)
        if (sql.includes('SELECT id, shipping_flow_state') && sql.includes('WHERE id IN')) {
          return true;
        }
        return true;
      })
      .map((order) => ({
        ...order,
        shipping_guide_number: guideNumbers.get(order.id) ?? order.shipping_guide_number ?? null,
        shipping_dispatch_serial: guides.get(order.id) ?? order.shipping_dispatch_serial ?? null,
        shipping_dispatch_retry: retryFlags.get(order.id) === true,
        saleAt: order.paidAt,
        shipping_flow_state: flows.get(order.id) ?? null,
      }));
  });
  store.executeRaw = jest.fn((...args: any[]) => {
    // args[0] can be a TemplateStringsArray (for Prisma $executeRaw`...`)
    const sqlParts = args[0];
    const sql = Array.isArray(sqlParts) ? sqlParts.join('') : String(sqlParts);
    // Flatten values - Prisma may pass template string objects
    const flatValues: any[] = [];
    const collectValues = (arr: any[]) => {
      for (const v of arr) {
        if (v && typeof v === 'object' && v.strings && v.values) {
          collectValues(v.values);
        } else if (Array.isArray(v)) {
          collectValues(v);
        } else {
          flatValues.push(v);
        }
      }
    };
    collectValues(args.slice(1));
    const values = flatValues;
    const isClose = sql.includes('SET shipping_flow_state');
    const isBackfill = sql.includes('shipping_dispatch_serial') && !isClose;
    const isRetryOnly =
      sql.includes('shipping_dispatch_retry') && !isClose && !isBackfill;

    if (isRetryOnly) {
      const orderId = values[0];
      const order = orders.find((candidate) => candidate.id === orderId);
      if (!order) return 0;
      retryFlags.set(orderId, sql.includes('shipping_dispatch_retry = TRUE'));
      return 1;
    }

    if (!isClose && !isBackfill) return 1;

    let guideSerial: any;
    let orderId: any;
    let expectedBsaleDocumentId: any;
    if (isClose) {
      guideSerial = values[1];
      orderId = values[3];
      expectedBsaleDocumentId = values[4];
    } else if (isBackfill) {
      if (values.length === 3) {
        guideSerial = values[0];
        orderId = values[2];
      } else {
        guideSerial = values[0];
        orderId = values[1];
      }
    }

    const order = orders.find((candidate) => candidate.id === orderId);
    const currentFlow = flows.get(orderId);
    if (!order) return 0;

    if (!isClose) {
      if (!['DISPATCHED', 'DELIVERED_STORE'].includes(String(currentFlow))) return 0;
      const setsGuideNumber = sql.includes('shipping_guide_number =');
      const existingGuide = guideNumbers.get(orderId) ?? order.shipping_guide_number ?? '';
      const existingSerial = guides.get(orderId) ?? order.shipping_dispatch_serial ?? '';
      if (setsGuideNumber && existingGuide) return 0;
      if (!setsGuideNumber && sql.includes('shipping_guide_number IS NOT NULL') && !existingGuide) {
        return 0;
      }
      if (sql.includes("shipping_dispatch_serial IS NULL OR shipping_dispatch_serial = ''") && existingSerial) {
        return 0;
      }
      if (guideSerial && !existingSerial) guides.set(orderId, String(guideSerial));
      if (setsGuideNumber && guideSerial && !existingGuide) {
        guideNumbers.set(orderId, String(guideSerial));
      }
      if (sql.includes('shipping_dispatch_retry = FALSE')) {
        retryFlags.set(orderId, false);
      }
      return 1;
    }

    const nextFlow = values[0];
    if (expectedBsaleDocumentId && order.bsaleDocumentId !== expectedBsaleDocumentId) return 0;
    if (currentFlow === 'DISPATCHED' || currentFlow === 'DELIVERED_STORE') return 0;
    if (order.state === 'FAILED' || order.errorCode === 'BSALE_VOIDED') return 0;
    if (guideSerial) {
      guides.set(orderId, String(guideSerial));
      if (!guideNumbers.get(orderId)) guideNumbers.set(orderId, String(guideSerial));
    }
    if (nextFlow) flows.set(orderId, nextFlow);
    retryFlags.set(orderId, false);
    return 1;
  });
  store.transaction = jest.fn((callback: any) => callback(store));

  const reader = {
    readByRelation: jest.fn(),
    readDocumentDispatchFacts: jest.fn().mockResolvedValue({
      details: [{ variantId: 101, quantity: 2 }],
      totalAmount: 116,
    }),
    listRecentActive: jest.fn().mockResolvedValue([]),
  };

  // Doble del puerto: implementa DispatchSyncPort sin Prisma (G-03).
  const portDouble = store as unknown as DispatchSyncDouble;
  return {
    store: portDouble,
    reader,
    audits,
    observations,
    flows,
    guides,
    guideNumbers,
    retryFlags,
    orders,
    useCase: new SyncBsaleDispatchesUseCase(portDouble, reader as any, erp),
  };
}
