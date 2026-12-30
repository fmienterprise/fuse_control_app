import { PrismaShippingDataAdapter } from './prisma-shipping-data.adapter';

/**
 * T41 (S1) — BURRADA #1: `fetchQuoteBultoTiers`
 * (`prisma-shipping-data.adapter.ts:97-101`, invocado por
 * `list-shipments.use-case.ts:56`) carga TODAS las filas de `orders_journal`
 * y TODAS las tipadas `orders` en cada llamada. Con `orderNumber` la lectura
 * se acota al UN pedido; SIN él conserva la lista completa SIN CAMBIO (el
 * listado de ventas y las páginas de envíos dependen de las listas completas).
 */
describe('PrismaShippingDataAdapter.fetchQuoteBultoTiers — lectura acotada (T41)', () => {
  const makePrisma = () => ({
    orderJournal: {
      findMany: jest.fn().mockResolvedValue([{ id: 'j-1', salesId: 'S-1' }]),
    },
    order: {
      findMany: jest.fn().mockResolvedValue([
        { salesId: 'S-1', shipment: { quote: { bulto: 'caja_xs' } } },
      ]),
    },
  });

  it('sin orderNumber → lectura COMPLETA sin where (listados de ventas/envíos sin cambio)', async () => {
    const prisma = makePrisma();
    const adapter = new PrismaShippingDataAdapter(prisma as any);

    const rows = await adapter.fetchQuoteBultoTiers();

    expect(prisma.orderJournal.findMany).toHaveBeenCalledTimes(1);
    const args = prisma.orderJournal.findMany.mock.calls[0][0];
    expect(args.where).toBeUndefined();
    expect(args).toEqual({ select: { id: true, salesId: true } });
    expect(rows).toEqual([{ id: 'j-1', quote_bulto: 'caja_xs' }]);
  });

  it('con orderNumber → journal Y orders acotados al UN pedido', async () => {
    const prisma = makePrisma();
    const adapter = new PrismaShippingDataAdapter(prisma as any);

    await (adapter as any).fetchQuoteBultoTiers('#1727');

    const journalArgs = prisma.orderJournal.findMany.mock.calls[0][0];
    expect(journalArgs.where).toEqual({
      OR: [{ orderNumber: '#1727' }, { bsaleSerialNumber: '#1727' }],
    });
    expect(prisma.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { salesId: { in: ['S-1'] } } }),
    );
  });

  it('con orderNumber sin coincidencia → cero filas y SIN lectura tipada', async () => {
    const prisma = makePrisma();
    prisma.orderJournal.findMany.mockResolvedValue([]);
    const adapter = new PrismaShippingDataAdapter(prisma as any);

    const rows = await (adapter as any).fetchQuoteBultoTiers('#9999');

    expect(rows).toEqual([]);
    expect(prisma.order.findMany).not.toHaveBeenCalled();
  });
});
