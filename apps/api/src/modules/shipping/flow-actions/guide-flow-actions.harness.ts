/**
 * Harness compartido por los specs split de guide-flow-actions (G-06):
 * entorno FUSE_SENDER_* sintético (con apply/clear que CADA spec registra en
 * sus hooks), fixtures de pedido y dobles de Prisma — cero lógica de negocio.
 * Los specs temáticos mantienen títulos y cuerpos verbatim.
 */
/**
 * Remitente REAL de FUSE: ÚNICAMENTE desde FUSE_SENDER_* (variables de
 * entorno). En estos tests los valores son SINTÉTICOS y obviamente falsos:
 * jamás se usa un RUC/teléfono con forma real (los documentos courier salen
 * del runtime del servidor, nunca de un fixture de test).
 */
const FUSE_SENDER_TEST_ENV = {
  FUSE_SENDER_NAME: 'EMPRESA DE PRUEBA',
  FUSE_SENDER_DOCUMENT: '00000000000',
  FUSE_SENDER_PHONE: '000000000',
  FUSE_SENDER_LAST_NAME: 'APELLIDO PATERNO PRUEBA',
  FUSE_SENDER_MIDDLE_NAME: 'APELLIDO MATERNO PRUEBA',
} as const;

export const applySenderEnv = (): void => {
  Object.assign(process.env, FUSE_SENDER_TEST_ENV);
};
export const clearSenderEnv = (): void => {
  for (const key of Object.keys(FUSE_SENDER_TEST_ENV)) delete process.env[key];
};

export const makeOrder = (orderNumber: string, overrides: any = {}) => ({
  id: `uuid-${orderNumber}`,
  salesId: `SALES-${orderNumber}`,
  orderNumber,
  state: 'COMPLETED',
  documentTypeId: 50,
  shippingServiceVariantId: 453,
  customerName: 'Fabrizio Rodriguez Dominguez',
  customerDniRuc: '61137172',
  grossTotalPen: { toString: () => '173.44' },
  createdAt: new Date('2026-11-20T10:00:00Z'),
  paidAt: new Date('2026-11-20T10:05:00Z'),
  ...overrides,
});

export const buildOrders = () => [
  makeOrder('#1731', { shippingServiceVariantId: 454, customerName: 'Renzo Fabian Huacan Mogrovejo', customerDniRuc: '72471355' }),
  makeOrder('#1725', { documentTypeId: 49, shippingServiceVariantId: null }),
  makeOrder('#1726', { documentTypeId: 49, shippingServiceVariantId: null }),
  makeOrder('#1727'),
];

/**
 * Mapa §4.2 (mismo criterio que dual-write-orders.service) para el par
 * tipado courierVerificationCode/pickupPin.
 */
const forwardCodes = (security: any, clave: any, carrier: any) => {
  const s = security === null || security === undefined || security === '' ? null : String(security);
  const c = clave === null || clave === undefined || clave === '' ? null : String(clave);
  if (s === null) return { courierVerificationCode: null, pickupPin: c };
  if (carrier === 'shalom' || c !== null) return { courierVerificationCode: s, pickupPin: c };
  if (/^[0-9]{4}$/.test(s)) return { courierVerificationCode: null, pickupPin: s };
  return { courierVerificationCode: s, pickupPin: null };
};

