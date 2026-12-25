import {
  FUSE_OLVA_ORIGIN,
  detectCarrierFromFreeText,
  extractShalomAgencyHint,
  resolveShalomAgencyId,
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
      salesId: 'SALES-#1729',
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
      // Fase 3: mismo dato que el fixture legado (hint AGREGADO), en el modelo tipado.
      order: {
        findMany: jest.fn().mockResolvedValue([
          {
            salesId: 'SALES-#1729',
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
    } as any;

    const service = new ShipmentMapperService(prismaMock);
    const result = await service.listShipments();

    expect(result.items[0].carrier).toBe('olva');
    expect(result.items[0].customerCarrierHint).toBe('OLVA DELIVERY');
  });

  it('S33: listShipments usa take: 200 por defecto y listShipments(orderNumber) encuentra órdenes fuera de la ventana (ej. TK08-1065)', async () => {
    const page2Order = {
      id: 'ord-tk08-1065',
      salesId: 'SALES-TK08-1065',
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
      // Fase 3: la guía real sale del modelo tipado (misma data del fixture legado).
      order: {
        findMany: jest.fn().mockResolvedValue([
          {
            salesId: 'SALES-TK08-1065',
            isFraudHeld: false,
            fraudHoldMeta: null,
            customerPhone: null,
            shipment: {
              flowState: 'GUIDE_EMITTED',
              carrier: 'olva',
              guideNumber: '3287402-26',
              courierVerificationCode: null,
              pickupPin: null,
              destination: null,
              quote: null,
            },
          },
        ]),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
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
          salesId: 'SALES-#1810',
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
          salesId: 'SALES-#1811',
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
        // Fase 3: contacto/dirección persistido en el modelo tipado (misma data).
        order: {
          findMany: jest.fn().mockResolvedValue([
            {
              salesId: 'SALES-#1810',
              isFraudHeld: false,
              fraudHoldMeta: null,
              customerPhone: '987654321',
              shipment: {
                flowState: null,
                carrier: null,
                guideNumber: null,
                courierVerificationCode: null,
                pickupPin: null,
                destination: {
                  address: rawHint,
                  district: 'Wanchaq',
                  province: null,
                },
                quote: { carrierHint: rawHint },
              },
            },
            {
              salesId: 'SALES-#1811',
              isFraudHeld: false,
              fraudHoldMeta: null,
              customerPhone: '912345678',
              shipment: {
                flowState: null,
                carrier: null,
                guideNumber: null,
                courierVerificationCode: null,
                pickupPin: null,
                destination: {
                  address: 'Av. Petit Thouars 2200 OLVA',
                  district: 'Lince',
                  province: null,
                },
                quote: { carrierHint: null },
              },
            },
          ]),
        },
        $queryRaw: jest.fn().mockResolvedValue([]),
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

  describe('resolveShalomAgencyId — resolución blindada por dirección, hint, sede y departamento', () => {
    it.each([
      [
        'TK05-2009: Av. Arias Aragüez N.° 836 en Tacna resuelve #533 AV. ARIAS ARAGUEZ (no #36 TACNA CO)',
        { street: 'Av. Arias Aragüez N.° 836', city: 'Tacna', province: 'Tacna' },
        533,
      ],
      [
        'TK05-1993: Ayacucho -Jesus Nazareno resuelve #438 JESUS NAZARENO (no #21 AYACUCHO CO)',
        { street: 'Ayacucho -Jesus Nazareno', city: 'Huamanga', province: 'Ayacucho' },
        438,
      ],
      [
        'TK05-2013: Agencia Shalom Bellavista en San Martín resuelve #359 (no Callao)',
        { street: 'Agencia Shalom Bellavista', city: 'Bellavista', province: 'San Martín' },
        359,
      ],
      [
        'TK05-2012: Agencia Shalom Santa Ana en Huancavelica resuelve #257 BARRIO STA ANA CO',
        { street: 'Agencia Shalom Santa Ana', city: 'Huancavelica', province: null },
        257,
      ],
      [
        'TK05-2005: Agencia Shalom Av. Panamericana en Abancay resuelve #15 ABANCAY CO',
        { street: 'Agencia Shalom Av. Panamericana', city: 'Abancay', province: 'Apurímac' },
        15,
      ],
      [
        'TK05-2006: Agencia Shalom Concepción en Junín resuelve #26 CONCEPCION',
        { street: 'Agencia Shalom Concepción', city: 'Concepción', province: 'Junín' },
        26,
      ],
      [
        'TK05-2008: SULLANA SANTA ROSA en Piura resuelve #35 SULLANA SANTA ROSA',
        { street: 'SULLANA SANTA ROSA', city: 'Sullana / Sullana Santa Rosa', province: 'Piura' },
        35,
      ],
      [
        'TK05-2011: Agencia Shalom Barranca en Lima Provincias resuelve #16 BARRANCA',
        { street: 'Agencia Shalom Barranca', city: 'Barranca', province: 'Lima Provincias' },
        16,
      ],
      [
        'TK05-2014: Agencia Shalom San Jerónimo en Cusco resuelve #203 SAN JERONIMO',
        { street: 'Agencia Shalom San Jerónimo', city: 'San Jerónimo', province: 'Cusco' },
        203,
      ],
      [
        'TK05-2002: ZAPALLAL - AV. ANCÓN en Puente Piedra resuelve #198 ZAPALLAL',
        {
          street: 'ZAPALLAL - AV. ANCÓN (ARRIBA DE PRECIO UNO)',
          city: 'Puente Piedra / Zapallal - Av. Ancón',
          province: 'Lima',
        },
        198,
      ],
      [
        'TK05-2003: santa clara con ciudad basura ccc resuelve #377 SANTA CLARA',
        { street: 'santa clara', city: 'ccc', province: null },
        377,
      ],
      [
        'TK05-1991: URB SANTA ELVIRA en Ate resuelve #630 URB SANTA ELVIRA',
        { street: 'URB SANTA ELVIRA', city: 'Ate-vitarte / Urb Santa Elvira', province: 'Lima' },
        630,
      ],
      [
        'TK05-1994: AV. LUIS EGUIGUREN en Piura resuelve #200 AV. LUIS EGUIGUREN',
        { street: 'AV. LUIS EGUIGUREN', city: 'Piura / Av. Luis Eguiguren', province: 'Piura' },
        200,
      ],
      [
        'TK05-1995: AV. LAMPA en Juliaca resuelve #513 AV. LAMPA',
        { street: 'AV. LAMPA', city: 'San Roman / Juliaca / Av. Lampa', province: 'Puno' },
        513,
      ],
      [
        'TK05-1989: HUAURA en Lima Provincias resuelve #394 HUAURA',
        { street: 'HUAURA', city: 'Huaura', province: 'Lima Provincias' },
        394,
      ],
      [
        'Shopify explicit agency ID in hint: AGENCIA 161 - CHANCAY resuelve #161',
        { agencyHint: 'AGENCIA 161 - CHANCAY', city: 'HUARAL', province: 'Lima (departamento)' },
        161,
      ],
      [
        'Shopify explicit agency ID in hint: AGENCIA 202 - PUENTE SANTA ANITA resuelve #202',
        { agencyHint: 'AGENCIA 202 - PUENTE SANTA ANITA', city: 'LIMA', province: 'Lima (provincia)' },
        202,
      ],
      [
        'Calle genérica sin sede en ciudad ambigua (Huaraz) devuelve null sin adivinar',
        { street: 'Jr. Inexistente 999', city: 'Huaraz', province: 'Ancash' },
        null,
      ],
      [
        'Calle domiciliaria que no coincide con ninguna sede de Tacna cae limpiamente a sede CO #36',
        { street: 'Calle Los Rosales 123', city: 'Tacna', province: 'Tacna' },
        36,
      ],
    ])('%s', (_label, input, expectedId) => {
      expect(resolveShalomAgencyId(input)).toBe(expectedId);
    });

    it('listShipments resuelve TK05-2009 (BSale Redes) a agencia 533 AV. ARIAS ARAGUEZ, nunca 36', async () => {
      const prismaMock = {
        orderJournal: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'ord-tk05-2009',
              salesId: 'SALES-TK05-2009',
              orderNumber: 'TK05-2009',
              source: 'BSALE',
              channel: 'REDES',
              state: 'COMPLETED',
              documentTypeId: 45,
              shippingServiceVariantId: null,
              customerName: 'MARIA MARGARITA CHOQUE CONDORI',
              customerDniRuc: '00444867',
              grossTotalPen: 89,
              createdAt: new Date('2026-12-20T22:12:52Z'),
              updatedAt: new Date('2026-12-20T22:15:00Z'),
            },
          ]),
        },
        $queryRaw: jest.fn().mockResolvedValue([]),
        // Fase 3: contacto/hint persistido en el modelo tipado (misma data).
        order: {
          findMany: jest.fn().mockResolvedValue([
            {
              salesId: 'SALES-TK05-2009',
              isFraudHeld: false,
              fraudHoldMeta: null,
              customerPhone: '913318373',
              shipment: {
                flowState: null,
                carrier: null,
                guideNumber: null,
                courierVerificationCode: null,
                pickupPin: null,
                destination: {
                  address: 'Av. Arias Aragüez N.° 836',
                  district: 'Tacna, Tacna',
                  province: null,
                },
                quote: { carrierHint: 'SHALOM' },
              },
            },
          ]),
        },
      } as any;

      const service = new ShipmentMapperService(prismaMock);
      const res = await service.listShipments();
      const item = res.items[0] as any;
      expect(item.carrier).toBe('shalom');
      expect(item.destinationAgencyId).toBe(533);
      expect(item.destination).toContain('AV. ARIAS ARAGUEZ');
    });

    it('listShipments prioriza dirección, distrito, provincia y teléfono editados en FUSE (persistedContact) sobre Shopify', async () => {
      const prismaMock = {
        orderJournal: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'ord-tk08-1083',
              salesId: 'SALES-#1772',
              orderNumber: '#1772',
              source: 'SHOPIFY',
              channel: 'WEB',
              state: 'COMPLETED',
              documentTypeId: 50,
              shippingServiceVariantId: 453,
              customerName: 'Alan Jesus Alvarez Pineda',
              customerDniRuc: '03153778',
              grossTotalPen: 101,
              createdAt: new Date('2026-12-19T05:18:00Z'),
              updatedAt: new Date('2026-12-22T23:54:00Z'),
            },
          ]),
        },
        $queryRaw: jest.fn().mockResolvedValue([]),
        // Fase 3: contacto persistido en FUSE en el modelo tipado (misma data).
        order: {
          findMany: jest.fn().mockResolvedValue([
            {
              salesId: 'SALES-#1772',
              isFraudHeld: false,
              fraudHoldMeta: null,
              customerPhone: '+51949167087',
              shipment: {
                flowState: null,
                carrier: null,
                guideNumber: null,
                courierVerificationCode: null,
                pickupPin: null,
                destination: {
                  address: 'Real Plaza Santa Clara olva oficina',
                  district: 'Ate',
                  province: 'Lima',
                },
                quote: { carrierHint: null },
              },
            },
          ]),
        },
      } as any;

      const destinationsProvider = {
        getDestinations: jest.fn().mockResolvedValue({
          '#1772': {
            address: 'Ate, santa clara, av santa rosa, mz c lt 5 urb la estrella de santa clara',
            city: 'Lima',
            province: 'Lima (departamento)',
            phone: '+51900000000',
          },
        }),
      } as any;

      const service = new ShipmentMapperService(prismaMock, destinationsProvider);
      const res = await service.listShipments();
      const item = res.items[0] as any;
      expect(item.destinationAddress).toBe('Real Plaza Santa Clara olva oficina');
      expect(item.destination).toContain('Real Plaza Santa Clara olva oficina');
      expect(item.destination).not.toContain('av santa rosa');
      expect(item.destinationDistrict).toBe('Ate');
      expect(item.destinationProvince).toBe('Lima');
      expect(item.customerPhone).toBe('+51949167087');
    });
  });
});
