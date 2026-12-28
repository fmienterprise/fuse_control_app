import { ShippingController, OlvaTrackingPort } from './shipping.controller';
import { TrackShipmentUseCase } from '../application/track-shipment.use-case';
import { UpdateShalomClaveUseCase } from '../application/update-shalom-clave.use-case';
import { ListShipmentsUseCase } from '../application/list-shipments.use-case';
import { OlvaExtensionUseCase } from '../application/olva-extension.use-case';
import { PrismaShippingDataAdapter } from './prisma-shipping-data.adapter';

/**
 * Arnés compartido de los specs de seguimiento (T19/T26/S33/S35 y T29):
 * construye el controlador delgado con los casos de uso reales sobre los
 * mismos dobles de Prisma/puertos que usaban los specs originales.
 */
export const TEST_SETTINGS = {
  shalomProductId: () => null as string | null,
  shalomOriginAgencyId: () => 532,
  senderDocument: () => null as string | null,
  senderPhone: () => null as string | null,
  shopifyConfigured: () => false,
};

/**
 * Fase 3: convierte la fila legada del fixture (misma data) en el par
 * tipado `orders` + `order_shipments` que la lectura real devuelve,
 * cruzado por `salesId`.
 */
const typedFromLegacyRow = (row: Record<string, unknown> | null) => {
  if (!row) return null;
  const security = (row.shipping_security_code as string) ?? null;
  const clave = (row.shipping_shalom_clave as string) ?? null;
  const carrier = (row.shipping_carrier as string) ?? null;
  let courierVerificationCode: string | null = null;
  let pickupPin: string | null = clave;
  if (security !== null && security !== '') {
    if (carrier === 'shalom' || (clave !== null && clave !== '')) {
      courierVerificationCode = security;
    } else if (/^[0-9]{4}$/.test(security)) {
      pickupPin = security;
    } else {
      courierVerificationCode = security;
      pickupPin = null;
    }
  }
  const branchId = (row.delivery_branch_id as string) ?? null;
  const branchName = (row.delivery_branch_name as string) ?? null;
  const branchAddress = (row.delivery_branch_address as string) ?? null;
  const branch =
    branchId || branchName || branchAddress || row.delivery_branch_found !== undefined
      ? {
          id: branchId,
          name: branchName,
          address: branchAddress,
          department: (row.delivery_branch_department as string) ?? null,
          found: row.delivery_branch_found === true,
        }
      : null;
  const destination =
    row.customer_address !== undefined ||
    row.customer_district !== undefined ||
    row.customer_province !== undefined ||
    branch
      ? {
          address: (row.customer_address as string) ?? null,
          district: (row.customer_district as string) ?? null,
          province: (row.customer_province as string) ?? null,
          branch,
        }
      : null;
  const quote =
    row.quote_bulto !== undefined || row.customer_carrier_hint !== undefined
      ? {
          bulto: (row.quote_bulto as string) ?? null,
          carrierHint: (row.customer_carrier_hint as string) ?? null,
        }
      : null;
  return {
    flowState: (row.shipping_flow_state as string) ?? null,
    carrier,
    guideNumber: (row.shipping_guide_number as string) ?? null,
    courierVerificationCode,
    pickupPin,
    dispatchSerial: (row.shipping_dispatch_serial as string) ?? null,
    dispatchRetry: (row.shipping_dispatch_retry as boolean) ?? null,
    deliveryMode: (row.delivery_mode as string) ?? null,
    emittedAt: row.shipping_emitted_at ?? null,
    courierOseId: (row.shipping_ose_id as string) ?? null,
    destination,
    quote,
    trackingSnapshot: row.shipping_tracking_snapshot ?? null,
  };
};

/**
 * Fase 3 (T5): stores tipados `orders` + `order_shipments` para los specs de
 * la extensión Olva. Los fixtures legados (MISMA data) se convierten aquí:
 *  · filas SIN `id` = prefill (columnas shipping y customer);
 *  · filas CON `id` = candidatos de enrutado por teléfono.
 */
