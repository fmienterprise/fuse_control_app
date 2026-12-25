import { assignCarrier, modalityCarrier, ShipmentMapperService } from './shipment-mapper.service';

describe('modalityCarrier — RT LN (documento 51) es recojo', () => {
  it('no trata un RT LN como envío de courier', () => {
    expect(
      modalityCarrier({
        orderNumber: 'TK09-1092',
        documentTypeId: 51,
        shippingServiceVariantId: null,
        shippingTitle: null,
      }),
    ).toBe('recojo');
  });

  it('cuando un RT (49/51) se cambia operativamente a envío (shipping_override), devuelve courier de envío y no recojo', () => {
    expect(
      assignCarrier({
        orderNumber: 'TK09-1110',
        documentTypeId: 51,
        delivery_mode: 'shipping_override',
        shippingServiceVariantId: null,
        shippingTitle: null,
      }),
    ).toBe('olva');

    expect(
      modalityCarrier({
        orderNumber: '#1850',
        documentTypeId: 49,
        delivery_mode: 'shipping_override',
        shippingServiceVariantId: null,
        shippingTitle: 'RECOJO EN TIENDA',
      }),
    ).toBe('olva');
  });
});

describe('4 métodos de envío Shopify — tarifas y coordenadas reales', () => {
  it('distingue LIMA Y CALLAO (SHALOM), LIMA Y CALLAO (OLVA), ENVIO PROVINCIA (SHALOM), tarifas y coordenadas reales', async () => {
    const makeOrder = (orderNumber: string, overrides: any = {}) => ({
      id: `uuid-${orderNumber}`,
      orderNumber,
      state: 'RECEIVED',
      documentTypeId: 50,
      shippingServiceVariantId: 453,
      customerName: 'Cliente FUSE',
      customerDniRuc: '70519307',
      grossTotalPen: 111,
      createdAt: new Date('2026-12-01T19:50:00Z'),
      updatedAt: new Date('2026-12-01T19:51:00Z'),
      ...overrides,
    });

    const prisma = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue([
          makeOrder('#1747', { shippingServiceVariantId: 453, grossTotalPen: 111 }),
          makeOrder('#1748', { shippingServiceVariantId: 453, grossTotalPen: 120 }),
          makeOrder('#1749', { shippingServiceVariantId: 454, grossTotalPen: 150 }),
          makeOrder('#1750', { shippingServiceVariantId: 454, grossTotalPen: 520 }),
        ]),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(1),
    } as any;

    const source = {
      getDestinations: jest.fn().mockResolvedValue({
        '#1747': {
          city: 'Ate Santa Clara',
          province: 'Lima (provincia)',
          latitude: -12.0192052,
          longitude: -76.8887893,
          shippingTitle: 'LIMA Y CALLAO (SHALOM)',
        },
        '#1748': {
          address: 'Jr. Sanchez Cerro Lte 22 Santa Clara Ate - Vitarte Casa Ate',
          city: 'Ate Santa Clara',
          province: 'Lima (provincia)',
          latitude: -12.0192052,
          longitude: -76.8887893,
          shippingTitle: 'LIMA Y CALLAO (OLVA)',
        },
        '#1749': {
          city: 'Arequipa',
          province: 'Arequipa',
          shippingTitle: 'ENVIO PROVINCIA (SHALOM)',
        },
        '#1750': {
          city: 'Arequipa',
          province: 'Arequipa',
          shippingTitle: 'ENVIO PROVINCIA (SHALOM)',
        },
      }),
    };

    const service = new ShipmentMapperService(prisma, source as any);
    const { items } = await service.listShipments();

    const limaShalom = items.find((i: any) => i.orderNumber === '#1747');
    expect(limaShalom.carrier).toBe('shalom');
    expect(limaShalom.amountPen).toBe(12);
    expect(limaShalom.destinationAgencyId).toBeGreaterThan(0);
    expect(limaShalom.destination).toContain('SANTA CLARA');

    const limaOlva = items.find((i: any) => i.orderNumber === '#1748');
    expect(limaOlva.carrier).toBe('olva');
    expect(limaOlva.amountPen).toBe(12);
    expect(limaOlva.destinationAgencyId).toBe(0);
    // Para Olva (envío a domicilio) el destino incluye la dirección completa + distrito/provincia
    expect(limaOlva.destination).toBe(
      'Jr. Sanchez Cerro Lte 22 Santa Clara Ate - Vitarte Casa Ate · Ate Santa Clara · Lima (provincia)',
    );
    expect(limaOlva.destinationAddress).toBe(
      'Jr. Sanchez Cerro Lte 22 Santa Clara Ate - Vitarte Casa Ate',
    );
    // Para Olva el pin del mapa usa las coordenadas reales del cliente, no la tienda FUSE
    expect(limaOlva.destCoords).toEqual([-12.0192052, -76.8887893]);

    const provShalom = items.find((i: any) => i.orderNumber === '#1749');
    expect(provShalom.carrier).toBe('shalom');
    expect(provShalom.amountPen).toBe(17);

    const provGratis = items.find((i: any) => i.orderNumber === '#1750');
    expect(provGratis.carrier).toBe('shalom');
    expect(provGratis.amountPen).toBe(0);
  });
});

