import {
  FUSE_ORIGIN_AGENCY_ID,
  SHALOM_ORIGIN_AGENCIES,
  resolveShalomOriginAgencyId,
  assignCarrier,
  assignShalomAgencyId,
  countShalomDestinationAgencies,
  findNearestShalomAgencyByCoords,
  loadShalomAgencies,
  modalityCarrier,
  ShipmentMapperService,
} from './shipment-mapper.service';

/**
 * T20 — resolución de agencias Shalom con el CATÁLOGO REAL
 * (apps/web/src/lib/shipping/data/shalom-agencies.json, 556 agencias).
 *
 * Regla viva de la raíz del bug: el id 71 («Los Olivos Mayolo») NO existe en
 * el catálogo → POST /api/v1/envia_ya/tariff/calculate respondía 500
 * «Server Error»; el mismo payload con ids reales (origin 175) responde 200.
 * Y el destino NUNCA se resuelve por posición de lista: la lista vieja daba
 * «Chiclayo» a un pedido cuyo destino real era Chincha (id 23).
 */
describe('agencia de origen FUSE (Shalom)', () => {
  it('usa 532 (LIMA / LIMA / INDEPENDENCIA / MEGAPLAZA INDEPENDENCIA, isOrigin:true) por defecto y expone las 2 oficinas fijas', () => {
    expect(resolveShalomOriginAgencyId({})).toBe(532);
    expect(FUSE_ORIGIN_AGENCY_ID).toBe(532);

    expect(SHALOM_ORIGIN_AGENCIES.map((a) => a.id)).toEqual([532, 588]);

    const agency532 = loadShalomAgencies().find((a) => a.id === 532);
    expect(agency532).toBeDefined();
    expect(agency532!.isOrigin).toBe(true);
    expect(agency532!.district).toBe('INDEPENDENCIA');
    expect(agency532!.fullName).toBe('LIMA / LIMA / INDEPENDENCIA / MEGAPLAZA INDEPENDENCIA');

    const agency588 = loadShalomAgencies().find((a) => a.id === 588);
    expect(agency588).toBeDefined();
    expect(agency588!.isOrigin).toBe(true);
    expect(agency588!.district).toBe('INDEPENDENCIA');
  });

  it('se puede sobreescribir con SHALOM_ORIGIN_AGENCY_ID (y un valor inválido vuelve al default)', () => {
    expect(resolveShalomOriginAgencyId({ SHALOM_ORIGIN_AGENCY_ID: '2' })).toBe(2);
    expect(resolveShalomOriginAgencyId({ SHALOM_ORIGIN_AGENCY_ID: '588' })).toBe(588);
    // valores no numéricos / no positivos → default honesto, jamás NaN
    expect(resolveShalomOriginAgencyId({ SHALOM_ORIGIN_AGENCY_ID: 'abc' })).toBe(532);
    expect(resolveShalomOriginAgencyId({ SHALOM_ORIGIN_AGENCY_ID: '-3' })).toBe(532);
    expect(resolveShalomOriginAgencyId({ SHALOM_ORIGIN_AGENCY_ID: '17.5' })).toBe(532);
  });
});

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

