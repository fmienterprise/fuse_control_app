import { PrismaOrderJournalRepository } from './prisma-order-journal.repository';

/**
 * T50 (S1) — R2.12: `saveContactFields` es un read-modify-write sobre los
 * bloques JSONB tipados `destination`/`quote` (COALESCE «solo se rellena lo
 * vacío»). Sin transacción, el poller BSale y una edición de operador pueden
 * leer el mismo bloque y la última escritura pisa a la otra.
 *
 * La corrección mueve la lectura de los bloques AMBAS escrituras (pisón
 * legado `customer_phone` + espejo tipado) dentro de UNA `$transaction`,
 * leyendo los bloques desde el handle del tx. El doble distingue `root`
 * (dueño de `$transaction`) de `tx`: cualquier llamada sobre `root` dentro
 * del método prueba que algo quedó FUERA de la transacción.
 */
const ORDER_ID = 'journal-contact-tx-1';

const makeRow = () => ({
  id: ORDER_ID,
  salesId: 'SALES-CONTACT-TX',
  orderNumber: '#1901',
  source: 'SHOPIFY',
  channel: 'WEB',
  state: 'RECEIVED',
  documentTypeId: 50,
  customerName: 'Cliente FUSE',
  customerDniRuc: '61137172',
  grossTotalPen: '173.44',
  paidAt: new Date('2026-11-20T10:05:00Z'),
  createdAt: new Date('2026-11-20T10:00:00Z'),
  updatedAt: new Date('2026-11-20T10:00:00Z'),
  customer_phone: null,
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
  quote_bulto: '2',
  quote_zona: 'lima',
  quote_tariff_pen: null,
});

/** Superficie Prisma completa (legada + tipada) que registra el objeto receptor de cada llamada. */
const makeSurface = (row: any): any => ({
  $executeRaw: jest.fn(async (..._args: any[]): Promise<any> => 1),
  $queryRaw: jest.fn(async (..._args: any[]): Promise<any> => [{ ...row }]),
  orderJournal: {
    findFirst: jest.fn().mockResolvedValue({ id: row.id, salesId: row.salesId }),
  },
  order: {
    // Dos lecturas distintas: los bloques (select.shipment) y la fila orders (writeTypedState).
    findUnique: jest.fn(async (args: any) => {
      if (args?.select?.shipment) {
        return {
          shipment: {
            destination: { address: null, district: null, province: 'Lima' },
            quote: { bulto: '2', zona: 'lima', carrierHint: null },
          },
        };
      }
      return { id: 'typed-contact', salesId: row.salesId };
    }),
    update: jest.fn().mockResolvedValue({}),
    upsert: jest
      .fn()
      .mockImplementation(async (args: any) => ({ id: 'typed-contact', ...args?.create })),
  },
  orderShipment: {
    findUnique: jest.fn().mockResolvedValue({
      id: 'ship-contact',
      orderId: 'typed-contact',
      destination: { address: null, district: null, province: 'Lima' },
      quote: { bulto: '2', zona: 'lima', carrierHint: null },
    }),
    update: jest.fn().mockResolvedValue({}),
    upsert: jest.fn().mockImplementation(async (args: any) => ({ ...args?.create })),
  },
});

/** Doble con `$transaction` ACTIVO: `root` abre la transacción y entrega un `tx` DISTINTO. */
const makeTxPrisma = (row: any) => {
  const root = makeSurface(row);
  const tx = makeSurface(row);
  root.$transaction = jest.fn(async (cb: (handle: any) => Promise<any>) => cb(tx));
  return { root, tx };
};

describe('PrismaOrderJournalRepository — R2.12: saveContactFields en UNA $transaction', () => {
  it('ejecuta el UPDATE legado, la lectura de bloques y el espejo tipado TODO dentro del tx', async () => {
    const { root, tx } = makeTxPrisma(makeRow());
    const repo = new PrismaOrderJournalRepository(root as any);

    await repo.saveContactFields(ORDER_ID, {
      customerPhone: '987654321',
      customerAddress: 'Av. Los Rosales 123',
      customerDistrict: 'Los Olivos',
      customerCarrierHint: 'Olva Delivery',
    });

    expect(root.$transaction).toHaveBeenCalledTimes(1);

    // 1) Pisón keep-list (customer_phone) en el tx.
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    const legacySql = String(tx.$executeRaw.mock.calls[0][0].join('?'));
    expect(legacySql).toContain('customer_phone');
    // 2) Lectura de los bloques vivos desde el handle del tx…
    expect(tx.orderJournal.findFirst).toHaveBeenCalledTimes(1);
    expect(tx.order.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ shipment: expect.any(Object) }),
      }),
    );
    // 3) …y escritura tipada en el MISMO tx (RMW completo atómico).
    expect(tx.orderShipment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          destination: expect.objectContaining({
            address: 'Av. Los Rosales 123',
            district: 'Los Olivos',
          }),
          quote: expect.objectContaining({ carrierHint: 'Olva Delivery' }),
        }),
      }),
    );

    // La lectura de los bloques ocurre ANTES de la escritura que los pisa.
    expect(tx.orderJournal.findFirst.mock.invocationCallOrder[0]).toBeLessThan(
      tx.orderShipment.update.mock.invocationCallOrder[0],
    );

    // Nada de esto corrió fuera de la transacción.
    expect(root.$executeRaw).not.toHaveBeenCalled();
    expect(root.$queryRaw).not.toHaveBeenCalled();
    expect(root.orderJournal.findFirst).not.toHaveBeenCalled();
    expect(root.order.findUnique).not.toHaveBeenCalled();
    expect(root.orderShipment.update).not.toHaveBeenCalled();
    expect(root.orderShipment.upsert).not.toHaveBeenCalled();
  });

  it('conserva la semántica COALESCE del §4.2: solo se rellena lo vacío del bloque vivo', async () => {
    const { tx } = makeTxPrisma(makeRow());
    const repo = new PrismaOrderJournalRepository({ ...tx } as any);

    await repo.saveContactFields(ORDER_ID, {
      // address ya está vacío en el bloque vivo → se rellena; el resto del
      // bloque vivo (province/bulto/zona) se conserva en el merge.
      customerAddress: 'Av. Los Rosales 123',
    });

    expect(tx.orderShipment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          destination: expect.objectContaining({
            address: 'Av. Los Rosales 123',
            province: 'Lima',
          }),
          quote: expect.objectContaining({ bulto: '2', zona: 'lima' }),
        }),
      }),
    );
  });
});