export const makePrisma = (orders: any[]) => {
  // Fase 4/contract §4.2: las escrituras de guía son 100% tipadas — el
  // satélite del doble captura los hechos (el eco del $executeRaw viejo ya
  // no recibe el UPDATE de persistGuideRecord).
  const typedShipment: Record<string, any> = {};
  const prisma: any = {
    orderJournal: {
      findMany: jest.fn().mockResolvedValue(orders),
      // Fase 3 (T5): puente legacy → tipado para las lecturas de flujo
      // (courier/tier/retención), con el MISMO estado que la simulación SQL.
      // El fallback de findOrderInWindow sigue resolviendo por orderNumber /
      // bsaleSerialNumber contra la ventana (y #9999 → null → NotFound).
      findFirst: jest.fn().mockImplementation((args: any) => {
        const where = args?.where ?? {};
        const match = orders.find(
          (order: any) =>
            (where.id !== undefined && order?.id === where.id) ||
            (where.orderNumber !== undefined && order?.orderNumber === where.orderNumber) ||
            (where.bsaleSerialNumber !== undefined &&
              order?.bsaleSerialNumber === where.bsaleSerialNumber),
        );
        return Promise.resolve(
          match ? { ...match, salesId: match.salesId ?? `SALES-${match.orderNumber}` } : null,
        );
      }),
    },
    order: {
      findUnique: jest.fn().mockImplementation(async () => {
        const upd = prisma.$executeRaw.mock.calls[prisma.$executeRaw.mock.calls.length - 1];
        const carrier = typedShipment.carrier ?? upd?.[1] ?? null;
        const codes = forwardCodes(
          'courierVerificationCode' in typedShipment
            ? typedShipment.courierVerificationCode
            : (upd?.[3] ?? null),
          'pickupPin' in typedShipment ? typedShipment.pickupPin : (upd?.[4] ?? null),
          carrier,
        );
        return {
          id: 'typed-guide-echo',
          salesId: 'SALES-ECHO',
          isFraudHeld: false,
          fraudHoldMeta: null,
          shipment: {
            flowState: null,
            carrier,
            guideNumber:
              'guideNumber' in typedShipment ? typedShipment.guideNumber : (upd?.[2] ?? null),
            ...codes,
            quote: null,
            destination: null,
            ...typedShipment,
          },
        };
      }),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockImplementation(async (args: any) => ({
        id: 'typed-guide-echo',
        ...args?.create,
      })),
    },
    orderShipment: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockImplementation(async ({ data }: any) => {
        Object.assign(typedShipment, data);
        return {};
      }),
      upsert: jest.fn().mockImplementation(async (args: any) => {
        Object.assign(typedShipment, args?.create);
        return { ...args?.create };
      }),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn(),
  };
  // Lee de vuelta lo que el último UPDATE persistió (simula SELECT real)
  prisma.$queryRaw.mockImplementation(async (strings?: TemplateStringsArray, ...args: any[]) => {
    const sql = strings?.join('?') ?? '';
    // Fase 4/contract §4.2: la fila COMPLETA que relee writeTypedState (y el
    // respaldo documental DB-02) se resuelve contra la ventana de órdenes —
    // ya no depende de un UPDATE legado previo (las escrituras son tipadas).
    if (sql.includes('FROM orders_journal WHERE id =')) {
      const match = orders.find((order: any) => order.id === args[0]);
      return match
        ? [{ ...match, salesId: match.salesId ?? `SALES-${match.orderNumber}` }]
        : [];
    }
    const upd = prisma.$executeRaw.mock.calls[prisma.$executeRaw.mock.calls.length - 1];
    if (!upd) return [];
    const out: any = {
      shipping_carrier: upd[1],
      shipping_guide_number: upd[2],
      shipping_security_code: upd[3],
      shipping_shalom_clave: upd[4],
      shipping_document_url: upd[5],
      shipping_emitted_at: new Date('2026-11-21T20:00:00Z'),
      shipping_emission_source: upd[6],
      shipping_ose_id: upd[7],
    };
    // La escritura de dirección (emit-guide) se refleja en la fila leída.
    if (sql.includes('customer_address')) out.customer_address = upd[1];
    // Fase 4: la fila COMPLETA que relee writeTypedState (espejo §4.2).
    if (sql.includes('"grossTotalPen"')) out.salesId = 'SALES-ECHO';
    return [out];
  });
  return prisma;
};

/**
 * Prisma en forma de ESTADO (no eco): el UPDATE escribe la fila y cada
 * lectura la devuelve tal cual, como Postgres. Sirve para probar la
 * CONSERVACIÓN del documento courier (#1731): el PDF de Olva no se puede
 * volver a descargar, por eso el registro manual jamás debe pisarlo con null.
 */