describe('assignShalomAgencyId — destino desde el catálogo real (nunca índice)', () => {
  it('«Chiclayo» → la agencia real de Chiclayo con isDestination:true', () => {
    const id = assignShalomAgencyId('Chiclayo');

    // Id tomado DEL catálogo (no inventado): LAMBAYEQUE / CHICLAYO / CHICLAYO
    expect(id).toBe(158);
    const agency = loadShalomAgencies().find((a) => a.id === id);
    expect(agency).toBeDefined();
    expect(agency!.isDestination).toBe(true);
    expect(agency!.department).toBe('LAMBAYEQUE');
    expect(agency!.province).toBe('CHICLAYO');
    expect(agency!.district).toBe('CHICLAYO');
  });

  it('normaliza mayúsculas, espacios y acentos, y es estable (misma entrada → misma agencia)', () => {
    expect(assignShalomAgencyId('  chiclayo ')).toBe(158);
    expect(assignShalomAgencyId('CHICLAYO')).toBe(158);
    expect(assignShalomAgencyId('Chiclayo')).toBe(assignShalomAgencyId('Chiclayo'));
    // jamás depende de la posición del pedido en la ventana
    expect(assignShalomAgencyId('Chiclayo')).not.toBeNull();
  });

  it('resuelve distrito único sin ambigüedad y devuelve null cuando hay múltiples sedes sin desambiguador', () => {
    // Distrito con una sola agencia destino → directo, sin desempate.
    expect(assignShalomAgencyId('Ayacucho')).toBe(21);
    // «Los Olivos» tiene múltiples agencias y «PRO» (Urb. Puertas de Pro, #175)
    // no es sucursal principal → null (nunca auto-elige #175).
    expect(assignShalomAgencyId('Los Olivos')).toBeNull();
    // «Lima» jamás debe resolver a PRO (#175).
    expect(assignShalomAgencyId('Lima')).toBeNull();
    // «Huaraz» es ambigua entre #125 (AV 27 DE NOVIEMBRE CO, distrito HUARAZ)
    // y #732 (HUARAZ INDEPENDENCIA, distrito INDEPENDENCIA) → null.
    expect(assignShalomAgencyId('Huaraz')).toBeNull();
    expect(countShalomDestinationAgencies('Huaraz')).toBe(2);
    expect(countShalomDestinationAgencies('Lima')).toBeGreaterThan(1);
  });

  it('destino desconocido / ausente → null (nunca adivina)', () => {
    expect(assignShalomAgencyId('Atlántida')).toBeNull();
    expect(assignShalomAgencyId('Ciudad de Narnia')).toBeNull();
    expect(assignShalomAgencyId('')).toBeNull();
    expect(assignShalomAgencyId('   ')).toBeNull();
    expect(assignShalomAgencyId(null)).toBeNull();
    expect(assignShalomAgencyId(undefined)).toBeNull();
  });

  it('el contrato viejo (orden, índice) ya no resuelve nada', () => {
    // Antes: assignShalomAgencyId({documentTypeId, shippingServiceVariantId}, idx)
    expect(
      assignShalomAgencyId({ documentTypeId: 50, shippingServiceVariantId: 454 } as any),
    ).toBeNull();
    expect(assignShalomAgencyId(0 as any)).toBeNull();
    expect(assignShalomAgencyId(1 as any)).toBeNull();
  });

  it('nunca devuelve una agencia que no esté marcada como destino', () => {
    const destinations = ['Chiclayo', 'Los Olivos', 'Ayacucho', 'Cusco', 'Trujillo'];
    for (const text of destinations) {
      const id = assignShalomAgencyId(text);
      if (id === null) continue;
      const agency = loadShalomAgencies().find((a) => a.id === id);
      expect(agency?.isDestination).toBe(true);
    }
  });
});

/**
 * T23 — destino REAL en el listado (GET /api/shipping/shipments).
 *
 * El listado viejo asignaba el destino por POSICIÓN de la lista
 * (`PROVINCIA_AGENCIES[idx % 9]`): #1731 (destino real Moquegua · agencia 41)
 * aparecía como «Trujillo · Mansiche 320». Regla: el destino sale de la
 * fuente REAL (dirección de la orden) → agencia + ciudad; sin destino real →
 * «Destino: pendiente» honesto. Jamás un destino inventado por índice.
 */
