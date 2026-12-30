import { BadRequestException, NotFoundException } from '@nestjs/common';
import { EmitGuideFlowAction } from './emit-guide.flow-action';
import { assignCarrier } from '../infrastructure/shipment-mapper.service';
import {
  applySenderEnv,
  baseDetails,
  buildOrders,
  clearSenderEnv,
  detailsProvider,
  makeOrder,
  makePrisma,
  makeStatefulPrisma,
} from './guide-flow-actions.harness';

beforeEach(() => applySenderEnv());
afterEach(() => clearSenderEnv());

describe('assignCarrier (modalidad real del pedido — T19b, nunca el índice)', () => {
  it('asigna #1727 (variante 453) → olva y #1731 (variante 454) → shalom, igual que GET /shipping/shipments', () => {
    const orders = buildOrders();
    expect(assignCarrier(orders[3])).toBe('olva');
    expect(assignCarrier(orders[0])).toBe('shalom');
  });

  it('marca recojo para órdenes tipo 49', () => {
    expect(assignCarrier(makeOrder('#1725', { documentTypeId: 49 }))).toBe('recojo');
  });
});

describe('EmitGuideFlowAction — emisión real de guía por courier', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let olva: any;
  let shalom: any;
  let audit: any;
  let action: EmitGuideFlowAction;

  beforeEach(() => {
    detailsProvider.getDetails.mockReset();
    detailsProvider.getDetails.mockResolvedValue({ ...baseDetails });
    prisma = makePrisma(buildOrders());
    olva = {
      createShipmentWithDetails: jest.fn().mockResolvedValue({
        success: true,
        trackingNumber: '01439999-26',
        guideNumber: '01439999-26',
        costPen: 7.71,
        securityCode: '3712',
        documentUrl: 'data:application/pdf;base64,JVBERi0=',
      }),
    };
    shalom = {
      createShipment: jest.fn().mockResolvedValue({
        success: true,
        trackingNumber: '103149077',
        guideNumber: '103149077',
        costPen: 12,
        securityCode: 'HC7N',
        series: 'V207',
      }),
    };
    audit = { write: jest.fn().mockResolvedValue({}) };
    action = new EmitGuideFlowAction(
      prisma as any,
      olva,
      shalom,
      detailsProvider as any,
      audit,
    );
  });

  it('S4: override.destinationAddress es la calle efectiva y queda persistida para Olva', async () => {
    // Guide-state reads return no guide; the persistence read at the end keeps
    // the existing mock behavior for the emitted guide. La fila COMPLETA que
    // relee el espejo tipado (writeTypedState) refleja la dirección escrita.
    prisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      if (sql.includes('"grossTotalPen"')) {
        const addrCall = prisma.$executeRaw.mock.calls.find((call: any[]) =>
          String(call[0]).includes('customer_address'),
        );
        return [{ salesId: 'SALES-1727', customer_address: addrCall?.[1] ?? null }];
      }
      if (sql.includes('shipping_guide_number')) return [];
      const upd = prisma.$executeRaw.mock.calls[prisma.$executeRaw.mock.calls.length - 1];
      return [{ shipping_guide_number: upd?.[2] ?? null }];
    });
    await action.execute(
      '#1727',
      { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any,
      'olva',
      { destinationAddress: '  Mz A Lt 5, Puente Piedra, Lima  ' },
    );

    const [, details] = olva.createShipmentWithDetails.mock.calls[0];
    expect(details.destination.street).toBe('Mz A Lt 5, Puente Piedra, Lima');
    // Contract §4.2: customer_address es dropeada — sin escritura legada.
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    // Fase 4: la dirección vive en destination.address (tipado).
    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          destination: expect.objectContaining({
            address: 'Mz A Lt 5, Puente Piedra, Lima',
          }),
        }),
      }),
    );
  });

  /**
   * T60 (R2.14) — `emit-guide.flow-action.ts:201` pasaba el cliente RAÍZ:
   * el `SELECT … FOR UPDATE` de la relectura de `writeTypedState` salía en
   * autocommit y el bloqueo por pedido se liberaba al terminar el statement.
   */
  it('T60 (R2.14): el override de dirección escribe el tipado DENTRO de $transaction', async () => {
    const tx: any = makePrisma(buildOrders());
    prisma.$transaction = jest.fn(async (arg: any) => (typeof arg === 'function' ? arg(tx) : arg));

    await action.execute(
      '#1727',
      { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any,
      'olva',
      { destinationAddress: 'Mz A Lt 5, Puente Piedra, Lima' },
    );

    const forUpdateReads = (db: any) =>
      db.$queryRaw.mock.calls.filter(([s]: any[]) =>
        String(s.join('?')).includes('FOR UPDATE'),
      ).length;
    const typedWrites = (db: any) =>
      db.orderShipment.upsert.mock.calls.map((c: any[]) => c[0]?.create ?? {});

    // RED observado: rootForUpdateReads=2, txForUpdateReads=0, txCalls=0
    // (dirección + persistGuideRecord, ambas en autocommit al cliente raíz).
    expect({
      rootForUpdateReads: forUpdateReads(prisma),
      txForUpdateReads: forUpdateReads(tx),
      txCalls: prisma.$transaction.mock.calls.length,
      addressOnTx: typedWrites(tx).some(
        (w: any) => w?.destination?.address === 'Mz A Lt 5, Puente Piedra, Lima',
      ),
      addressOnRoot: typedWrites(prisma).some(
        (w: any) => w?.destination?.address === 'Mz A Lt 5, Puente Piedra, Lima',
      ),
    }).toEqual({
      rootForUpdateReads: 0,
      txForUpdateReads: 2,
      txCalls: 2,
      addressOnTx: true,
      addressOnRoot: false,
    });
  });

  it('para #1727 resuelve carrier=olva y emite PREPAGADO (who_pays=STORE) con la dirección real', async () => {
    const result = await action.execute('#1727', { id: 'u1', email: 'samir@fuseapprl.com', fullName: 'Samir', role: 'ADMIN' } as any);

    expect(olva.createShipmentWithDetails).toHaveBeenCalledTimes(1);
    const [input, details] = olva.createShipmentWithDetails.mock.calls[0];
    expect(input.receiverDocument).toBe('61137172');
    expect(input.receiverPhone).toBe('926713548');
    expect(details.destination.street).toContain('Andromeda');
    expect(details.paymentModality ?? 'STORE').toBe('STORE'); // PREPAGADO, jamás DESTINATION

    expect(result.success).toBe(true);
    expect(result.carrier).toBe('olva');
    expect(result.guideNumber).toBe('01439999-26');
    // Olva = envío a DOMICILIO: NO existe PIN. Aunque el mock de la courier
    // devuelva un securityCode, la emisión Olva jamás expone ni persiste uno.
    expect(result.securityCode).toBeUndefined();
    expect(result.documentUrl).toContain('data:application/pdf');
    expect(shalom.createShipment).not.toHaveBeenCalled();
  });

  it('si el pedido YA tiene guía emitida → 400 honesto y NO llama a la courier (nunca una segunda guía)', async () => {
    const statePrisma = makeStatefulPrisma(buildOrders(), {
      shipping_carrier: 'olva',
      shipping_guide_number: '46004330-26',
    });
    const stateAction = new EmitGuideFlowAction(
      statePrisma as any,
      olva,
      shalom,
      detailsProvider as any,
      audit,
    );

    await expect(
      stateAction.execute('#1727', {
        id: 'u1',
        email: 'samir@fuseapprl.com',
        fullName: 'Samir',
        role: 'ADMIN',
      } as any),
    ).rejects.toThrow(/GUIDE_ALREADY_EMITTED/);

    // Cero llamadas a la courier: una segunda guía serían dos envíos reales.
    expect(olva.createShipmentWithDetails).not.toHaveBeenCalled();
    expect(shalom.createShipment).not.toHaveBeenCalled();
    expect(statePrisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('la emisión a Olva NO envía NINGÚN PIN a la courier (sin details.pin ni input.pickupCode)', async () => {
    await action.execute('#1727', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any);

    expect(olva.createShipmentWithDetails).toHaveBeenCalledTimes(1);
    const [input, details] = olva.createShipmentWithDetails.mock.calls[0];
    // Regla FUSE: «NO EXISTEN PIN EN OLVA ENVIO A DOMICILIO».
    expect(details.pin).toBeUndefined();
    expect(input.pickupCode).toBeUndefined();
    // …y el resto del payload sigue intacto (dirección y receptor reales)
    expect(details.destination.street).toContain('Andromeda');
    expect(input.receiverDocument).toBe('61137172');
  });

  it('para #1731 resuelve carrier=shalom y llama al adapter Shalom con flete prepagado (REMITENTE)', async () => {
    const result = await action.execute(
      '#1731',
      { id: 'u1', email: 'samir@fuseapprl.com', fullName: 'Samir', role: 'ADMIN' } as any,
      undefined,
      { shalomClave: '4827' },
    );

    expect(shalom.createShipment).toHaveBeenCalledTimes(1);
    const input = shalom.createShipment.mock.calls[0][0];
    expect(input.receiverDocument).toBe('72471355');
    expect(input.pickupCode).toBe('4827');
    expect(input.paymentType).toBe('REMITENTE'); // flete pagado por la empresa
    expect(input.paymentType).not.toBe('CONTRAENTREGA');
    expect(result.carrier).toBe('shalom');
    expect(result.guideNumber).toBe('103149077');
    expect(result.shalomClave).toBe('4827');
    expect(olva.createShipmentWithDetails).not.toHaveBeenCalled();
  });

  it('S25: Shalom sin shalomClave o con clave inválida → 400 honesto (nunca deriva del DNI ni llama a la courier)', async () => {
    await expect(
      action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any),
    ).rejects.toThrow(/SHALOM_CLAVE_REQUIRED/);

    for (const bad of ['123', 'abcd', '1111', '1234', '2026']) {
      await expect(
        action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, 'shalom', {
          shalomClave: bad,
        }),
      ).rejects.toThrow(/SHALOM_CLAVE_INVALID/);
    }
    expect(shalom.createShipment).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('bulto POR ENVÍO: pasa al adapter la caja de la TIER cotizada del pedido (quote_bulto → package)', async () => {
    // La columna quote_bulto guarda la tier cotizada («Caja M» / «caja_m»):
    // la emisión manda ESA caja, no la constante global.
    prisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      if (sql.includes('quote_bulto')) return [{ quote_bulto: 'Caja M' }];
      const upd = prisma.$executeRaw.mock.calls[prisma.$executeRaw.mock.calls.length - 1];
      if (!upd) return [];
      return [
        {
          shipping_carrier: upd[1],
          shipping_guide_number: upd[2],
          shipping_security_code: upd[3],
          shipping_shalom_clave: upd[4],
          shipping_document_url: upd[5],
          shipping_emitted_at: new Date('2026-11-21T20:00:00Z'),
          shipping_emission_source: upd[6],
        },
      ];
    });
    // Fase 3: la tier cotizada se lee del modelo tipado (quote JSONB).
    prisma.order.findUnique = jest.fn().mockResolvedValue({
      salesId: 'SALES-ECHO',
      isFraudHeld: false,
      fraudHoldMeta: null,
      shipment: {
        flowState: null,
        carrier: null,
        guideNumber: null,
        courierVerificationCode: null,
        pickupPin: null,
        quote: { bulto: 'Caja M' },
        destination: null,
      },
    });

    await action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
      shalomClave: '4827',
    });

    expect(shalom.createShipment).toHaveBeenCalledTimes(1);
    const input = shalom.createShipment.mock.calls[0][0];
    expect(input.package).toEqual({ width: 20, height: 25, length: 15, weight: 0.8 });
  });

  it('bulto POR ENVÍO: sin tier cotizada NO se manda un paquete (el adaptador cae en la constante actual)', async () => {
    await action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
      shalomClave: '4827',
    });

    const input = shalom.createShipment.mock.calls[0][0];
    expect(input.package).toBeUndefined();
  });

  it('resuelve ORIGEN 532 y DESTINO desde el catálogo real de agencias (nunca por índice)', async () => {
    await action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
      shalomClave: '4827',
    });

    const input = shalom.createShipment.mock.calls[0][0];
    // Origen por defecto: MegaPlaza Independencia (id 532)
    expect(input.originAgencyId).toBe(532);
    // Destino: la agencia real de Chiclayo con isDestination:true (catálogo)
    expect(input.destinationAgencyId).toBe(158);
  });

  it('envía originAgencyId elegido por el operador (ej. #588 Calle A con Av. Industrial) y rechaza valores inválidos', async () => {
    await action.execute(
      '#1731',
      { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any,
      'shalom',
      { originAgencyId: 588, shalomClave: '4827' },
    );

    expect(shalom.createShipment).toHaveBeenCalledTimes(1);
    expect(shalom.createShipment.mock.calls[0][0].originAgencyId).toBe(588);

    await expect(
      action.execute(
        '#1731',
        { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any,
        'shalom',
        { originAgencyId: -5, shalomClave: '4827' },
      ),
    ).rejects.toThrow(/SHALOM_INVALID_ORIGIN_AGENCY/);
    expect(shalom.createShipment).toHaveBeenCalledTimes(1);
  });

  it('si el destino no está en el catálogo Shalom falla con 400 honesto y NO llama a la courier', async () => {
    detailsProvider.getDetails.mockResolvedValue({
      ...baseDetails,
      city: 'Atlántida',
      province: 'Narnia',
    });

    await expect(
      action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
        shalomClave: '4827',
      }),
    ).rejects.toThrow(/No se encontró una agencia Shalom para el destino/);
    expect(shalom.createShipment).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('si el distrito no está en el catálogo usa la provincia real como respaldo', async () => {
    detailsProvider.getDetails.mockResolvedValue({
      ...baseDetails,
      city: 'Distrito Inexistente',
      province: 'Ayacucho',
    });

    await action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
      shalomClave: '4827',
    });

    expect(shalom.createShipment).toHaveBeenCalledTimes(1);
    expect(shalom.createShipment.mock.calls[0][0].destinationAgencyId).toBe(21);
  });

  it('TK08-1071: prioriza extractShalomAgencyHint sobre city="Lima" y emite a #432 AV. PRINCIPAL Surquillo (nunca #175 PRO)', async () => {
    detailsProvider.getDetails.mockResolvedValue({
      ...baseDetails,
      street: 'Adam Smith 118, Surquillo, Lima 15038 Shalom Av. Principal Surquillo',
      reference: '',
      city: 'Lima',
      province: 'Lima',
    });

    await action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
      shalomClave: '4827',
    });

    expect(shalom.createShipment).toHaveBeenCalledTimes(1);
    expect(shalom.createShipment.mock.calls[0][0].destinationAgencyId).toBe(432);
  });

  it('TK08-1068: Huaraz ambiguo (2 sedes) rechaza con 400 sin caer en coordenadas y acepta override explícito', async () => {
    detailsProvider.getDetails.mockResolvedValue({
      ...baseDetails,
      street: 'Ancash-Huaraz Shalom Huaraz',
      reference: '',
      city: 'Huaraz',
      province: 'Áncash',
      // Coordenadas reales de Huaraz: jamás deben auto-elegir #125 ni #732
      latitude: -9.5278,
      longitude: -77.5278,
    });

    await expect(
      action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
        shalomClave: '4827',
      }),
    ).rejects.toThrow(/No se encontró una agencia Shalom para el destino/);
    expect(shalom.createShipment).not.toHaveBeenCalled();

    // Con override explícito del operador (#732 HUARAZ INDEPENDENCIA) sí emite
    await action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
      shalomClave: '4827',
      destinationAgencyId: 732,
    });
    expect(shalom.createShipment).toHaveBeenCalledTimes(1);
    expect(shalom.createShipment.mock.calls[0][0].destinationAgencyId).toBe(732);
  });

  it('un pedido Olva no se bloquea cuando Shalom no conoce el destino (su flujo usa la dirección real)', async () => {
    detailsProvider.getDetails.mockResolvedValue({
      ...baseDetails,
      city: 'Distrito Inexistente',
      province: 'Provincia Inexistente',
    });

    const result = await action.execute('#1727', {
      id: 'u1',
      email: 'a@b.c',
      fullName: 'X',
      role: 'ADMIN',
    } as any);

    expect(result.success).toBe(true);
    expect(result.carrier).toBe('olva');
    expect(olva.createShipmentWithDetails).toHaveBeenCalledTimes(1);
    expect(shalom.createShipment).not.toHaveBeenCalled();
  });

  it('persiste lo que devolvió la courier (columnas shipping_*) con source=courier_api', async () => {
    await action.execute('#1727', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any);

    // Contract §4.2: sin escritura legada (las columnas son dropeadas);
    // Olva nunca persiste un PIN ni clave Shalom (envío a domicilio).
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    // Fase 4: la MISMA guía vive en el satélite tipado (espejo §4.2).
    expect(prisma.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          carrier: 'olva',
          guideNumber: '01439999-26',
          emissionSource: 'courier_api',
          courierVerificationCode: null,
          pickupPin: null,
        }),
      }),
    );
  });

  it('si la courier rechaza, devuelve el error crudo sin persistir ni inventar guía', async () => {
    olva.createShipmentWithDetails.mockResolvedValue({
      success: false,
      trackingNumber: '',
      guideNumber: '',
      costPen: 0,
      error: 'OLVA_REGISTRY_HTTP_401: falta X-API-Key',
    });

    const result = await action.execute('#1727', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any);

    expect(result.success).toBe(false);
    expect(result.error).toContain('falta X-API-Key');
    expect(result.guideNumber).toBeUndefined();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('si el catálogo Shalom no contiene el paquete → 400 honesto con el paquete vs. los límites (nunca una categoría que el portal rechazará)', async () => {
    shalom.createShipment.mockResolvedValue({
      success: false,
      trackingNumber: '',
      guideNumber: '',
      costPen: 0,
      error:
        'SHALOM_PACKAGE_EXCEEDS_CATALOG: el paquete FUSE (ancho 25 × alto 8 × largo 30 cm, 0.8 kg) ' +
        'no cabe en ninguna de las 7 categorías del catálogo Shalom — límites del catálogo: «Sobre» 15×10×10 cm/0.25 kg · …',
    });

    await expect(
      action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
        shalomClave: '4827',
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
        shalomClave: '4827',
      }),
    ).rejects.toThrow(/SHALOM_PACKAGE_EXCEEDS_CATALOG/);
    // sin persistir nada: jamás se guarda una guía que no existe
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('si las agencias de la ruta no admiten la categoría que contiene el paquete → 400 honesto (nunca se emite con una categoría que el portal rechaza)', async () => {
    shalom.createShipment.mockResolvedValue({
      success: false,
      trackingNumber: '',
      guideNumber: '',
      costPen: 0,
      error:
        'SHALOM_CATEGORY_NOT_ALLOWED: el paquete FUSE mide 25 × 8 × 30 cm y pesa 0.8 kg. ' +
        'Las agencias de origen/destino no admiten ninguna de las categorías que contienen el paquete. ' +
        'Las agencias de la ruta admiten: 3, 1096, 1090, 5, 1093. FUSE no emite con una categoría que la courier rechazaría.',
    });

    await expect(
      action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
        shalomClave: '4827',
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
        shalomClave: '4827',
      }),
    ).rejects.toThrow(/SHALOM_CATEGORY_NOT_ALLOWED/);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('persiste el OSE id como TEXTO (la columna shipping_ose_id es TEXT: un entero rompería el UPDATE)', async () => {
    shalom.createShipment.mockResolvedValue({
      success: true,
      trackingNumber: '103149077',
      guideNumber: '103149077',
      costPen: 12,
      securityCode: 'HC7N',
      series: 'V207',
      oseId: 106620694,
    });

    const result = await action.execute('#1731', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any, undefined, {
      shalomClave: '4827',
    });

    expect(result.success).toBe(true);
    // Contract §4.2: sin escritura legada; el OSE id vive en el satélite
    // tipado como TEXTO (courierOseId String → nunca falla por tipo).
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    const writes = [
      ...(prisma.orderShipment.upsert?.mock?.calls ?? []).map((c: any) => c[0].create),
      ...(prisma.orderShipment.update?.mock?.calls ?? []).map((c: any) => c[0].data),
    ];
    expect(writes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ courierOseId: '106620694' }),
      ]),
    );
    expect(
      writes.find((write: any) => 'courierOseId' in write)?.courierOseId,
    ).toEqual(expect.any(String));
  });

  it('SIN FUSE_SENDER_* configurados → 400 honesto ANTES de tocar ninguna courier (cero remitente inventado)', async () => {
    clearSenderEnv();

    const error: any = await action
      .execute('#1727', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any)
      .then(
        () => null,
        (e) => e,
      );

    expect(error).toBeInstanceOf(BadRequestException);
    const message = String(error?.message ?? '');
    expect(message).toContain('FUSE_SENDER_CONFIG_MISSING');
    expect(message).toContain('Falta configurar el remitente real de FUSE (FUSE_SENDER_*)');
    expect(message).toContain('no se emiten guías con datos inventados');
    for (const key of ['FUSE_SENDER_NAME', 'FUSE_SENDER_DOCUMENT', 'FUSE_SENDER_PHONE']) {
      expect(message).toContain(key);
    }
    // CERO llamadas a la courier y cero escrituras: el guard es ANTES de todo
    expect(olva.createShipmentWithDetails).not.toHaveBeenCalled();
    expect(shalom.createShipment).not.toHaveBeenCalled();
    expect(detailsProvider.getDetails).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('con remitente INCOMPLETO → 400 nombra EXACTAMENTE las variables que faltan (nunca completa con un default)', async () => {
    applySenderEnv();
    delete process.env.FUSE_SENDER_DOCUMENT;
    delete process.env.FUSE_SENDER_PHONE;

    const error: any = await action
      .execute('#1727', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any)
      .then(
        () => null,
        (e) => e,
      );

    expect(error).toBeInstanceOf(BadRequestException);
    const message = String(error?.message ?? '');
    expect(message).toContain('FUSE_SENDER_CONFIG_MISSING');
    expect(message).toContain('FUSE_SENDER_DOCUMENT');
    expect(message).toContain('FUSE_SENDER_PHONE');
    // la que SÍ está configurada no se reporta
    expect(message).not.toContain('FUSE_SENDER_NAME');
    expect(olva.createShipmentWithDetails).not.toHaveBeenCalled();
    expect(shalom.createShipment).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('con FUSE_SENDER_* completos → el input de emisión lleva EXACTAMENTE la config (jamás los defaults viejos)', async () => {
    applySenderEnv();

    await action.execute('#1727', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any);

    expect(olva.createShipmentWithDetails).toHaveBeenCalledTimes(1);
    const [input] = olva.createShipmentWithDetails.mock.calls[0];
    expect(input.senderDocument).toBe(process.env.FUSE_SENDER_DOCUMENT);
    expect(input.senderPhone).toBe(process.env.FUSE_SENDER_PHONE);
    // los defaults fabricados que llegaron a un documento real de courier
    expect(input.senderDocument).not.toBe('20601234567');
    expect(input.senderPhone).not.toBe('969165044');
  });

  it('rechaza órdenes de recojo (no llevan guía de courier)', async () => {
    await expect(
      action.execute('#1725', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any),
    ).rejects.toThrow(BadRequestException);
    expect(olva.createShipmentWithDetails).not.toHaveBeenCalled();
  });

  it('retorna NotFoundException para orden inexistente', async () => {
    await expect(
      action.execute('#9999', { id: 'u1', email: 'a@b.c', fullName: 'X', role: 'ADMIN' } as any),
    ).rejects.toThrow(NotFoundException);
  });
});

describe('S36-PHONE — EmitGuideFlowAction prioriza orders_journal.customer_phone normalizado sobre Shopify', () => {
  it('lee customer_phone de orders_journal y envía 9 dígitos limpios a Shalom aunque Shopify tenga otro teléfono o +51', async () => {
    const order1741 = makeOrder('#1741', {
      id: '00000000-0000-0000-0000-000000001741',
      shippingServiceVariantId: 454,
    });
    const prisma: any = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue([order1741]),
        findFirst: jest.fn().mockResolvedValue({
          id: order1741.id,
          salesId: 'SALES-1741',
          orderNumber: '#1741',
        }),
      },
      order: {
        findUnique: jest.fn().mockResolvedValue({
          salesId: 'SALES-1741',
          isFraudHeld: false,
          fraudHoldMeta: null,
          shipment: { carrier: null, guideNumber: null, quote: null, destination: null },
        }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      orderShipment: { findMany: jest.fn().mockResolvedValue([]) },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        if (sql.includes('fraud_hold')) return [{ fraud_hold: false }];
        if (sql.includes('customer_phone')) return [{ customer_phone: '903147673' }];
        if (sql.includes('shipping_guide_number') && sql.includes('shipping_document_url') && !sql.includes('shipping_shalom_clave')) {
          return [];
        }
        if (sql.includes('quote_bulto')) return [];
        const upd = prisma.$executeRaw.mock.calls[prisma.$executeRaw.mock.calls.length - 1];
        return upd
          ? [
              {
                shipping_carrier: upd[1],
                shipping_guide_number: upd[2],
                shipping_security_code: upd[3],
                shipping_shalom_clave: upd[4],
                shipping_document_url: upd[5],
                shipping_emission_source: upd[6],
                shipping_ose_id: upd[7],
              },
            ]
          : [];
      }),
    };
    const shalom = {
      createShipment: jest.fn().mockResolvedValue({
        success: true,
        trackingNumber: '106612405',
        guideNumber: '106612405',
        costPen: 12,
        securityCode: 'PTT7',
        oseId: 108614515,
      }),
    };
    const detailsProviderMock = {
      getDetails: jest.fn().mockResolvedValue({
        ...baseDetails,
        receiverPhone: '+51 900 000 111',
      }),
    };
    const audit = { write: jest.fn().mockResolvedValue(undefined) };
    const action = new EmitGuideFlowAction(
      prisma,
      {} as any,
      shalom as any,
      detailsProviderMock as any,
      audit as any,
    );

    await action.execute(
      '#1741',
      { id: 'u1', email: 'op@fuse.test', fullName: 'Op', role: 'OPERATOR' } as any,
      'shalom',
      { shalomClave: '4827' },
    );

    expect(shalom.createShipment).toHaveBeenCalledWith(
      expect.objectContaining({ receiverPhone: '903147673' }),
    );
  });

  it('cuando customer_phone está vacío, normaliza delivery.receiverPhone (+51/espacios → 9 dígitos)', async () => {
    const order1741 = makeOrder('#1741', {
      id: '00000000-0000-0000-0000-000000001741',
      shippingServiceVariantId: 454,
    });
    const prisma: any = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue([order1741]),
        findFirst: jest.fn().mockResolvedValue({
          id: order1741.id,
          salesId: 'SALES-1741',
          orderNumber: '#1741',
        }),
      },
      order: {
        findUnique: jest.fn().mockResolvedValue({
          salesId: 'SALES-1741',
          isFraudHeld: false,
          fraudHoldMeta: null,
          shipment: { carrier: null, guideNumber: null, quote: null, destination: null },
        }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      orderShipment: { findMany: jest.fn().mockResolvedValue([]) },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        if (sql.includes('fraud_hold')) return [{ fraud_hold: false }];
        if (sql.includes('customer_phone')) return [{ customer_phone: null }];
        if (sql.includes('shipping_guide_number') && sql.includes('shipping_document_url') && !sql.includes('shipping_shalom_clave')) {
          return [];
        }
        return [];
      }),
    };
    const shalom = {
      createShipment: jest.fn().mockResolvedValue({
        success: true,
        trackingNumber: '106612405',
        guideNumber: '106612405',
        costPen: 12,
        securityCode: 'PTT7',
      }),
    };
    const detailsProviderMock = {
      getDetails: jest.fn().mockResolvedValue({
        ...baseDetails,
        receiverPhone: '+51 903-147-673',
      }),
    };
    const audit = { write: jest.fn().mockResolvedValue(undefined) };
    const action = new EmitGuideFlowAction(
      prisma,
      {} as any,
      shalom as any,
      detailsProviderMock as any,
      audit as any,
    );

    await action.execute(
      '#1741',
      { id: 'u1', email: 'op@fuse.test', fullName: 'Op', role: 'OPERATOR' } as any,
      'shalom',
      { shalomClave: '4827' },
    );

    expect(shalom.createShipment).toHaveBeenCalledWith(
      expect.objectContaining({ receiverPhone: '903147673' }),
    );
  });
});
