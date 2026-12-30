import { BadRequestException, NotFoundException } from '@nestjs/common';
import { EmitGuideFlowAction } from './emit-guide.flow-action';
import { RegisterGuideFlowAction } from './register-guide.flow-action';
import { findOrderInWindow } from './guide-persistence';
import {
  applySenderEnv,
  buildOrders,
  clearSenderEnv,
  detailsProvider,
  makeOrder,
  makePrisma,
  makeStatefulPrisma,
} from './guide-flow-actions.harness';

/** Último dato escrito al satélite tipado (§4.2 — escritura 100% tipada). */
const typedShipmentWrite = (prisma: any): any => {
  const updates = prisma.orderShipment?.update?.mock?.calls ?? [];
  const upserts = prisma.orderShipment?.upsert?.mock?.calls ?? [];
  if (updates.length > 0) return updates[updates.length - 1][0].data;
  if (upserts.length > 0) return upserts[upserts.length - 1][0].create;
  return {};
};

beforeEach(() => applySenderEnv());
afterEach(() => clearSenderEnv());

describe('RegisterGuideFlowAction — registro manual de guía emitida en el portal', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let audit: any;
  let action: RegisterGuideFlowAction;

  beforeEach(() => {
    prisma = makePrisma(buildOrders());
    audit = { write: jest.fn().mockResolvedValue({}) };
    action = new RegisterGuideFlowAction(prisma as any, audit);
  });

  it('persiste guía+PIN del operador, escribe auditoría GUIDE_REGISTERED_MANUALLY con el usuario de sesión y devuelve los valores guardados', async () => {
    const user = { id: 'user-uuid-9', email: 'samir@fuseapprl.com', fullName: 'Samir', role: 'ADMIN' } as any;

    const result = await action.execute(
      '#1731',
      {
        guideNumber: '103149077',
        securityCode: 'HC7N',
        shalomClave: '4827',
        documentUrl: 'https://fileserver.shalomcontrol.com/rotulo/x.pdf',
      },
      user,
    );

    // Contract §4.2: sin escritura legada (las columnas son dropeadas) — la
    // guía/PIN/códigos/documento viven en el satélite tipado.
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(typedShipmentWrite(prisma)).toEqual(
      expect.objectContaining({
        carrier: 'shalom',
        guideNumber: '103149077',
        courierVerificationCode: 'HC7N',
        pickupPin: '4827',
        emissionSource: 'manual_operator',
        documentStorageKey: 'https://fileserver.shalomcontrol.com/rotulo/x.pdf',
      }),
    );

    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'GUIDE_REGISTERED_MANUALLY',
        userId: 'user-uuid-9',
        targetRef: 'uuid-#1731',
        actorRole: 'ADMIN',
      }),
    );

    expect(result).toEqual(
      expect.objectContaining({
        success: true,
        emissionSource: 'manual_operator',
        guideNumber: '103149077',
        securityCode: 'HC7N',
        shalomClave: '4827',
      }),
    );
  });

  it('lee de vuelta lo persistido (query de confirmación) en lugar de confiar en el eco', async () => {
    const user = { id: 'u2', email: 'op@fuseapprl.com', fullName: 'Op', role: 'OPERATOR' } as any;
    const result = await action.execute(
      '#1731',
      { guideNumber: '103149077', securityCode: 'HC7N', shalomClave: '4827' },
      user,
    );
    // T19b/contract §4.2: 1 lectura de respaldo del documento legado
    // (DB-02) + 1 relectura de la fila COMPLETA para writeTypedState = 2
    // lecturas SQL crudas; el guard antifraude, la confirmación de
    // persistencia y el courier salen del modelo tipado (Fase 3/4).
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
    expect(prisma.order.findUnique).toHaveBeenCalled();
    expect(result.guideNumber).toBe('103149077'); // valor leído de la BD, no del eco del request
    expect(result.securityCode).toBe('HC7N');
    expect(result.shalomClave).toBe('4827');
  });

  it('Olva SIN PIN → registro exitoso y NINGÚN PIN persistido (Olva = domicilio, sin PIN)', async () => {
    const user = { id: 'u4', email: 'op@f.c', fullName: 'Op', role: 'OPERATOR' } as any;

    // #1727: modalidad 453 → Olva (sin courier persistida en el pedido)
    const result = await action.execute('#1727', { guideNumber: '46003610-26' }, user);

    expect(result.success).toBe(true);
    expect(result.carrier).toBe('olva');
    expect(result.guideNumber).toBe('46003610-26');
    expect(result.securityCode).toBeFalsy();
    // Contract §4.2: sin escritura legada; el satélite lleva carrier/guía y
    // NINGÚN PIN (nunca fabricado).
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(typedShipmentWrite(prisma)).toEqual(
      expect.objectContaining({
        carrier: 'olva',
        guideNumber: '46003610-26',
        courierVerificationCode: null,
        pickupPin: null,
      }),
    );
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: 'GUIDE_REGISTERED_MANUALLY' }),
    );
  });

  it('Olva CON PIN en el body → lo IGNORA: no lo persiste ni lo devuelve (cero datos fabricados)', async () => {
    const user = { id: 'u5', email: 'op@f.c', fullName: 'Op', role: 'OPERATOR' } as any;

    const result = await action.execute(
      '#1727',
      { guideNumber: '46003610-26', securityCode: '1234' },
      user,
    );

    expect(result.success).toBe(true);
    expect(result.securityCode).toBeFalsy(); // nunca «1234»
    // El PIN enviado para Olva no se persiste (cero datos fabricados).
    expect(typedShipmentWrite(prisma)).toEqual(
      expect.objectContaining({ courierVerificationCode: null, pickupPin: null }),
    );
    expect(JSON.stringify(result)).not.toContain('1234');
  });

  it('Shalom SIN PIN → 400 honesto (el PIN del portal es obligatorio SOLO para Shalom)', async () => {
    const user = { id: 'u6', email: 'op@f.c', fullName: 'Op', role: 'OPERATOR' } as any;

    await expect(
      action.execute('#1731', { guideNumber: '103149077' }, user),
    ).rejects.toThrow(BadRequestException);
    await expect(
      action.execute('#1731', { guideNumber: '103149077' }, user),
    ).rejects.toThrow(/PIN/);
    // sin persistir ni auditar nada
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('S25: Shalom SIN shalomClave o con clave inválida → 400 honesto sin persistir ni auditar', async () => {
    const user = { id: 'u6b', email: 'op@f.c', fullName: 'Op', role: 'OPERATOR' } as any;

    await expect(
      action.execute('#1731', { guideNumber: '103149077', securityCode: 'P7H7' }, user),
    ).rejects.toThrow(/SHALOM_CLAVE_REQUIRED/);

    for (const bad of ['123', 'abcd', '1111', '1234', '2026']) {
      await expect(
        action.execute('#1731', { guideNumber: '103149077', securityCode: 'P7H7', shalomClave: bad }, user),
      ).rejects.toThrow(/SHALOM_CLAVE_INVALID/);
    }
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('rechaza guideNumber vacío con BadRequest', async () => {
    const user = { id: 'u2', email: 'op@f.c', fullName: 'Op', role: 'OPERATOR' } as any;
    await expect(action.execute('#1731', { guideNumber: '' }, user)).rejects.toThrow(
      BadRequestException,
    );
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('retorna NotFoundException para orden inexistente', async () => {
    const user = { id: 'u2', email: 'op@f.c', fullName: 'Op', role: 'OPERATOR' } as any;
    await expect(action.execute('#9999', { guideNumber: 'X' }, user)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('valida el PIN Shalom EN EL SERVIDOR: alfanumérico de 4 (p. ej. P7H7) → lo acepta; cualquier otra forma → 400 honesto sin persistir', async () => {
    const user = { id: 'u3', email: 'op@f.c', fullName: 'Op', role: 'OPERATOR' } as any;

    // Forma real del PIN del portal Shalom: 4 alfanuméricos
    const ok = await action.execute(
      '#1731',
      { guideNumber: '103149077', securityCode: 'P7H7', shalomClave: '4827' },
      user,
    );
    expect(ok.success).toBe(true);
    expect(ok.securityCode).toBe('P7H7');
    expect(ok.shalomClave).toBe('4827');
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.orderShipment.upsert).toHaveBeenCalledTimes(1);

    // Mal formado → BadRequest (400) con mensaje honesto, sin tocar la BD
    for (const bad of ['P7H', 'P7H77', 'P-7H', 'PIN 7', 'PIN']) {
      await expect(
        action.execute('#1731', { guideNumber: '103149077', securityCode: bad, shalomClave: '4827' }, user),
      ).rejects.toThrow(BadRequestException);
      await expect(
        action.execute('#1731', { guideNumber: '103149077', securityCode: bad, shalomClave: '4827' }, user),
      ).rejects.toThrow(/PIN/);
    }
    // solo el intento válido llegó a persistirse
    expect(prisma.orderShipment.upsert).toHaveBeenCalledTimes(1);
    expect(audit.write).toHaveBeenCalledTimes(1);
  });

  /**
   * T60 (R2.14) — `guide-persistence.ts:289` (`persistGuideRecord`) pasaba el
   * cliente RAÍZ: el `SELECT … FOR UPDATE` de la relectura salía en autocommit
   * y el bloqueo por pedido se liberaba al terminar el statement.
   */
  it('T60 (R2.14): persistGuideRecord escribe el satélite DENTRO de $transaction', async () => {
    const tx: any = makePrisma(buildOrders());
    prisma.$transaction = jest.fn(async (arg: any) => (typeof arg === 'function' ? arg(tx) : arg));
    const user = { id: 'u7', email: 'op@f.c', fullName: 'Op', role: 'OPERATOR' } as any;

    await action.execute(
      '#1731',
      { guideNumber: '103149077', securityCode: 'HC7N', shalomClave: '4827' },
      user,
    );

    const forUpdateReads = (db: any) =>
      db.$queryRaw.mock.calls.filter(([s]: any[]) =>
        String(s.join('?')).includes('FOR UPDATE'),
      ).length;
    const typedWrites = (db: any) =>
      db.orderShipment.upsert.mock.calls.map((c: any[]) => c[0]?.create ?? {});

    // RED observado: rootForUpdateReads=1, txForUpdateReads=0, txCalls=0.
    expect({
      rootForUpdateReads: forUpdateReads(prisma),
      txForUpdateReads: forUpdateReads(tx),
      txCalls: prisma.$transaction.mock.calls.length,
      guideOnTx: typedWrites(tx).some(
        (w: any) => w?.carrier === 'shalom' && w?.guideNumber === '103149077',
      ),
      guideOnRoot: typedWrites(prisma).some((w: any) => w?.carrier === 'shalom'),
    }).toEqual({
      rootForUpdateReads: 0,
      txForUpdateReads: 1,
      txCalls: 1,
      guideOnTx: true,
      guideOnRoot: false,
    });
  });

  // --- Prevención DATA LOSS #1731 (2026-11-24) ---------------------------
  // El PDF que Olva devuelve en la emisión es IRRECUPERABLE: el registro
  // solo expone GET /v1/shipping-records/cart/{cartId}/label (por carrito,
  // perdido) y el portal público devuelve vacío para TODA guía. Por eso el
  // registro manual nunca destruye un documento persistido sin sustituto.
  const KEPT_DOC = 'data:application/pdf;base64,JVBERi0xLjcK';
  const olvaUser = { id: 'u9', email: 'op@f.c', fullName: 'Op', role: 'OPERATOR' } as any;

  it('conserva el documento courier persistido al re-registrar la MISMA guía sin documento nuevo', async () => {
    const statePrisma = makeStatefulPrisma(buildOrders(), {
      shipping_carrier: 'olva',
      shipping_guide_number: '46003746-26',
      shipping_document_url: KEPT_DOC,
    });
    const stateAction = new RegisterGuideFlowAction(statePrisma as any, audit);

    const result = await stateAction.execute(
      '#1731',
      { guideNumber: '46003746-26', securityCode: '1234' },
      olvaUser,
    );

    // Contract §4.2: sin escritura legada — el PDF NO se pisó con null
    // (read-back: tipado sin data: → respaldo legado DB-02 conserva el valor).
    expect(statePrisma.$executeRaw).not.toHaveBeenCalled();
    expect(typedShipmentWrite(statePrisma)).toEqual(
      expect.objectContaining({ pickupPin: null, documentStorageKey: null }),
    );
    expect(result.documentUrl).toBe(KEPT_DOC);
  });

  it('conserva el documento cuando la guía está oculta (columna vacía): un run e2e interrumpido no pierde el PDF', async () => {
    const statePrisma = makeStatefulPrisma(buildOrders(), {
      shipping_carrier: 'olva',
      shipping_guide_number: '',
      shipping_document_url: KEPT_DOC,
    });
    const stateAction = new RegisterGuideFlowAction(statePrisma as any, audit);

    const result = await stateAction.execute(
      '#1731',
      { guideNumber: 'TEST-REG-0001', securityCode: '1234' },
      olvaUser,
    );

    // El PDF sobrevive aunque la guía esté oculta (read-back legado DB-02).
    expect(statePrisma.$executeRaw).not.toHaveBeenCalled();
    expect(result.documentUrl).toBe(KEPT_DOC);
  });

  it('descarta el documento al registrar una guía DISTINTA (nunca sirve el PDF de otra guía)', async () => {
    const statePrisma = makeStatefulPrisma(buildOrders(), {
      shipping_carrier: 'olva',
      shipping_guide_number: '46003746-26',
      shipping_document_url: KEPT_DOC,
    });
    const stateAction = new RegisterGuideFlowAction(statePrisma as any, audit);

    const result = await stateAction.execute(
      '#1731',
      { guideNumber: '99999999-26', securityCode: '1234' },
      olvaUser,
    );

    // Guía distinta → el PDF viejo ya no corresponde (el tipado queda limpio
    // y el read-back NO cae al legado cuando la ruta pidió limpiar).
    expect(statePrisma.$executeRaw).not.toHaveBeenCalled();
    expect(typedShipmentWrite(statePrisma)).toEqual(
      expect.objectContaining({ documentStorageKey: null }),
    );
    expect(result.documentUrl ?? null).toBeNull();
  });
});

/**
 * HU-007 CA-5 / FT-004 RF-006 — «bloqueo por contracargo» sobre las acciones
 * de GUÍA: un pedido en retención NO puede emitir ni registrar guía. El guard
 * corre ANTES de cualquier llamada externa (courier ni Shopify) y responde con
 * el mensaje de negocio exacto, sin código técnico.
 */
describe('Retención por contracargo — bloqueo de guía (HU-007 CA-5 / RF-006)', () => {
  const user = {
    id: 'user-uuid-9',
    email: 'samir@fuseapprl.com',
    fullName: 'Samir',
    role: 'Ow',
  } as any;

  const heldPrisma = (orders: any[], held: boolean) =>
    ({
      orderJournal: {
        findMany: jest.fn().mockResolvedValue(orders),
        findFirst: jest.fn().mockImplementation(() =>
          Promise.resolve({ id: 'uuid-held', salesId: 'SALES-HELD', orderNumber: '#held' }),
        ),
      },
      // Fase 3: la retención se lee del modelo tipado (isFraudHeld +
      // fraud_hold_meta) con la MISMA data del fixture legado.
      order: {
        findUnique: jest.fn().mockResolvedValue({
          salesId: 'SALES-HELD',
          isFraudHeld: held,
          fraudHoldMeta: held ? { reason: 'Contracargo confirmado' } : null,
          shipment: null,
        }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      orderShipment: { findMany: jest.fn().mockResolvedValue([]) },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn(),
    }) as any;

  it('emit-guide en pedido retenido → 400 con el mensaje de negocio y CERO llamadas externas', async () => {
    const prisma = heldPrisma(buildOrders(), true);
    const olva = { createShipmentWithDetails: jest.fn() };
    const shalom = { createShipment: jest.fn() };
    const detailsProvider = { getDetails: jest.fn() };
    const audit = { write: jest.fn() };
    const action = new EmitGuideFlowAction(
      prisma,
      olva as any,
      shalom as any,
      detailsProvider as any,
      audit as any,
    );

    await expect(action.execute('#1731', user)).rejects.toThrow(
      'Pedido en retención por contracargo — libéralo antes de continuar',
    );

    expect(detailsProvider.getDetails).not.toHaveBeenCalled();
    expect(olva.createShipmentWithDetails).not.toHaveBeenCalled();
    expect(shalom.createShipment).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('register-guide en pedido retenido → 400 sin persistir la guía manual', async () => {
    const prisma = heldPrisma(buildOrders(), true);
    const audit = { write: jest.fn() };
    const action = new RegisterGuideFlowAction(prisma, audit as any);

    await expect(
      action.execute('#1731', { guideNumber: '46003999-26', securityCode: '1234' }, user),
    ).rejects.toThrow('Pedido en retención por contracargo — libéralo antes de continuar');

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });
});

describe('S33 — findOrderInWindow más allá de la ventana de 50 (página 2+, ej. TK08-1065)', () => {
  it('si la orden no está en findMany(50), hace fallback a findFirst por orderNumber o bsaleSerialNumber', async () => {
    const page1 = [makeOrder('#1800'), makeOrder('#1799')];
    const page2Order = makeOrder('TK08-1065', {
      id: '00000000-0000-0000-0000-000000001065',
      bsaleSerialNumber: 'TK08-1065',
    });

    const prismaByOrderNumber: any = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue(page1),
        findFirst: jest.fn().mockResolvedValueOnce(page2Order),
      },
      $executeRaw: jest.fn(),
      $queryRaw: jest.fn(),
    };
    const foundDirect = await findOrderInWindow(prismaByOrderNumber, 'TK08-1065');
    expect(foundDirect).toEqual({ order: page2Order, idx: page1.length });
    expect(prismaByOrderNumber.orderJournal.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orderNumber: 'TK08-1065' } }),
    );

    const bySerial = makeOrder('BSALE-7788', {
      id: '00000000-0000-0000-0000-000000007788',
      bsaleSerialNumber: 'TK08-1065',
    });
    const prismaBySerial: any = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue(page1),
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(bySerial),
      },
      $executeRaw: jest.fn(),
      $queryRaw: jest.fn(),
    };
    const foundSerial = await findOrderInWindow(prismaBySerial, 'TK08-1065');
    expect(foundSerial).toEqual({ order: bySerial, idx: page1.length });
    expect(prismaBySerial.orderJournal.findFirst).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ where: { bsaleSerialNumber: 'TK08-1065' } }),
    );

    const prismaMissing: any = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue(page1),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      $executeRaw: jest.fn(),
      $queryRaw: jest.fn(),
    };
    await expect(findOrderInWindow(prismaMissing, 'TK08-9999')).rejects.toThrow(NotFoundException);
  });
});