describe('listShipments — destino real (nunca índice de lista) — T23', () => {
  const makeOrder = (orderNumber: string, overrides: any = {}) => ({
    id: `uuid-${orderNumber}`,
    orderNumber,
    state: 'COMPLETED',
    documentTypeId: 50,
    shippingServiceVariantId: 454,
    customerName: 'Cliente FUSE',
    customerDniRuc: '72471355',
    grossTotalPen: 126.65,
    createdAt: new Date('2026-11-20T10:00:00Z'),
    updatedAt: new Date('2026-11-21T10:00:00Z'),
    ...overrides,
  });

  const makePrisma = (orders: any[]) => ({
    orderJournal: { findMany: jest.fn().mockResolvedValue(orders) },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn().mockResolvedValue(1),
  } as any);

  it('muestra la agencia + ciudad reales cuando la fuente real las conoce, y «Destino: pendiente» cuando no', async () => {
    const source = {
      getDestinations: jest.fn().mockResolvedValue({
        '#1731': {
          city: 'Moquegua',
          province: 'Moquegua',
          address: 'Shalom San Antonio Moquegua',
        },
        // #1729 sin dirección real → pendiente (nunca un destino inventado)
      }),
    };
    const prisma = makePrisma([makeOrder('#1731'), makeOrder('#1729')]);
    const service = new ShipmentMapperService(prisma, source as any);

    const { items } = await service.listShipments();

    expect(source.getDestinations).toHaveBeenCalledWith(['#1731', '#1729']);

    const real = items.find((i: any) => i.orderNumber === '#1731');
    // agencia + ciudad reales (agencia 41 = SAN ANTONIO, distrito MOQUEGUA)
    expect(real.destination).toContain('Moquegua');
    expect(real.destination).toContain('agencia 41');
    // el destino por índice (Trujillo / Chiclayo) ya no aparece
    expect(real.destination).not.toContain('Trujillo');
    expect(real.destination).not.toContain('Chiclayo');
    expect(real.destinationAgencyId).toBe(41);
    const agency = loadShalomAgencies().find((a) => a.id === 41);
    expect(real.destCoords).toEqual([agency!.lat, agency!.lng]);

    const pending = items.find((i: any) => i.orderNumber === '#1729');
    expect(pending.destination).toBe('Destino: pendiente');
    expect(pending.destinationAgencyId).toBe(0);
    expect(pending.destination).not.toMatch(/Trujillo|Chiclayo|Piura|Arequipa/);
  });

  it('TK08-1071 prioriza shalomAgencyHint sobre city="Lima" (resuelve a #432 AV. PRINCIPAL Surquillo, nunca #175 PRO)', async () => {
    const source = {
      getDestinations: jest.fn().mockResolvedValue({
        'TK08-1071': {
          address: 'Adam Smith 118, Surquillo, Lima 15038 Shalom Av. Principal Surquillo',
          city: 'Lima',
          province: 'Lima',
        },
      }),
    };
    const prisma = makePrisma([
      makeOrder('TK08-1071', { shippingServiceVariantId: 453 }),
    ]);
    const service = new ShipmentMapperService(prisma, source as any);

    const { items } = await service.listShipments();
    const shipment: any = items.find((i: any) => i.orderNumber === 'TK08-1071');

    expect(shipment.carrier).toBe('shalom');
    expect(shipment.destinationAgencyId).toBe(432);
    expect(shipment.destination).toContain('AV. PRINCIPAL');
    expect(shipment.destination).toContain('agencia 432');
    expect(shipment.destination).not.toContain('PRO');
    expect(shipment.destination).not.toContain('175');
  });

  it('TK08-1068 deja Huaraz ambiguo como «Sede por confirmar» con destinationAgencyId=0 (nunca auto-elige #125)', async () => {
    const source = {
      getDestinations: jest.fn().mockResolvedValue({
        'TK08-1068': {
          address: 'Ancash-Huaraz Shalom Huaraz',
          city: 'Huaraz',
          province: 'Áncash',
        },
      }),
    };
    const prisma = makePrisma([
      makeOrder('TK08-1068', { shippingServiceVariantId: 454 }),
    ]);
    const service = new ShipmentMapperService(prisma, source as any);

    const { items } = await service.listShipments();
    const shipment: any = items.find((i: any) => i.orderNumber === 'TK08-1068');

    expect(shipment.carrier).toBe('shalom');
    expect(shipment.destinationAgencyId).toBe(0);
    expect(shipment.destination).toContain('Sede por confirmar');
    expect(shipment.destination).toContain('Huaraz');
    expect(shipment.destination).toContain('2 sedes Shalom');
    expect(shipment.destination).not.toContain('27 DE NOVIEMBRE');
  });
});

