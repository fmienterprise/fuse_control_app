import {
  FUSE_OLVA_ORIGIN,
  detectCarrierFromFreeText,
  extractShalomAgencyHint,
  resolveShipmentOriginLabel,
  ShipmentMapperService,
} from './shipment-mapper.service';

describe('ShipmentMapperService — S4 Olva origin display (OLVA LIMA (Independencia))', () => {
  it('resolveShipmentOriginLabel returns OLVA LIMA (Independencia) for olva and FUSE store for shalom/recojo', () => {
    expect(resolveShipmentOriginLabel('olva')).toBe('OLVA LIMA (Independencia)');
    expect(resolveShipmentOriginLabel('olva')).not.toMatch(/LURIN/i);
    expect(resolveShipmentOriginLabel('shalom')).toBe('Tienda FUSE · Los Olivos (Oficina 3)');
    expect(resolveShipmentOriginLabel('recojo')).toBe('Tienda FUSE · Los Olivos (Oficina 3)');
  });

  it('listShipments maps Olva orders to OLVA LIMA (Independencia) + ubigeo 150112 while preserving Shalom/Recojo origin', async () => {
    const orders = [
      {
        id: 'ord-olva-1',
        orderNumber: '#1801',
        state: 'COMPLETED',
        documentTypeId: 50,
        shippingServiceVariantId: 453,
        customerName: 'Cliente Olva',
        customerDniRuc: '72471355',
        grossTotalPen: 180,
        createdAt: new Date('2026-12-01T10:00:00Z'),
        updatedAt: new Date('2026-12-01T10:05:00Z'),
      },
      {
        id: 'ord-shalom-1',
        orderNumber: '#1802',
        state: 'COMPLETED',
        documentTypeId: 50,
        shippingServiceVariantId: 454,
        customerName: 'Cliente Shalom',
        customerDniRuc: '70112233',
        grossTotalPen: 220,
        createdAt: new Date('2026-12-01T11:00:00Z'),
        updatedAt: new Date('2026-12-01T11:05:00Z'),
      },
      {
        id: 'ord-recojo-1',
        orderNumber: '#1803',
        state: 'COMPLETED',
        documentTypeId: 49,
        shippingServiceVariantId: null,
        customerName: 'Cliente Recojo',
        customerDniRuc: '74986739',
        grossTotalPen: 150,
        createdAt: new Date('2026-12-01T12:00:00Z'),
        updatedAt: new Date('2026-12-01T12:05:00Z'),
      },
    ];

    const prismaMock = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue(orders),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
    } as any;

    const service = new ShipmentMapperService(prismaMock);
    const result = await service.listShipments();

    const olvaShipment = result.items.find((item) => item.orderNumber === '#1801');
    const shalomShipment = result.items.find((item) => item.orderNumber === '#1802');
    const recojoShipment = result.items.find((item) => item.orderNumber === '#1803');

    expect(olvaShipment).toBeDefined();
    expect(olvaShipment!.carrier).toBe('olva');
    expect(olvaShipment!.origin).toBe('OLVA LIMA (Independencia)');
    expect(olvaShipment!.origin).not.toMatch(/LURIN/i);
    expect(olvaShipment!.originUbigeo).toBe('150112');
    expect(olvaShipment!.originCoords).toEqual(FUSE_OLVA_ORIGIN.coords);

    expect(shalomShipment).toBeDefined();
    expect(shalomShipment!.carrier).toBe('shalom');
    expect(shalomShipment!.origin).toBe('Tienda FUSE · Los Olivos (Oficina 3)');
    expect(shalomShipment!.originUbigeo).toBeNull();

    expect(recojoShipment).toBeDefined();
    expect(recojoShipment!.carrier).toBe('recojo');
    expect(recojoShipment!.origin).toBe('Tienda FUSE · Los Olivos (Oficina 3)');
    expect(recojoShipment!.originUbigeo).toBeNull();
  });

  it('uses persisted BSale AGENCIA hint over shippingServiceVariantId 454', async () => {
    const orders = [{
      id: 'ord-agency-1',
      orderNumber: '#1729',
      state: 'COMPLETED',
      documentTypeId: 50,
      shippingServiceVariantId: 454,
      customerName: 'Miguel Angel Rodriguez Carrasco',
      customerDniRuc: '72188944',
      grossTotalPen: 116,
      createdAt: new Date('2026-12-01T10:00:00Z'),
      updatedAt: new Date('2026-12-01T10:05:00Z'),
    }];
    const prismaMock = {
      orderJournal: { findMany: jest.fn().mockResolvedValue(orders) },
      $queryRaw: jest.fn((...args: any[]) => {
        const sql = String(args[0]);
        if (sql.includes('customer_carrier_hint')) {
          return [{ id: 'ord-agency-1', customer_carrier_hint: 'OLVA DELIVERY' }];
        }
        return [];
      }),
    } as any;

    const service = new ShipmentMapperService(prismaMock);
    const result = await service.listShipments();

    expect(result.items[0].carrier).toBe('olva');
    expect(result.items[0].customerCarrierHint).toBe('OLVA DELIVERY');
  });

  it('S33: listShipments usa take: 200 por defecto y listShipments(orderNumber) encuentra órdenes fuera de la ventana (ej. TK08-1065)', async () => {
    const page2Order = {
      id: 'ord-tk08-1065',
      orderNumber: 'TK08-1065',
      bsaleSerialNumber: 'TK08-1065',
      source: 'BSALE',
      state: 'COMPLETED',
      documentTypeId: 45,
      shippingServiceVariantId: 453,
      customerName: 'Cliente Pagina 2',
      customerDniRuc: '71234567',
      grossTotalPen: 140,
      createdAt: new Date('2026-12-01T08:00:00Z'),
      updatedAt: new Date('2026-12-01T08:05:00Z'),
    };
    const prismaMock = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValueOnce(page2Order),
      },
      $queryRaw: jest.fn((...args: any[]) => {
        const sql = String(args[0]);
        if (sql.includes('shipping_guide_number')) {
          return [
            {
              id: 'ord-tk08-1065',
              shipping_carrier: 'olva',
              shipping_guide_number: '3287402-26',
              shipping_security_code: null,
              shipping_flow_state: 'GUIDE_EMITTED',
            },
          ];
        }
        return [];
      }),
    } as any;

    const service = new ShipmentMapperService(prismaMock);
    const filtered = await (service as any).listShipments('TK08-1065');

    expect(prismaMock.orderJournal.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 200 }),
    );
    expect(prismaMock.orderJournal.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orderNumber: 'TK08-1065' } }),
    );
    expect(filtered.total).toBe(1);
    expect(filtered.items).toHaveLength(1);
    expect(filtered.items[0]).toMatchObject({
      id: 'ord-tk08-1065',
      orderNumber: 'TK08-1065',
      carrier: 'olva',
      guideNumber: '3287402-26',
    });

    const missingPrisma = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
    } as any;
    const missingRes = await (new ShipmentMapperService(missingPrisma) as any).listShipments('TK08-9999');
    expect(missingRes).toEqual({ total: 0, items: [] });
  });

  describe('S34-API — detección defensiva de courier y agencia Shalom desde texto libre', () => {
    it('detectCarrierFromFreeText detecta SHALOM y OLVA en texto libre y nunca clasifica "(Recojo en agencia)" como recojo', () => {
      const prodSample = 'Santa Beatriz C-1 SHALOM AV.PACHACUTEC (Recojo en agencia) WANCHAQ · Cuzco';
      expect(detectCarrierFromFreeText(prodSample)).toBe('shalom');
      expect(detectCarrierFromFreeText(null, prodSample)).toBe('shalom');
      expect(detectCarrierFromFreeText('OLVA COURIER', prodSample)).toBe('olva');
      expect(detectCarrierFromFreeText('OLVA LINCE (Recojo en agencia)')).toBe('olva');
      expect(detectCarrierFromFreeText('Av. Arequipa 1234 · Lince')).toBeNull();
      expect(detectCarrierFromFreeText('(Recojo en agencia)')).toBeNull();
      expect(detectCarrierFromFreeText(null, undefined, '')).toBeNull();
    });

    it('extractShalomAgencyHint extrae la referencia de agencia después de SHALOM sin ruido "(Recojo en agencia)"', () => {
      expect(
        extractShalomAgencyHint(
          'Santa Beatriz C-1 SHALOM AV.PACHACUTEC (Recojo en agencia) WANCHAQ · Cuzco',
        ),
      ).toBe('AV.PACHACUTEC WANCHAQ');
      expect(extractShalomAgencyHint('SHALOM - MEGAPLAZA INDEPENDENCIA')).toBe(
        'MEGAPLAZA INDEPENDENCIA',
      );
      expect(extractShalomAgencyHint('SHALOM (Recojo en agencia)')).toBeNull();
      expect(extractShalomAgencyHint('OLVA AV. PACHACUTEC')).toBeNull();
      expect(extractShalomAgencyHint('Av. Arequipa 1234')).toBeNull();
    });

    it('listShipments resuelve carrier=shalom y expone shalomAgencyHint preservando destinationAddress intacto', async () => {
      const rawHint =
        'Santa Beatriz C-1 SHALOM AV.PACHACUTEC (Recojo en agencia) WANCHAQ · Cuzco';
      const orders = [
        {
          id: 'ord-s34-shalom',
          orderNumber: '#1810',
          state: 'COMPLETED',
          documentTypeId: 50,
          shippingServiceVariantId: 453, // incluso si variante dice Lima/Olva
          customerName: 'Cliente Cuzco',
          customerDniRuc: '71112233',
          grossTotalPen: 160,
          createdAt: new Date('2026-12-05T10:00:00Z'),
          updatedAt: new Date('2026-12-05T10:05:00Z'),
        },
        {
          id: 'ord-s34-olva',
          orderNumber: '#1811',
          state: 'COMPLETED',
          documentTypeId: 50,
          shippingServiceVariantId: 454,
          customerName: 'Cliente Olva',
          customerDniRuc: '74445566',
          grossTotalPen: 120,
          createdAt: new Date('2026-12-05T11:00:00Z'),
          updatedAt: new Date('2026-12-05T11:05:00Z'),
        },
      ];
      const prismaMock = {
        orderJournal: { findMany: jest.fn().mockResolvedValue(orders) },
        $queryRaw: jest.fn((...args: any[]) => {
          const sql = String(args[0]);
          if (sql.includes('customer_carrier_hint')) {
            return [
              {
                id: 'ord-s34-shalom',
                customer_address: rawHint,
                customer_district: 'Wanchaq',
                customer_phone: '987654321',
                customer_carrier_hint: rawHint,
              },
              {
                id: 'ord-s34-olva',
                customer_address: 'Av. Petit Thouars 2200 OLVA',
                customer_district: 'Lince',
                customer_phone: '912345678',
                customer_carrier_hint: null,
              },
            ];
          }
          return [];
        }),
      } as any;

      const service = new ShipmentMapperService(prismaMock);
      const res = await service.listShipments();

      const shalomItem = res.items.find((i: any) => i.orderNumber === '#1810') as any;
      const olvaItem = res.items.find((i: any) => i.orderNumber === '#1811') as any;

      expect(shalomItem.carrier).toBe('shalom');
      expect(shalomItem.preferredCarrier).toBe('shalom');
      expect(shalomItem.shalomAgencyHint).toBe('AV.PACHACUTEC WANCHAQ');
      expect(shalomItem.destinationAddress).toContain(rawHint);

      expect(olvaItem.carrier).toBe('olva');
      expect(olvaItem.preferredCarrier).toBe('olva');
      expect(olvaItem.shalomAgencyHint).toBeNull();
      expect(olvaItem.destinationAddress).toBe('Av. Petit Thouars 2200 OLVA');
    });
  });
});
