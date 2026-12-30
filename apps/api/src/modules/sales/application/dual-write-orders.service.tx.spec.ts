import { loadLegacyOrderRow, writeTypedState } from './dual-write-orders.service';

/**
 * T50 (S1) — R2.14: protección contra lost updates en `writeTypedState`.
 *
 * La escritura tipada es un read-modify-write (lee `orders`/`order_shipments`
 * vivos, hace merge del mapa §4.2 y escribe): sin bloqueo, el poller BSale y
 * una acción de usuario leen el mismo estado y la última escritura pisa a la
 * otra. La corrección convierte la RELECTURA de la fila legada (por la que
 * pasa TODA escritura tipada) en un `SELECT … FOR UPDATE`: dentro de una
 * transacción el bloqueo se retiene hasta el commit y serializa el RMW
 * completo por pedido (fila legada = mutex por orden; todo escritor tipado
 * pasa por esta relectura ANTES de tocar `orders`/`order_shipments`, así el
 * orden de bloqueo es siempre legado → tipado y no puede haber deadlocks).
 * La lectura de scripts (`loadLegacyOrderRow`) NO se bloquea: es solo
 * lectura y corre en procesos fuera de la app.
 */
const LEGACY_ID = '257a2a4d-f4c2-4723-88b6-69492f99f854';

const makeRow = (over: Record<string, any> = {}) => ({
  id: LEGACY_ID,
  salesId: 'SALES-WTS-TX',
  orderNumber: '#1902',
  source: 'SHOPIFY',
  channel: 'WEB',
  state: 'COMPLETED',
  documentTypeId: 50,
  customerName: 'Cliente FUSE',
  customerDniRuc: '61137172',
  grossTotalPen: '173.44',
  paidAt: new Date('2026-11-20T10:05:00Z'),
  createdAt: new Date('2026-11-20T10:00:00Z'),
  updatedAt: new Date('2026-11-20T10:00:00Z'),
  shipping_dispatch_retry: false,
  fraud_hold: false,
  fraud_hold_reason: null,
  fraud_hold_by: null,
  fraud_hold_at: null,
  fraud_hold_released_by: null,
  fraud_hold_released_at: null,
  sales_channel: null,
  seller_name: null,
  customer_instagram: null,
  customer_address: null,
  customer_district: null,
  customer_province: null,
  customer_carrier_hint: null,
  delivery_mode: null,
  delivery_courier: null,
  delivery_choice_source: null,
  delivery_choice_conflict: false,
  delivery_address2_raw: null,
  ...over,
});

const makeDouble = (over: Record<string, any> = {}): any => ({
  $queryRaw: jest.fn(async (..._args: any[]): Promise<any> => [{ ...makeRow() }]),
  order: {
    findUnique: jest.fn().mockResolvedValue({ id: 'typed-order', salesId: 'SALES-WTS-TX' }),
    update: jest.fn().mockResolvedValue({}),
    upsert: jest
      .fn()
      .mockImplementation(async (args: any) => ({ id: 'typed-order', ...args?.create })),
  },
  orderShipment: {
    findUnique: jest.fn().mockResolvedValue(null),
    update: jest.fn().mockResolvedValue({}),
    upsert: jest.fn().mockImplementation(async (args: any) => ({ ...args?.create })),
  },
  ...over,
});

describe('writeTypedState — R2.14: bloqueo pesimista del read-modify-write tipado', () => {
  it('la relectura de escritura es un SELECT … FOR UPDATE (bloqueo de fila por pedido)', async () => {
    const dbl = makeDouble();

    await writeTypedState(dbl as any, LEGACY_ID, {
      groups: ['carrier'],
      values: { carrier: 'shalom' },
    });

    const readCall = dbl.$queryRaw.mock.calls.find((call: any[]) =>
      String(call[0].join('?')).includes('FROM orders_journal WHERE id ='),
    );
    expect(readCall).toBeDefined();
    expect(String(readCall![0].join('?'))).toContain('FOR UPDATE');
  });

  it('el bloqueo se emite ANTES de leer el estado tipado vivo y de escribir (RMW serializado)', async () => {
    const dbl = makeDouble();

    await writeTypedState(dbl as any, LEGACY_ID, {
      groups: ['carrier'],
      values: { carrier: 'shalom' },
    });

    const lockOrder = dbl.$queryRaw.mock.invocationCallOrder[0];
    const readOrder = dbl.order.findUnique.mock.invocationCallOrder[0];
    const writeOrder = dbl.orderShipment.upsert.mock.invocationCallOrder[0];
    expect(lockOrder).toBeLessThan(readOrder);
    expect(readOrder).toBeLessThan(writeOrder);
  });

  it('dentro de $transaction el SELECT … FOR UPDATE corre en el handle del tx (hasta el commit)', async () => {
    const tx = makeDouble();
    const root = makeDouble();
    root.$transaction = jest.fn(async (cb: (handle: any) => Promise<any>) => cb(tx));

    await root.$transaction((handle: any) =>
      writeTypedState(handle, LEGACY_ID, { groups: ['carrier'], values: { carrier: 'olva' } }),
    );

    const txSqls = tx.$queryRaw.mock.calls.map((call: any[]) => String(call[0].join('?')));
    expect(txSqls.some((sql: string) => sql.includes('FOR UPDATE'))).toBe(true);
    expect(root.$queryRaw).not.toHaveBeenCalled();
    expect(root.orderShipment.upsert).not.toHaveBeenCalled();
  });

  it('PRESERVE: la lectura de scripts (loadLegacyOrderRow) queda SIN bloqueo', async () => {
    const dbl = makeDouble();

    await loadLegacyOrderRow(dbl as any, LEGACY_ID);

    expect(dbl.$queryRaw).toHaveBeenCalledTimes(1);
    const sql = String(dbl.$queryRaw.mock.calls[0][0].join('?'));
    expect(sql).toContain('FROM orders_journal WHERE id =');
    expect(sql).not.toContain('FOR UPDATE');
  });

  it('PRESERVE: el merge del mapa §4.2 no cambia (bloque vivo + valor explícito)', async () => {
    const dbl = makeDouble({
      orderShipment: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'ship-1',
          orderId: 'typed-order',
          quote: { bulto: '2', zona: 'lima', carrierHint: null },
          destination: { address: 'Antigua 1', district: null },
        }),
        update: jest.fn().mockResolvedValue({}),
        upsert: jest.fn().mockResolvedValue({}),
      },
    });

    await writeTypedState(dbl as any, LEGACY_ID, {
      groups: ['quote'],
      values: { quote: { carrierHint: 'Olva Delivery' } },
    });

    expect(dbl.orderShipment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orderId: 'typed-order' },
        data: expect.objectContaining({
          quote: { bulto: '2', zona: 'lima', carrierHint: 'Olva Delivery' },
        }),
      }),
    );
  });
});