/**
 * T28 — honestidad de los datos de COURIER en el listado (GET /shipping/shipments).
 *
 * El bug vivo: #1731 (sin NADA persistido) aparecía con guía «#103141731»
 * derivada del índice del pedido, PIN derivado del DNI, ETA «Mañana 08:30 AM»
 * y un timeline de 6 pasos con «Guía Shalom Pro Emitida» — todo inventado.
 *
 * Regla: sin guía REAL persistida el envío queda PENDIENTE honesto
 * (guideNumber/securityCode/eta = null, timeline vacío). Con guía persistida
 * se muestran SOLO los datos reales de la courier y el evento de emisión
 * real (audit_logs), jamás pasos derivados del estado fiscal.
 */
describe('listShipments — honestidad de courier (T28): jamás fabrica guía/PIN/ETA/timeline', () => {
  const makeOrder = (orderNumber: string, overrides: any = {}) => ({
    id: `uuid-${orderNumber}`,
    orderNumber,
    state: 'COMPLETED',
    documentTypeId: 50,
    shippingServiceVariantId: 454,
    customerName: 'Renzo Fabian Huacan Mogrovejo',
    customerDniRuc: '72471355',
    grossTotalPen: 126.65,
    createdAt: new Date('2026-11-20T10:00:00Z'),
    updatedAt: new Date('2026-11-21T10:00:00Z'),
    ...overrides,
  });

  /** Prisma que despacha cada consulta cruda por su SQL (guides · carriers · audits · deliveryChoices). */
  const makePrisma = (
    orders: any[],
    opts: { guides?: any[]; carriers?: any[]; audits?: any[]; deliveryChoices?: any[] } = {},
  ) => ({
    orderJournal: { findMany: jest.fn().mockResolvedValue(orders) },
    $queryRaw: jest.fn((strings: TemplateStringsArray) => {
      const sql = strings.join(' ');
      if (sql.includes('audit_logs')) return opts.audits ?? [];
      if (sql.includes('delivery_mode IS NOT NULL')) return opts.deliveryChoices ?? [];
      if (sql.includes('shipping_security_code')) return opts.guides ?? [];
      if (sql.includes('shipping_carrier IS NOT NULL')) return opts.carriers ?? [];
      return [];
    }),
    $executeRaw: jest.fn().mockResolvedValue(1),
  } as any);

  const sourceFor = (destinations: any) => ({
    getDestinations: jest.fn().mockResolvedValue(destinations),
  });

  it('envío SIN guía persistida → guía/PIN/ETA null, estado pendiente y timeline vacío (nunca datos inventados)', async () => {
    const prisma = makePrisma([makeOrder('#1731')], {
      // courier ya elegida por el operador (switch-carrier / confirm-quote)
      carriers: [{ id: 'uuid-#1731', shipping_carrier: 'olva' }],
    });
    const service = new ShipmentMapperService(
      prisma,
      sourceFor({ '#1731': { city: 'SAN ANTONIO', province: 'Moquegua' } }) as any,
    );

    const { items } = await service.listShipments();
    const s: any = items.find((i: any) => i.orderNumber === '#1731');

    // Cero artefactos de courier inventados
    expect(s.guideNumber).toBeNull();
    expect(s.securityCode).toBeNull();
    expect(s.eta).toBeNull();
    // Estado derivado SOLO del flujo real: sin guía → pendiente («por emitir»)
    expect(s.status).toBe('pending');
    expect(s.statusLabel).toBe('PENDIENTE');
    expect(s.currentStep).toBeLessThan(3);
    // Timeline: vacío honesto (cero pasos de courier fabricados)
    expect(s.timeline).toEqual([]);
    // Ni un rastro del guión viejo
    expect(JSON.stringify(s)).not.toMatch(/10314|0143\d+-26|Mañana 08:30|DNI Validado en Padrón/);

    // …y el destino real se conserva (courier Olva → domicilio, sin agencia)
    expect(s.carrier).toBe('olva');
    expect(s.destination).toBe('SAN ANTONIO · Moquegua');
    expect(s.destinationAgencyId).toBe(0);
  });

  it('envío CON guía persistida → guía/PIN reales + evento de emisión real (audit_logs), jamás pasos inventados', async () => {
    const prisma = makePrisma([makeOrder('#1727')], {
      guides: [
        {
          id: 'uuid-#1727',
          shipping_carrier: 'olva',
          shipping_guide_number: '46003610-26',
          shipping_security_code: '3712',
          shipping_flow_state: null,
        },
      ],
      carriers: [{ id: 'uuid-#1727', shipping_carrier: 'olva' }],
      audits: [
        {
          targetRef: 'uuid-#1727',
          actionCode: 'GUIDE_EMITTED',
          createdAt: new Date('2026-11-22T09:45:00Z'),
          guideNumber: '46003610-26',
        },
      ],
    });
    const service = new ShipmentMapperService(
      prisma,
      sourceFor({ '#1727': { city: 'CHICLAYO', province: 'CHICLAYO' } }) as any,
    );

    const { items } = await service.listShipments();
    const s: any = items.find((i: any) => i.orderNumber === '#1727');

    expect(s.guideNumber).toBe('46003610-26');
    // Regla FUSE: Olva = envío a DOMICILIO → NO EXISTE PIN. Aunque una fila
    // vieja tuviera security_code, el mapper jamás expone PIN para Olva.
    expect(s.securityCode).toBeNull();
    expect(JSON.stringify(s)).not.toMatch(/PIN/);
    // La venta COMPLETED jamás declara una entrega de courier: solo la
    // courier puede confirmarla (el estado real vive en su seguimiento).
    expect(s.status).not.toBe('delivered');
    expect(s.statusLabel).toBe('GUÍA EMITIDA');
    expect(s.currentStep).toBe(3);
    // El ÚNICO evento del timeline es el real de emisión (audit_logs)
    expect(s.timeline).toHaveLength(1);
    expect(s.timeline[0].detail).toContain('46003610-26');
    // …y el detalle del timeline nunca menciona PIN para un envío Olva
    expect(s.timeline[0].detail).not.toContain('PIN');
    expect(s.timeline[0].state).toBe('completed');
    expect(JSON.stringify(s.timeline)).not.toMatch(/DNI Validado en Padrón|Entrega Conforme en Agencia/);
  });

  it('guía emitida + flujo real DISPATCHED → EN TRÁNSITO (paso 5), nunca ENTREGADO', async () => {
    const prisma = makePrisma([makeOrder('#1732')], {
      guides: [
        {
          id: 'uuid-#1732',
          shipping_carrier: 'shalom',
          shipping_guide_number: '105143111',
          shipping_security_code: 'PC3K',
          shipping_flow_state: 'DISPATCHED',
        },
      ],
      carriers: [{ id: 'uuid-#1732', shipping_carrier: 'shalom' }],
    });
    const service = new ShipmentMapperService(prisma, sourceFor({}) as any);

    const { items } = await service.listShipments();
    const s: any = items.find((i: any) => i.orderNumber === '#1732');

    expect(s.status).toBe('in_transit');
    expect(s.statusLabel).toBe('EN TRÁNSITO');
    expect(s.currentStep).toBe(5);
    expect(s.status).not.toBe('delivered');
    // Shalom (entrega en agencia) SÍ conserva su PIN real — solo Olva lo oculta
    expect(s.securityCode).toBe('PC3K');
  });

  it('Olva Tienda/Agente (delivery_mode = courier_branch) conserva clave de recojo y muestra oficina destino', async () => {
    const prisma = makePrisma([makeOrder('#1772')], {
      guides: [
        {
          id: 'uuid-#1772',
          shipping_carrier: 'olva',
          shipping_guide_number: '3508744-26',
          shipping_security_code: '2212',
          shipping_flow_state: 'GUIDE_EMITTED',
        },
      ],
      carriers: [{ id: 'uuid-#1772', shipping_carrier: 'olva' }],
      deliveryChoices: [
        {
          id: 'uuid-#1772',
          delivery_mode: 'courier_branch',
          delivery_courier: 'olva',
          delivery_branch_id: '755',
          delivery_branch_name: 'OLVA REAL PLAZA SANTA CLARA',
          delivery_branch_address: 'AV. NICOLAS AYLLON 8694',
          delivery_branch_department: null,
          delivery_choice_conflict: false,
          delivery_branch_found: true,
        },
      ],
    });
    const service = new ShipmentMapperService(
      prisma,
      sourceFor({ '#1772': { city: 'ATE', province: 'LIMA' } }) as any,
    );

    const { items } = await service.listShipments();
    const s: any = items.find((i: any) => i.orderNumber === '#1772');

    expect(s.carrier).toBe('olva');
    expect(s.deliveryMode).toBe('courier_branch');
    expect(s.deliveryBranchId).toBe('755');
    expect(s.deliveryBranchName).toBe('OLVA REAL PLAZA SANTA CLARA');
    expect(s.securityCode).toBe('2212');
    expect(s.destination).toBe('OLVA REAL PLAZA SANTA CLARA (oficina 755)');
  });

  it('pedido en REVISIÓN de pago → RETENIDO sigue mandando (estado fiscal real, no se oculta)', async () => {
    const prisma = makePrisma([makeOrder('#1730', { state: 'REVIEW_REQUIRED' })]);
    const service = new ShipmentMapperService(prisma, sourceFor({}) as any);

    const { items } = await service.listShipments();
    const s: any = items.find((i: any) => i.orderNumber === '#1730');

    expect(s.status).toBe('held');
    expect(s.statusLabel).toBe('RETENIDO');
    expect(s.guideNumber).toBeNull();
    expect(s.timeline).toEqual([]);
  });

  it('teléfono: SOLO el real de la orden (Shopify); sin él → null (nunca derivado del DNI)', async () => {
    const carriers = [{ id: 'uuid-#1731', shipping_carrier: 'olva' }];
    // El DNI del pedido es 72471355: el número fabricado viejo era 972471355
    const FABRICATED_DNI_PHONE = '972471355';

    // 1) Sin teléfono real en la fuente → null (antes devolvía el del DNI)
    const withoutPhone = makePrisma([makeOrder('#1731')], { carriers });
    const svcWithout = new ShipmentMapperService(
      withoutPhone,
      sourceFor({ '#1731': { city: 'Moquegua', province: 'Moquegua' } }) as any,
    );
    const { items: first } = await svcWithout.listShipments();
    const noPhone: any = first.find((i: any) => i.orderNumber === '#1731');

    expect(noPhone.customerPhone).toBeNull();
    expect(noPhone.customerPhone).not.toBe(FABRICATED_DNI_PHONE);
    expect(JSON.stringify(noPhone)).not.toContain(FABRICATED_DNI_PHONE);

    // 2) Con teléfono real → se muestra TAL CUAL (sin tocar el DNI)
    const withPhone = makePrisma([makeOrder('#1731')], { carriers });
    const svcWith = new ShipmentMapperService(
      withPhone,
      sourceFor({
        '#1731': { city: 'Moquegua', province: 'Moquegua', phone: '+51 987 654 321' },
      }) as any,
    );
    const { items: second } = await svcWith.listShipments();
    const realPhone: any = second.find((i: any) => i.orderNumber === '#1731');

    expect(realPhone.customerPhone).toBe('+51 987 654 321');
    expect(JSON.stringify(realPhone)).not.toContain(FABRICATED_DNI_PHONE);
  });
});

