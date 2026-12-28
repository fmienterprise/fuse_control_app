import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ShippingController } from './shipping.controller';
import { SwitchCarrierUseCase } from '../application/switch-carrier.use-case';
import { PrismaShippingDataAdapter } from './prisma-shipping-data.adapter';

/**
 * T28 — POST /shipping/shipments/:id/switch-carrier PERSISTE de verdad.
 *
 * El bug vivo: el endpoint respondía `{success:true}` sin escribir NADA en
 * orders_journal, así que el listado seguía con la courier anterior (el usuario
 * vio «carrier shalom» para #1731 después de un cambio a Olva que decía
 * haber funcionado).
 *
 * Contrato:
 *  · envío sin guía → UPDATE de shipping_carrier + auditoría + éxito;
 *  · guía ya emitida / recojo / carrier inválido → 400 honesto (nunca un
 *    cambio silencioso), pedido inexistente → 404.
 */
const ORDER_ID = '257a2a4d-f4c2-4723-88b6-69492f99f854';

interface RawCall {
  sql: string;
  values: any[];
}

const makePrisma = (order: any) => {
  const queries: RawCall[] = [];
  const updates: RawCall[] = [];
  const capture = (args: any[]): RawCall => {
    const strings = args[0] as TemplateStringsArray;
    const call = { sql: strings.join('?'), values: args.slice(1) };
    return call;
  };
  return {
    $queryRaw: jest.fn((...args: any[]) => {
      queries.push(capture(args));
      if (!order) return [];
      const sql = queries[queries.length - 1].sql;
      if (sql.includes('FROM orders_journal')) return [{ ...order, salesId: 'SALES-SWITCH' }];
      return [];
    }),
    // Fase 3 (T5): `findCarrierSwitchRow` lee del modelo tipado (misma data
    // que el fixture legado) y el puente al legado es por `salesId`.
    orderJournal: {
      findFirst: jest.fn().mockResolvedValue(
        order
          ? {
              id: order.id,
              salesId: 'SALES-SWITCH',
              orderNumber: order.orderNumber,
              documentTypeId: order.documentTypeId,
            }
          : null,
      ),
    },
    order: {
      findUnique: jest.fn().mockResolvedValue(
        order
          ? {
              id: `typed-${order.id}`,
              salesId: 'SALES-SWITCH',
              shipment: {
                carrier: order.shipping_carrier ?? null,
                guideNumber: order.shipping_guide_number ?? null,
                deliveryMode: order.delivery_mode ?? null,
              },
            }
          : null,
      ),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockResolvedValue({}),
    },
    orderShipment: {
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockImplementation(async (args: any) => ({ ...args?.create })),
    },
    $executeRaw: jest.fn((...args: any[]) => {
      updates.push(capture(args));
      return 1;
    }),
    queries,
    updates,
  } as any;
};

const makeController = (prisma: any, audit?: any) =>
  new ShippingController(
    {
      switchCarrier: new SwitchCarrierUseCase(new PrismaShippingDataAdapter(prisma), audit),
    } as any,
    {} as any,
    {} as any,
  );

const pendingOrder = (overrides: any = {}) => ({
  id: ORDER_ID,
  orderNumber: '#1731',
  documentTypeId: 50,
  shipping_carrier: null,
  shipping_guide_number: null,
  ...overrides,
});

describe('POST /shipping/shipments/:id/switch-carrier — persiste el courier (T28)', () => {
  it('escribe shipping_carrier en orders_journal y devuelve éxito (antes era un no-op)', async () => {
    const prisma = makePrisma(pendingOrder());
    const audit = { write: jest.fn().mockResolvedValue(null) };
    const controller = makeController(prisma, audit);

    const res = await controller.switchCarrier(
      ORDER_ID,
      { carrier: 'olva' },
      { id: 'user-1', role: 'ADMIN', email: 'samir@fuseapprl.com' } as any,
    );

    expect(res).toEqual({
      success: true,
      id: ORDER_ID,
      orderNumber: '#1731',
      carrier: 'olva',
      message: 'Transportista cambiado exitosamente a Olva Courier',
    });

    // Contract §4.2: shipping_carrier es columna dropeada — el legado solo
    // conserva el pisón de keep-list `updatedAt`; el courier vive tipado.
    expect(prisma.updates).toHaveLength(1);
    expect(prisma.updates[0].sql).toContain('UPDATE orders_journal');
    expect(prisma.updates[0].sql).toContain('"updatedAt"');
    expect(prisma.updates[0].sql).not.toContain('shipping_carrier');
    expect(prisma.updates[0].values).toContain(ORDER_ID);
    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ carrier: 'olva' }),
      }),
    );

    // Auditoría real para el historial de la venta (sin jerga en el texto)
    expect(audit.write).toHaveBeenCalledTimes(1);
    const entry = audit.write.mock.calls[0][0];
    expect(entry.actionCode).toBe('CARRIER_SWITCHED');
    expect(entry.targetRef).toBe(ORDER_ID);
    expect(entry.payloadDiff.text).toContain('Olva Courier');
  });

  it('acepta también el número de pedido (#1731) como identificador', async () => {
    const prisma = makePrisma(pendingOrder());
    const controller = makeController(prisma);

    const res = await controller.switchCarrier('#1731', { carrier: 'shalom' });

    expect(res.carrier).toBe('shalom');
    // Misma garantía que el SQL crudo anterior: el pedido se resuelve también
    // por número de pedido (no solo por UUID).
    const findFirstArgs = prisma.orderJournal.findFirst.mock.calls[0][0];
    expect(findFirstArgs.where).toEqual({ orderNumber: '#1731' });
  });

  it('con guía YA emitida → 400 honesto y NO escribe nada', async () => {
    const prisma = makePrisma(pendingOrder({ shipping_guide_number: '46003610-26' }));
    const audit = { write: jest.fn() };
    const controller = makeController(prisma, audit);

    await expect(
      controller.switchCarrier(ORDER_ID, { carrier: 'shalom' }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.switchCarrier(ORDER_ID, { carrier: 'shalom' }),
    ).rejects.toThrow(/46003610-26/);

    expect(prisma.updates).toHaveLength(0);
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('recojo (documento 49) → 400: no lleva courier de paquetería', async () => {
    const prisma = makePrisma(pendingOrder({ documentTypeId: 49, orderNumber: '#1725' }));
    const controller = makeController(prisma);

    await expect(controller.switchCarrier(ORDER_ID, { carrier: 'olva' })).rejects.toThrow(
      /recojo en tienda/,
    );
    expect(prisma.updates).toHaveLength(0);
  });

  it('carrier inválido → 400 (nunca escribe un valor desconocido)', async () => {
    const prisma = makePrisma(pendingOrder());
    const controller = makeController(prisma);

    await expect(
      controller.switchCarrier(ORDER_ID, { carrier: 'dhl' } as any),
    ).rejects.toThrow(/carrier inválido/);
    expect(prisma.updates).toHaveLength(0);
  });

  it('pedido inexistente → 404 honesto', async () => {
    const prisma = makePrisma(null);
    const controller = makeController(prisma);

    await expect(controller.switchCarrier('no-existe', { carrier: 'olva' })).rejects.toThrow(
      NotFoundException,
    );
    expect(prisma.updates).toHaveLength(0);
  });
});