export function olvaTypedStores(opts: { orders: any[]; queryRawRows?: any[] }): any {
  const orders = opts.orders ?? [];
  const queryRawRows = opts.queryRawRows ?? [];
  const prefillRow = queryRawRows.find((row: any) => !row?.id) ?? null;
  const candidateRows = queryRawRows.filter((row: any) => Boolean(row?.id));
  const candidateJournal = candidateRows.map((row: any) => ({
    id: row.id,
    orderNumber: row.orderNumber,
    salesId: `SALES-${row.id}`,
    state: 'COMPLETED',
  }));
  const candidateOrders = candidateRows.map((row: any) => ({
    salesId: `SALES-${row.id}`,
    customerPhone: row.customer_phone ?? null,
  }));
  const typedShipment = prefillRow ? typedFromLegacyRow(prefillRow) : null;
  // Fase 4/contract §4.2: las escrituras de guía son 100% tipadas — el
  // satélite captura los hechos (los specs los observan en lugar del UPDATE).
  const typedShipmentWrites: Array<{ create?: any; data?: any }> = [];
  const mergedShipment = () => ({
    ...typedShipment,
    ...typedShipmentWrites.reduce((acc, write) => ({ ...acc, ...(write.create ?? write.data) }), {}),
  });
  return {
    typedShipmentWrites,
    // Re-lecturas SQL crudas (writeTypedState §4.2 + filas legadas de
    // prefill/routing): la fila COMPLETA se resuelve por id con salesId.
    $queryRaw: jest.fn().mockImplementation(async (strings: any, ...values: any[]) => {
      const sql = String(strings?.join?.('?') ?? strings);
      if (sql.includes('FROM orders_journal WHERE id =')) {
        const all = [...orders, ...queryRawRows.filter((row: any) => row?.id)];
        const match = all.find((order: any) => order?.id === values[0]);
        return match ? [{ ...match, salesId: match.salesId ?? `SALES-${match.id}` }] : [];
      }
      return queryRawRows;
    }),
    orderJournal: {
      findMany: jest.fn().mockImplementation((args: any) =>
        Promise.resolve(args?.where?.id?.not ? candidateJournal : orders),
      ),
      findFirst: jest.fn().mockImplementation((args: any) =>
        Promise.resolve(orders.find((order: any) => order?.id === args?.where?.id) ?? null),
      ),
    },
    order: {
      findUnique: jest.fn().mockImplementation((args: any) => {
        const salesId = args?.where?.salesId;
        const candidate = candidateOrders.find((row) => row.salesId === salesId);
        if (candidate) {
          return Promise.resolve({ id: `typed-${salesId}`, ...candidate, shipment: mergedShipment() });
        }
        const base = orders.find((order: any) => order?.salesId === salesId);
        if (!base) return Promise.resolve(null);
        return Promise.resolve({
          id: `typed-${salesId}`,
          salesId,
          customerPhone: prefillRow ? prefillRow.customer_phone ?? null : base.customer_phone ?? null,
          shipment: mergedShipment(),
        });
      }),
      findMany: jest.fn().mockImplementation((args: any) => {
        const inSalesIds: string[] = args?.where?.salesId?.in ?? [];
        return Promise.resolve(candidateOrders.filter((row) => inSalesIds.includes(row.salesId)));
      }),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockResolvedValue({ id: 'typed-olva' }),
    },
    orderShipment: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockImplementation(async ({ data }: any) => {
        typedShipmentWrites.push({ data });
        return {};
      }),
      upsert: jest.fn().mockImplementation(async (args: any) => {
        typedShipmentWrites.push({ create: args?.create });
        return { ...args?.create };
      }),
    },
  };
}