/**
 * HU-007 CA-5 — retención por CONTRACARGO real en el listado (GET
 * /shipping/shipments): `fraud_hold` es una columna persistida, no un estado
 * local de la UI. El pedido retenido se muestra RETENIDO (y con su motivo)
 * aunque la venta esté COMPLETED; al liberarlo vuelve al estado real.
 */
describe('listShipments — retención por contracargo (fraud_hold, HU-007 CA-5)', () => {
  const makeOrder = (orderNumber: string, overrides: any = {}) => ({
    id: `uuid-${orderNumber}`,
    orderNumber,
    state: 'COMPLETED',
    documentTypeId: 50,
    shippingServiceVariantId: 453,
    customerName: 'Cliente FUSE',
    customerDniRuc: '72471355',
    grossTotalPen: 126.65,
    createdAt: new Date('2026-11-20T10:00:00Z'),
    updatedAt: new Date('2026-11-21T10:00:00Z'),
    ...overrides,
  });

  it('el pedido retenido sale RETENIDO con su motivo; el liberado conserva su estado real', async () => {
    const prisma = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue([makeOrder('#1731'), makeOrder('#1729')]),
      },
      $queryRaw: jest.fn((strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        if (sql.includes('fraud_hold')) {
          return [
            { id: 'uuid-#1731', fraud_hold: true, fraud_hold_reason: 'Contracargo confirmado' },
          ];
        }
        return [];
      }),
      $executeRaw: jest.fn().mockResolvedValue(1),
    } as any;
    const source = { getDestinations: jest.fn().mockResolvedValue({}) };
    const service = new ShipmentMapperService(prisma, source as any);

    const { items } = await service.listShipments();

    const held = items.find((i: any) => i.orderNumber === '#1731');
    expect(held.status).toBe('held');
    expect(held.statusLabel).toBe('RETENIDO');
    expect(held.fraudHold).toBe(true);
    expect(held.fraudHoldReason).toBe('Contracargo confirmado');
    expect(held.currentStep).toBe(6);

    const free = items.find((i: any) => i.orderNumber === '#1729');
    expect(free.fraudHold).toBe(false);
    expect(free.status).not.toBe('held');
  });
});

