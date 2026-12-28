import { ShipmentMapperService, loadShalomAgencies } from './shipment-mapper.service';
import {
  makeOrder as makeBaseOrder,
  makePrisma,
  sourceFor,
} from './shipment-mapper.harness';

/**
 * Fase 4/contract §4.2: la elección de entrega vive en el satélite tipado
 * (`deliveryMode` + `destination.branch` + `quote`). El doble del harness
 * proyecta los fixtures legacy al modelo para que `loadDeliveryChoices`
 * (hoy tipado) reciba la MISMA data de siempre.
 */
const withTypedDeliveryChoices = (prisma: any, orders: any[], deliveryChoices: any[]) => {
  const baseFindMany = prisma.order.findMany;
  prisma.order.findMany = jest.fn(async (args: any) => {
    const rows = await baseFindMany(args);
    for (const choice of deliveryChoices ?? []) {
      const order = orders.find((candidate: any) => candidate.id === choice.id);
      const row = (rows ?? []).find((candidate: any) => candidate.salesId === order?.salesId);
      if (!row) continue;
      row.shipment = {
        ...(row.shipment ?? {}),
        deliveryMode: choice.delivery_mode ?? null,
        destination: {
          ...(row.shipment?.destination ?? {}),
          branch: choice.delivery_branch_id
            ? {
                id: choice.delivery_branch_id,
                name: choice.delivery_branch_name ?? null,
                address: choice.delivery_branch_address ?? null,
                department: choice.delivery_branch_department ?? null,
                found: choice.delivery_branch_found ?? null,
              }
            : null,
        },
        quote: {
          ...(row.shipment?.quote ?? {}),
          courier: choice.delivery_courier ?? null,
          choiceConflict: choice.delivery_choice_conflict === true,
        },
      };
    }
    return rows;
  });
  return prisma;
};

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
  const makeOrder = makeBaseOrder;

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
  const makeOrder = (orderNumber: string, overrides: any = {}) =>
    makeBaseOrder(orderNumber, overrides, {
      customerName: 'Renzo Fabian Huacan Mogrovejo',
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
    const orders = [makeOrder('#1772')];
    const deliveryChoices = [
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
    ];
    const prisma = withTypedDeliveryChoices(
      makePrisma(orders, {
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
        deliveryChoices,
      }),
      orders,
      deliveryChoices,
    );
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
  const makeOrder = (orderNumber: string, overrides: any = {}) =>
    makeBaseOrder(orderNumber, overrides, { shippingServiceVariantId: 453 });

  it('el pedido retenido sale RETENIDO con su motivo; el liberado conserva su estado real', async () => {
    // Fase 3: la retención sale del modelo tipado (`orders.isFraudHeld` +
    // `fraud_hold_meta`), con la MISMA data que el fixture legado anterior.
    const prisma = makePrisma([makeOrder('#1731'), makeOrder('#1729')], {
      fraudHold: [
        { id: 'uuid-#1731', fraud_hold: true, fraud_hold_reason: 'Contracargo confirmado' },
      ],
    });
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