export const makeStatefulPrisma = (orders: any[], initial: Record<string, unknown> = {}) => {
  // Fase 4/contract §4.2: `row` es la fila LEGADA (congelada — ya no se
  // escribe); `typed` captura los hechos que las rutas escriben hoy.
  const typed: Record<string, any> = {};
  const row: any = {
    shipping_carrier: null,
    shipping_guide_number: null,
    shipping_security_code: null,
    shipping_shalom_clave: null,
    shipping_document_url: null,
    shipping_emission_source: null,
    shipping_ose_id: null,
    ...initial,
  };
  const prisma: any = {
    orderJournal: {
      findMany: jest.fn().mockResolvedValue(orders),
      findFirst: jest.fn().mockImplementation(() =>
        Promise.resolve({ id: 'uuid-stateful', salesId: 'SALES-STATE', orderNumber: '#state' }),
      ),
    },
    order: {
      // Fase 4: la lectura tipada refleja el estado TIPADO escrito (con
      // respaldo en la fila legada congelada para los valores históricos).
      findUnique: jest.fn().mockImplementation(async () => {
        const carrier = 'carrier' in typed ? typed.carrier : row.shipping_carrier;
        const codes = forwardCodes(
          'courierVerificationCode' in typed
            ? typed.courierVerificationCode
            : row.shipping_security_code,
          'pickupPin' in typed ? typed.pickupPin : row.shipping_shalom_clave,
          carrier,
        );
        return {
          id: 'typed-guide-state',
          salesId: 'SALES-STATE',
          isFraudHeld: false,
          fraudHoldMeta: null,
          shipment: {
            flowState: null,
            carrier,
            guideNumber:
              'guideNumber' in typed ? typed.guideNumber : row.shipping_guide_number,
            ...codes,
            quote: null,
            destination: null,
            documentStorageKey:
              'documentStorageKey' in typed
                ? typed.documentStorageKey
                : row.shipping_document_url,
            courierOseId: 'courierOseId' in typed ? typed.courierOseId : (row.shipping_ose_id ?? null),
            emittedAt: 'emittedAt' in typed ? typed.emittedAt : (row.shipping_emitted_at ?? null),
            emissionSource:
              'emissionSource' in typed ? typed.emissionSource : row.shipping_emission_source,
          },
        };
      }),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockImplementation(async (args: any) => ({
        id: 'typed-guide-state',
        ...args?.create,
      })),
    },
    orderShipment: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockImplementation(async ({ data }: any) => {
        Object.assign(typed, data);
        return {};
      }),
      upsert: jest.fn().mockImplementation(async (args: any) => {
        Object.assign(typed, args?.create);
        return { ...args?.create };
      }),
    },
    // persistGuideRecord → [carrier, guide, security, shalomClave, document, source, oseId, orderId]
    $executeRaw: jest.fn(async (_tpl: unknown, ...values: any[]) => {
      [
        row.shipping_carrier,
        row.shipping_guide_number,
        row.shipping_security_code,
        row.shipping_shalom_clave,
        row.shipping_document_url,
        row.shipping_emission_source,
        row.shipping_ose_id,
      ] = values;
      return 1;
    }),
    $queryRaw: jest.fn(async (strings?: TemplateStringsArray) => {
      const sql = strings?.join('?') ?? '';
      const out: any = { ...row, shipping_emitted_at: new Date('2026-11-24T16:59:45Z') };
      // Fase 4: la fila COMPLETA que relee writeTypedState (espejo §4.2).
      if (sql.includes('"grossTotalPen"')) out.salesId = 'SALES-STATE';
      return [out];
    }),
  };
  return prisma;
};

export const baseDetails = {
  street: 'Av Andromeda Oeste 180',
  reference: 'Condominio Floresta Sur Edif E Dpto 507',
  addressCard: 'Av Andromeda Oeste 180, Chiclayo, Lambayeque, Perú',
  city: 'Chiclayo',
  province: 'Lambayeque',
  latitude: -12.1695115,
  longitude: -77.0092996,
  deliveryType: 'D',
  receiverPhone: '926713548',
  receiverEmail: 'matiasrodriguezdominguez@hotmail.com',
  cargoFlag: '1',
  polygon: '8317',
  ubigeoId: '1399',
};

export const detailsProvider = {
  getDetails: jest.fn(),
};