describe('4 métodos de envío Shopify, coordenadas reales y agencia Shalom más cercana', () => {
  it('assignShalomAgencyId resuelve direcciones compuestas como "Ate Santa Clara" a SANTA CLARA (ATE-VITARTE)', () => {
    const id = assignShalomAgencyId('Ate Santa Clara');
    expect(id).not.toBeNull();
    const agency = loadShalomAgencies().find((a) => a.id === id);
    expect(agency?.name).toBe('SANTA CLARA');
    expect(agency?.district).toBe('ATE-VITARTE');
  });

  it('findNearestShalomAgencyByCoords encuentra la agencia Shalom más cercana en Ate Santa Clara y rechaza coordenadas lejanas', () => {
    const near = findNearestShalomAgencyByCoords(-12.0192052, -76.8887893);
    expect(near).not.toBeNull();
    expect(near?.district).toBe('ATE-VITARTE');

    // Coordenadas fuera de Perú (> 25 km de cualquier agencia) → null
    expect(findNearestShalomAgencyByCoords(40.7128, -74.006)).toBeNull();
  });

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
    $queryRaw: jest.fn((strings: TemplateStringsArray) => {
      const sql = strings.join(' ');
      if (sql.includes('shipping_carrier IS NOT NULL')) {
        return [{ id: order.id, shipping_carrier: 'olva' }];
      }
      if (sql.includes('customer_address')) {
        return [
          {
            id: order.id,
            customer_address: 'Lima - Cercado de Lima',
            customer_district: 'urbanización manzanilla BLOCK F9',
            customer_phone: null,
          },
        ];
      }
      return [];
    }),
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
