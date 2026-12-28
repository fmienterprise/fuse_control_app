import { PrismaShippingDataAdapter } from './prisma-shipping-data.adapter';
import { applyUpdateToFixture } from '../flow-actions/sales-flow-actions.harness';

/**
 * Fase 4 (T6) — espejo tipado del adaptador de envíos: cada método que
 * escribe una columna dropeada de `orders_journal` con SQL plano replica el
 * MISMO hecho al modelo tipado (`writeTypedState` §4.2), y la escritura
 * legada se conserva (lecturas kept-on-legacy: getFraudHold, documento
 * courier). La fila legada se relee YA escrita, igual que en producción.
 */
const ORDER_ID = '257a2a4d-f4c2-4723-88b6-69492f99f854';

const makeRow = (over: Record<string, any> = {}) => ({
  id: ORDER_ID,
  salesId: 'SALES-ADAPTER',
  orderNumber: '#1800',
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

const makePrisma = (row: any, opts: { orderExists?: boolean } = {}) => {
  const orderExists = opts.orderExists !== false;
  const fraudHoldMeta =
    row.fraud_hold_reason || row.fraud_hold_by || row.fraud_hold_at
      ? {
          reason: row.fraud_hold_reason ?? null,
          heldBy: row.fraud_hold_by ?? null,
          heldAt: row.fraud_hold_at ?? null,
          releasedBy: row.fraud_hold_released_by ?? null,
          releasedAt: row.fraud_hold_released_at ?? null,
        }
      : null;
  return {
    row,
    $executeRaw: jest.fn(async (strings: TemplateStringsArray, ...args: any[]) => {
      applyUpdateToFixture(strings.join('?'), args, row);
      return 1;
    }),
    $queryRaw: jest.fn(async () => [{ ...row }]),
    // Puente legado → tipado (§4.2) para los hechos que el adaptador lee.
    orderJournal: {
      findFirst: jest.fn().mockResolvedValue({ id: row.id, salesId: row.salesId }),
    },
    order: {
      findUnique: jest
        .fn()
        .mockImplementation(async () =>
          orderExists
            ? {
                id: 'typed-adapter',
                salesId: row.salesId,
                isFraudHeld: row.fraud_hold === true,
                fraudHoldMeta,
              }
            : null,
        ),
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
  };
};

describe('PrismaShippingDataAdapter — espejo tipado Fase 4 (writeTypedState)', () => {
  it('applyFraudHold(held) conserva el UPDATE legado Y escribe isFraudHeld + fraud_hold_meta tipados', async () => {
    const prisma = makePrisma(makeRow());
    const adapter = new PrismaShippingDataAdapter(prisma);

    await adapter.applyFraudHold(ORDER_ID, {
      held: true,
      reason: 'Contracargo confirmado',
      actor: 'samir@fuseapprl.com',
    });

    // Contract §4.2: fraud_hold* es dropeada — el legado solo conserva el
    // pisón de keep-list `updatedAt`; el estado vive en el tipado.
    const legacySql = prisma.$executeRaw.mock.calls[0][0].join('?');
    expect(legacySql).toContain('"updatedAt"');
    expect(legacySql).not.toMatch(/fraud_hold/);
    expect(prisma.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { salesId: 'SALES-ADAPTER' },
        data: expect.objectContaining({
          isFraudHeld: true,
          fraudHoldMeta: expect.objectContaining({
            reason: 'Contracargo confirmado',
            heldBy: 'samir@fuseapprl.com',
            heldAt: expect.any(Date),
            releasedBy: null,
            releasedAt: null,
          }),
        }),
      }),
    );
  });

  it('applyFraudHold(released) conserva el motivo previo en el meta y agrega releasedBy/releasedAt', async () => {
    const prisma = makePrisma(
      makeRow({
        fraud_hold: true,
        fraud_hold_reason: 'Contracargo previo',
        fraud_hold_by: 'ops@fuseapprl.com',
        fraud_hold_at: new Date('2026-12-01T10:00:00Z'),
      }),
    );
    const adapter = new PrismaShippingDataAdapter(prisma);

    await adapter.applyFraudHold(ORDER_ID, {
      held: false,
      reason: null,
      actor: 'owner@fuseapprl.com',
    });

    expect(prisma.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          isFraudHeld: false,
          fraudHoldMeta: expect.objectContaining({
            reason: 'Contracargo previo',
            heldBy: 'ops@fuseapprl.com',
            heldAt: expect.any(Date),
            releasedBy: 'owner@fuseapprl.com',
            releasedAt: expect.any(Date),
          }),
        }),
      }),
    );
  });

  it('setShippingCarrier replica el carrier al tipado; sin fila orders la CREA con el mapa §4.2', async () => {
    const prisma = makePrisma(makeRow(), { orderExists: false });
    const adapter = new PrismaShippingDataAdapter(prisma);

    await adapter.setShippingCarrier(ORDER_ID, 'shalom');

    expect(prisma.order.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { salesId: 'SALES-ADAPTER' },
        create: expect.objectContaining({ salesId: 'SALES-ADAPTER', orderNumber: '#1800' }),
      }),
    );
    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ carrier: 'shalom' }),
      }),
    );
  });

  it('setShalomClave escribe pickupPin (códigos courier §2.2) manteniendo el legado', async () => {
    const prisma = makePrisma(makeRow());
    const adapter = new PrismaShippingDataAdapter(prisma);

    await adapter.setShalomClave(ORDER_ID, '4827');

    // Contract §4.2: shipping_shalom_clave es dropeada — sin escritura legada.
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ pickupPin: '4827', courierVerificationCode: null }),
      }),
    );
  });

  it('applyDeliveryBranch replica mode/courier/branch y el código de seguridad al tipado', async () => {
    const prisma = makePrisma(makeRow());
    const adapter = new PrismaShippingDataAdapter(prisma);

    await adapter.applyDeliveryBranch(ORDER_ID, {
      securityCode: 'HNK9',
      officeId: '161',
      officeName: 'CHANCAY',
      officeAddress: 'PROL SAN MARTIN 403',
    });

    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          deliveryMode: 'courier_branch',
          courierVerificationCode: 'HNK9',
          quote: expect.objectContaining({ courier: 'olva' }),
          destination: expect.objectContaining({
            branch: expect.objectContaining({
              id: '161',
              name: 'CHANCAY',
              address: 'PROL SAN MARTIN 403',
              found: false,
            }),
          }),
        }),
      }),
    );
  });

  it('applyQuoteTariffIfEmpty replica la tarifa a quote.tariffPen', async () => {
    const prisma = makePrisma(makeRow());
    const adapter = new PrismaShippingDataAdapter(prisma);

    await adapter.applyQuoteTariffIfEmpty(ORDER_ID, 'S/ 12.00');

    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          quote: expect.objectContaining({ tariffPen: 'S/ 12.00' }),
        }),
      }),
    );
  });

  it('saveTrackingSnapshot replica el snapshot JSON al tipado (mismo objeto)', async () => {
    const prisma = makePrisma(makeRow());
    const adapter = new PrismaShippingDataAdapter(prisma);

    await adapter.saveTrackingSnapshot(ORDER_ID, '{"status":"REGISTERED"}');

    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          trackingSnapshot: { status: 'REGISTERED' },
        }),
      }),
    );
  });

  it('persistOseId replica el OSE id como TEXTO al tipado', async () => {
    const prisma = makePrisma(makeRow());
    const adapter = new PrismaShippingDataAdapter(prisma);

    await adapter.persistOseId(ORDER_ID, 106620694);

    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ courierOseId: '106620694' }),
      }),
    );
  });
});
