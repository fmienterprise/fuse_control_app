import { PrismaShippingDataAdapter } from './prisma-shipping-data.adapter';

const EXCLUDE_ID = '257a2a4d-f4c2-4723-88b6-69492f99f854';

function makePrisma() {
  return {
    orderJournal: { findMany: jest.fn().mockResolvedValue([]) },
    order: { findMany: jest.fn().mockResolvedValue([]) },
    orderShipment: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn().mockResolvedValue([]),
  } as any;
}

/**
 * B6 (T58) — `findPhoneCandidateOrders` se ejecuta en la ruta de la
 * extensión Olva (olva-extension.use-case): antes cargaba TODOS los journals
 * no-FAILED y filtraba teléfono/guía/límite en JS. Ahora el filtro de
 * teléfono (dígitos, últimos 9), la exclusión de journals con guía y el
 * límite viven en UNA consulta SQL acotada con parámetros ATADOS (tagged
 * template, nunca interpolación de texto).
 */
describe('PrismaShippingDataAdapter — findPhoneCandidateOrders (B6/T58): filtro y límite en la DB', () => {
  it('emite UNA consulta cruda acotada (regexp_replace + NOT EXISTS de guía + LIMIT) sin tocar findMany', async () => {
    const prisma = makePrisma();
    prisma.$queryRaw.mockResolvedValue([{ id: 'j1', orderNumber: '#1800' }]);
    const adapter = new PrismaShippingDataAdapter(prisma);

    const rows = await adapter.findPhoneCandidateOrders(EXCLUDE_ID, '999888777', 5);

    // La carga completa desaparece: ninguna query tipada de tablas enteras.
    expect(prisma.orderJournal.findMany).not.toHaveBeenCalled();
    expect(prisma.order.findMany).not.toHaveBeenCalled();
    expect(prisma.orderShipment.findMany).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);

    const [strings, ...params] = prisma.$queryRaw.mock.calls[0];
    const sql = Array.isArray(strings) ? strings.join('?') : String(strings);

    // Filtro de teléfono con el MISMO criterio que digitsOnly().slice(-9)
    expect(sql).toContain('regexp_replace');
    expect(sql).toContain('right(');
    // Exclusión del pedido actual + estado distinto de FAILED
    expect(sql).toContain('j.id <>');
    expect(sql).toContain("j.state <> 'FAILED'");
    // Sin guía emitida (el LEFT/NOT EXISTS replica guidedSalesIds)
    expect(sql).toContain('NOT EXISTS');
    expect(sql).toContain('"guide_number" IS NOT NULL');
    // Límite aplicado por la DB, no en JS
    expect(sql).toContain('LIMIT');
    // Parámetros ATADOS en orden (excludeOrderId, phoneLast9, limit)
    expect(params).toEqual([EXCLUDE_ID, '999888777', 5]);
    // Nunca interpolados en el texto SQL
    expect(sql).not.toContain(EXCLUDE_ID);
    expect(sql).not.toContain('999888777');
  });

  it('devuelve exactamente {id, orderNumber} de las filas que la DB devolvió (forma de respuesta intacta)', async () => {
    const prisma = makePrisma();
    prisma.$queryRaw.mockResolvedValue([
      { id: 'j1', orderNumber: '#1800' },
      { id: 'j2', orderNumber: '#1799' },
    ]);

    const rows = await new PrismaShippingDataAdapter(prisma).findPhoneCandidateOrders(
      EXCLUDE_ID,
      '999888777',
      5,
    );

    expect(rows).toEqual([
      { id: 'j1', orderNumber: '#1800' },
      { id: 'j2', orderNumber: '#1799' },
    ]);
  });
});
