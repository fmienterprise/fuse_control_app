import { PrismaShippingDataAdapter } from './prisma-shipping-data.adapter';

/**
 * T50 (S1) — R2.11: escrituras duales atómicas del adaptador de envíos.
 *
 * Cada par «escritura tipada (writeTypedState) + pisón legado
 * `UPDATE orders_journal SET "updatedAt" = NOW()`» debe ocurrir dentro de
 * UNA `$transaction` (forma callback, T46): si entre ambas falla algo, la
 * transacción revierte y tipado/legado no quedan divergentes.
 *
 * El doble distingue `root` (el cliente Prisma, dueño de `$transaction`)
 * de `tx` (el handle que el ORM entrega al callback): si la ruta ejecuta
 * cualquiera de sus dos escrituras sobre `root`, la escritura quedó FUERA
 * de la transacción y el test falla. `saveTrackingSnapshot` además parsea
 * el JSON ANTES de abrir la transacción (JSON malformado ⇒ 0 escrituras).
 */
const ORDER_ID = '257a2a4d-f4c2-4723-88b6-69492f99f854';

const makeRow = (over: Record<string, any> = {}) => ({
  id: ORDER_ID,
  salesId: 'SALES-ADAPTER-TX',
  orderNumber: '#1801',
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
  fraud_hold: false,
  fraud_hold_reason: null,
  fraud_hold_by: null,
  fraud_hold_at: null,
  fraud_hold_released_by: null,
  fraud_hold_released_at: null,
  shipping_ose_id: null,
  shipping_carrier: null,
  shipping_security_code: null,
  shipping_shalom_clave: null,
  shipping_tracking_snapshot: null,
  delivery_mode: null,
  delivery_courier: null,
  delivery_branch_id: null,
  delivery_branch_name: null,
  delivery_branch_address: null,
  quote_tariff_pen: null,
  ...over,
});

/** Superficie Prisma (legada + tipada) que registra en qué objeto se ejecuta cada llamada. */
const makeSurface = (row: any): any => ({
  $executeRaw: jest.fn(async (..._args: any[]): Promise<any> => 1),
  $queryRaw: jest.fn(async (..._args: any[]): Promise<any> => [{ ...row }]),
  orderJournal: {
    findFirst: jest.fn().mockResolvedValue({ id: row.id, salesId: row.salesId }),
  },
  order: {
    findUnique: jest.fn().mockResolvedValue({
      id: 'typed-adapter',
      salesId: row.salesId,
      isFraudHeld: false,
      fraudHoldMeta: null,
    }),
    update: jest.fn().mockResolvedValue({}),
    upsert: jest
      .fn()
      .mockImplementation(async (args: any) => ({ id: 'typed-adapter', ...args?.create })),
  },
  orderShipment: {
    findUnique: jest.fn().mockResolvedValue(null),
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

describe('PrismaShippingDataAdapter — R2.11: par tipado+legado en UNA $transaction', () => {
  it('applyFraudHold(held) ejecuta la escritura tipada Y el pisón legado dentro de la misma $transaction', async () => {
    const { root, tx } = makeTxPrisma(makeRow());
    const adapter = new PrismaShippingDataAdapter(root as any);

    await adapter.applyFraudHold(ORDER_ID, {
      held: true,
      reason: 'Contracargo confirmado',
      actor: 'samir@fuseapprl.com',
    });

    expect(root.$transaction).toHaveBeenCalledTimes(1);
    // Escritura tipada (isFraudHeld + fraud_hold_meta) en el handle del tx.
    expect(tx.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { salesId: 'SALES-ADAPTER-TX' },
        data: expect.objectContaining({ isFraudHeld: true }),
      }),
    );
    // Pisón legado keep-list en el MISMO tx.
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(String(tx.$executeRaw.mock.calls[0][0].join('?'))).toContain('"updatedAt"');
    // Nada escrito fuera de la transacción.
    expect(root.order.update).not.toHaveBeenCalled();
    expect(root.order.upsert).not.toHaveBeenCalled();
    expect(root.$executeRaw).not.toHaveBeenCalled();
  });

  it('applyFraudHold(released) lee el meta tipado, escribe y pisa el legado TODO dentro del tx', async () => {
    const { root, tx } = makeTxPrisma(makeRow());
    const adapter = new PrismaShippingDataAdapter(root as any);

    await adapter.applyFraudHold(ORDER_ID, {
      held: false,
      reason: 'Contracargo liberado',
      actor: 'ow@fuseapprl.com',
    });

    expect(root.$transaction).toHaveBeenCalledTimes(1);
    // La lectura del meta vivo (re-lectura) también corre en el tx.
    expect(tx.orderJournal.findFirst).toHaveBeenCalledTimes(1);
    expect(root.orderJournal.findFirst).not.toHaveBeenCalled();
    expect(tx.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          isFraudHeld: false,
          fraudHoldMeta: expect.objectContaining({
            releasedBy: 'ow@fuseapprl.com',
            releasedAt: expect.any(Date),
          }),
        }),
      }),
    );
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(root.order.update).not.toHaveBeenCalled();
    expect(root.$executeRaw).not.toHaveBeenCalled();
  });

  it('setShippingCarrier ejecuta carrier tipado + pisón legado dentro de UNA $transaction', async () => {
    const { root, tx } = makeTxPrisma(makeRow());
    const adapter = new PrismaShippingDataAdapter(root as any);

    await adapter.setShippingCarrier(ORDER_ID, 'shalom');

    expect(root.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ carrier: 'shalom' }),
      }),
    );
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(String(tx.$executeRaw.mock.calls[0][0].join('?'))).toContain('"updatedAt"');
    expect(root.orderShipment.upsert).not.toHaveBeenCalled();
    expect(root.$executeRaw).not.toHaveBeenCalled();
  });

  it('saveTrackingSnapshot persiste snapshot tipado + pisón legado dentro de UNA $transaction', async () => {
    const { root, tx } = makeTxPrisma(makeRow());
    const adapter = new PrismaShippingDataAdapter(root as any);

    await adapter.saveTrackingSnapshot(ORDER_ID, '{"status":"REGISTERED"}');

    expect(root.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ trackingSnapshot: { status: 'REGISTERED' } }),
      }),
    );
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(root.orderShipment.upsert).not.toHaveBeenCalled();
    expect(root.$executeRaw).not.toHaveBeenCalled();
  });

  it('saveTrackingSnapshot con JSON malformado lanza ANTES de abrir transacción y sin NINGUNA escritura', async () => {
    const { root, tx } = makeTxPrisma(makeRow());
    const adapter = new PrismaShippingDataAdapter(root as any);

    await expect(adapter.saveTrackingSnapshot(ORDER_ID, '{"status":')).rejects.toThrow(
      SyntaxError,
    );

    expect(root.$transaction).not.toHaveBeenCalled();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.orderShipment.update).not.toHaveBeenCalled();
    expect(tx.orderShipment.upsert).not.toHaveBeenCalled();
    expect(root.$executeRaw).not.toHaveBeenCalled();
    expect(root.orderShipment.upsert).not.toHaveBeenCalled();
  });
});
