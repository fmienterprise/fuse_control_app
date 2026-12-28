import { ADD_ONLY_SCHEMA_DDL } from './shared/infrastructure/prisma.service';
import {
  extractClientInfo,
  IngestBsaleDocumentUseCase,
} from './modules/sales/application/use-cases/ingest-bsale-document.use-case';
import { PrismaOrderJournalRepository } from './modules/sales/infrastructure/prisma-order-journal.repository';
import { ShipmentMapperService } from './modules/shipping/infrastructure/shipment-mapper.service';

describe('persisted carrier hint regression probes', () => {
  it('Fase 4: la columna customer_carrier_hint ya no se añade en runtime (vive en order_shipments.quote §4.2)', () => {
    // DB-01 cerrado: el ALTER TABLE runtime desapareció de prisma.service.ts.
    const joined = ADD_ONLY_SCHEMA_DDL.join('\n');
    expect(joined).not.toContain('customer_carrier_hint');
    expect(joined).not.toContain('ADD COLUMN');
    // La extracción del atributo AGENCIA sigue intacta en la ingesta.
    expect(
      extractClientInfo({} as any, [
        { dynamicAttribute: { name: 'AGENCIA' }, value: ' OLVA ' },
      ]).customerCarrierHint,
    ).toBe('OLVA');
    expect(
      extractClientInfo({} as any, [{ name: 'AGENCIA', value: '  ' }]).customerCarrierHint,
    ).toBeNull();
  });

  it('persists an AGENCIA-only hint during ingestion', async () => {
    const repo = {
      findByBsaleDocumentId: jest.fn().mockResolvedValue(null),
      createOrderWithLines: jest.fn().mockResolvedValue({ id: 'j1' }),
      saveContactFields: jest.fn().mockResolvedValue(undefined),
    };
    const erp = {
      readDocumentWithAttributes: jest.fn().mockResolvedValue({
        document: { id: 1, documentType: { id: 50 }, client: {}, details: { items: [] } },
        rawAttributes: [{ name: 'AGENCIA', value: ' OLVA DELIVERY ' }],
      }),
    };
    await new IngestBsaleDocumentUseCase(repo as any, erp as any, { write: jest.fn() } as any).execute(
      { bsaleDocumentId: 1 },
    );
    expect(repo.saveContactFields).toHaveBeenCalledWith(
      'j1',
      expect.objectContaining({ customerCarrierHint: 'OLVA DELIVERY' }),
    );
  });

  it('uses COALESCE for every contact assignment including the hint', async () => {
    // Contract §4.2: el legado SOLO conserva la keep-list customer_phone con
    // su COALESCE; address/district/hint son columnas dropeadas y el relleno
    // («solo se rellena lo vacío») se resuelve en destination/quote tipados.
    const $executeRaw = jest.fn().mockResolvedValue(1);
    const $queryRaw = jest.fn(async () => [{ id: 'j1', salesId: 'SALES-j1' }]);
    const order = {
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockImplementation(async (args: any) => ({
        id: 'typed-hint',
        ...args?.create,
      })),
    };
    const orderShipment = {
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockImplementation(async (args: any) => ({ ...args?.create })),
    };
    await new PrismaOrderJournalRepository({
      $executeRaw,
      $queryRaw,
      order,
      orderShipment,
    } as any).saveContactFields('j1', {
      customerCarrierHint: 'OLVA',
    });
    const [strings, ...values] = $executeRaw.mock.calls[0];
    const sql = strings.join('?');
    expect(sql).toContain('customer_phone = COALESCE(customer_phone');
    expect(sql).not.toContain('customer_carrier_hint');
    expect(sql.match(/customer_phone\s*=/g)).toHaveLength(1);
    expect(values).toEqual([null, 'j1']);
    // El hint persistido llega al quote tipado con el MISMO valor.
    expect(orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          quote: expect.objectContaining({ carrierHint: 'OLVA' }),
        }),
      }),
    );
  });

  it('ignores address2 (plain address line), resolves persisted hint, then variant 454', async () => {
    const order = (id: string, n: number) => ({
      id,
      salesId: `SALES-${n}`,
      orderNumber: `#${n}`,
      state: 'COMPLETED',
      documentTypeId: 50,
      shippingServiceVariantId: 454,
      customerName: id,
      customerDniRuc: '1',
      grossTotalPen: 100,
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
    });
    const prisma = {
      orderJournal: {
        findMany: jest
          .fn()
          .mockResolvedValue([order('a', 3), order('b', 2), order('c', 1)]),
      },
      // Fase 3: el hint persistido vive en `order_shipments.quote` (modelo
      // tipado); misma data que el fixture legado anterior.
      order: {
        findMany: jest.fn().mockResolvedValue([
          {
            salesId: 'SALES-3',
            isFraudHeld: false,
            fraudHoldMeta: null,
            customerPhone: null,
            shipment: {
              flowState: null,
              carrier: null,
              guideNumber: null,
              courierVerificationCode: null,
              pickupPin: null,
              destination: null,
              quote: { carrierHint: 'OLVA' },
            },
          },
          {
            salesId: 'SALES-2',
            isFraudHeld: false,
            fraudHoldMeta: null,
            customerPhone: null,
            shipment: {
              flowState: null,
              carrier: null,
              guideNumber: null,
              courierVerificationCode: null,
              pickupPin: null,
              destination: null,
              quote: { carrierHint: 'OLVA DELIVERY' },
            },
          },
        ]),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    const destinations = {
      getDestinations: jest.fn().mockResolvedValue({ '#3': { address2: 'SHALOM' } }),
    };
    const result = await new ShipmentMapperService(prisma as any, destinations as any).listShipments();
    const byId = Object.fromEntries(result.items.map((x: any) => [x.id, x]));
    // a: address2='SHALOM' de Shopify ya NO es preferencia de courier (es la
    // línea 2 de la dirección, ej. «Casa, depto 302»): manda el hint persistido.
    expect(byId.a).toMatchObject({ carrier: 'olva', customerCarrierHint: 'OLVA' });
    expect(byId.b).toMatchObject({ carrier: 'olva', customerCarrierHint: 'OLVA DELIVERY' });
    expect(byId.c).toMatchObject({ carrier: 'shalom', customerCarrierHint: null });
  });
});