describe('S3 — BSale delivery address from persisted DIRECCION + CIUDAD', () => {
  const makeOrder = (source: 'BSALE' | 'SHOPIFY') => ({
    id: `uuid-s3-${source}`,
    salesId: `SALES-s3-${source}`,
    orderNumber: source === 'BSALE' ? '#95008' : '#1751',
    state: 'COMPLETED',
    source,
    documentTypeId: 50,
    shippingServiceVariantId: 453,
    customerName: 'Cliente S3',
    customerDniRuc: '72849102',
    grossTotalPen: 159,
    createdAt: new Date('2026-12-01T10:00:00Z'),
    updatedAt: new Date('2026-12-01T10:05:00Z'),
  });

  const makePrisma = (order: any) => ({
    orderJournal: { findMany: jest.fn().mockResolvedValue([order]) },
    // Fase 3: carrier + contacto persistido en el modelo tipado (misma data
    // que el fixture legado anterior).
    order: {
      findMany: jest.fn().mockResolvedValue([
        {
          salesId: order.salesId,
          isFraudHeld: false,
          fraudHoldMeta: null,
          customerPhone: null,
          shipment: {
            flowState: null,
            carrier: 'olva',
            guideNumber: null,
            courierVerificationCode: null,
            pickupPin: null,
            destination: {
              address: 'Lima - Cercado de Lima',
              district: 'urbanización manzanilla BLOCK F9',
              province: null,
            },
            quote: { carrierHint: null },
          },
        },
      ]),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
  });

  const source = { getDestinations: jest.fn().mockResolvedValue({}) };

  it('joins street, district and province in delivery order without a backfill', async () => {
    const order = makeOrder('BSALE');
    const service = new ShipmentMapperService(makePrisma(order) as any, source as any);

    const { items } = await service.listShipments();
    const shipment = items[0] as any;

    expect(shipment.carrier).toBe('olva');
    expect(shipment.destinationAddress).toBe(
      'urbanización manzanilla BLOCK F9, Cercado de Lima, Lima',
    );
    expect(shipment.destinationDistrict).toBe('Cercado de Lima');
    expect(shipment.destinationProvince).toBe('Lima');
    expect(shipment.destination).toBe(shipment.destinationAddress);
  });

  it('preserves the previous Shopify address path unchanged', async () => {
    const order = makeOrder('SHOPIFY');
    const service = new ShipmentMapperService(makePrisma(order) as any, source as any);

    const { items } = await service.listShipments();
    const shipment = items[0] as any;

    expect(shipment.destinationAddress).toBe('Lima - Cercado de Lima');
    expect(shipment.destinationDistrict).toBe('urbanización manzanilla BLOCK F9');
    expect(shipment.destinationProvince).toBeNull();
    expect(shipment.destination).toBe(
      'Lima - Cercado de Lima · urbanización manzanilla BLOCK F9',
    );
  });
});
