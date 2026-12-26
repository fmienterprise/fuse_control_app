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

    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const sql = prisma.$executeRaw.mock.calls[0][0].join('?');
    expect(sql).toContain('shipping_guide_number');
    expect(sql).toContain('shipping_shalom_clave');
    expect(sql).toContain('shipping_emission_source');
    const args = prisma.$executeRaw.mock.calls[0].slice(1);
    expect(args).toEqual(expect.arrayContaining(['shalom', '103149077', 'HC7N', '4827', 'manual_operator']));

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
    // T19b: 1 lectura de guía/documento (legada, conservada por
    // shipping_document_url) + 1 confirmación de persistencia (legada) +
    // 1 relectura de la fila COMPLETA para el espejo tipado (Fase 4,
    // writeTypedState) = 3 lecturas SQL crudas; el guard antifraude y el
    // courier persistido salen del modelo tipado (Fase 3).
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(3);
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
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const args = prisma.$executeRaw.mock.calls[0].slice(1);
    // [carrier, guide, security, document, source, oseId, orderId]
    expect(args[0]).toBe('olva');
    expect(args[2]).toBeNull(); // shipping_security_code queda NULL, nunca fabricado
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
    const args = prisma.$executeRaw.mock.calls[0].slice(1);
    expect(args[2]).toBeNull(); // el PIN enviado para Olva no se persiste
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
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);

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
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(audit.write).toHaveBeenCalledTimes(1);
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

    expect(statePrisma.$executeRaw).toHaveBeenCalledTimes(1);
    const args = statePrisma.$executeRaw.mock.calls[0].slice(1);
    expect(args[3]).toBeNull(); // shipping_shalom_clave queda null para Olva
    expect(args[4]).toBe(KEPT_DOC); // shipping_document_url NO se pisó con null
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

    const args = statePrisma.$executeRaw.mock.calls[0].slice(1);
    expect(args[4]).toBe(KEPT_DOC); // el PDF sobrevive aunque la guía esté oculta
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

    const args = statePrisma.$executeRaw.mock.calls[0].slice(1);
    expect(args[4]).toBeNull(); // guía distinta → el PDF viejo ya no corresponde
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