const typedPrisma = (row: Record<string, unknown> | null) => ({
  // Fase 4/contract §4.2: la re-lectura de writeTypedState necesita la fila
  // legada CON salesId (puente al modelo tipado).
  $queryRaw: jest.fn().mockResolvedValue(
    row ? [{ ...row, salesId: (row.salesId as string) ?? 'SALES-1' }] : [],
  ),
  orderJournal: {
    findFirst: jest.fn().mockResolvedValue(
      row
        ? {
            id: (row.id as string) ?? 'ord-1',
            salesId: 'SALES-1',
            orderNumber: (row.orderNumber as string) ?? '#1',
            customerDniRuc: (row.customerDniRuc as string) ?? null,
            documentTypeId: (row.documentTypeId as number) ?? null,
          }
        : null,
    ),
  },
  order: {
    findUnique: jest.fn().mockResolvedValue(
      row
        ? {
            id: `typed-${(row.id as string) ?? 'ord-1'}`,
            salesId: 'SALES-1',
            customerPhone: (row.customer_phone as string) ?? null,
            shipment: typedFromLegacyRow(row),
          }
        : null,
    ),
    update: jest.fn().mockResolvedValue({}),
    upsert: jest.fn().mockResolvedValue({ id: 'typed-clave' }),
  },
  // Escritura tipada (§4.2): los specs la observan en lugar del UPDATE SQL.
  orderShipment: {
    findUnique: jest.fn().mockResolvedValue(null),
    update: jest.fn().mockResolvedValue({}),
    upsert: jest.fn().mockResolvedValue({}),
  },
});

/**
 * Doble de Prisma Fase 3 para cualquier spec que pase una fila legada
 * (misma data): expone el par tipado `orders` + `order_shipments` que las
 * lecturas del adaptador hacen ahora.
 */
export const makeTypedPrisma = typedPrisma;

/** Controlador de tracking a partir de la fila devuelta por $queryRaw. */
export function makeTrackingController(
  row: Record<string, unknown> | null,
  port: OlvaTrackingPort,
  portal?: any,
): { controller: ShippingController; prisma: any } {
  const prisma = typedPrisma(row);
  return {
    controller: makeTrackingControllerWithPrisma(prisma, port, portal),
    prisma,
  };
}

/** Controlador de tracking sobre un doble de Prisma ya construido. */
export function makeTrackingControllerWithPrisma(
  prisma: any,
  port: OlvaTrackingPort,
  portal?: any,
): ShippingController {
  const shalomPortal = portal ?? { fetchInTransitTracking: jest.fn().mockResolvedValue(null) };
  return new ShippingController(
    {
      trackShipment: new TrackShipmentUseCase(
        new PrismaShippingDataAdapter(prisma),
        port,
        shalomPortal as any,
      ),
    } as any,
    {} as any,
    {} as any,
  );
}

/** Controlador para el flujo T29 de cambio de clave Shalom. */
export function makeClaveController(
  row: Record<string, unknown> | null,
  updatePickupCodeMock?: jest.Mock,
): {
  controller: ShippingController;
  prisma: any;
  shalomPort: any;
  audit: any;
} {
  const prisma = {
    ...typedPrisma(row),
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  const shalomPort = {
    getProductCatalog: jest.fn(),
    getAgencyRestrictions: jest.fn(),
    updatePickupCode: updatePickupCodeMock ?? jest.fn().mockResolvedValue(true),
  };
  const audit = { write: jest.fn().mockResolvedValue(undefined) };
  const controller = new ShippingController(
    {
      updateShalomClave: new UpdateShalomClaveUseCase(
        new PrismaShippingDataAdapter(prisma),
        shalomPort as any,
        TEST_SETTINGS as any,
        audit,
      ),
    } as any,
    {} as any,
    {} as any,
  );
  return { controller, prisma, shalomPort, audit };
}

/** Controlador para el listado con filtro (?orderNumber=) del S33. */
export function makeListShipmentsController(
  mapper: any,
  packageFit: any,
  prisma: any,
): ShippingController {
  return new ShippingController(
    {
      listShipments: new ListShipmentsUseCase(
        mapper as any,
        packageFit as any,
        new PrismaShippingDataAdapter(prisma),
        TEST_SETTINGS as any,
      ),
    } as any,
    {} as any,
    {} as any,
  );
}

/** Controlador para persistir el snapshot Olva desde la extensión (S35). */
export function makeOlvaSnapshotController(prisma: any, audit: any): ShippingController {
  return new ShippingController(
    {
      olvaExtension: new OlvaExtensionUseCase(new PrismaShippingDataAdapter(prisma), audit),
    } as any,
    {} as any,
    {} as any,
  );
}
