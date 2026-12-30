import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfirmQuoteFlowAction } from './confirm-quote.flow-action';
import { PrepareFlowAction } from './prepare.flow-action';
import { DeliverStoreFlowAction } from './deliver-store.flow-action';
import { EmitGuideFlowAction } from './emit-guide.flow-action';
import {
  applySenderEnv,
  clearSenderEnv,
} from './guide-flow-actions.harness';
import { DispatchFlowAction } from './dispatch.flow-action';
import { makeAudit, makeOrder, makePrisma, user } from './sales-flow-actions.harness';

/** Último `create` del satélite tipado (§4.2 — la escritura es 100% tipada). */
const typedCreateOf = (prisma: any): any =>
  prisma.orderShipment.upsert.mock.calls[prisma.orderShipment.upsert.mock.calls.length - 1]?.[0]
    ?.create ?? {};
/** Sentencias legadas ejecutadas por la ruta (guard §4.2). */
const legacySqlOf = (prisma: any): string =>
  prisma.$executeRaw.mock.calls.map((c: any[]) => c[0].join('?')).join('\n');

/**
 * T40 (R2.10/R2.13/R2.17) — doble con `$transaction` ACTIVO que registra si
 * cada escritura (estado tipado + auditoría) ocurre dentro del callback de la
 * transacción, siguiendo el patrón de revert-flow (`runWithTransactionalAudit`).
 */
const withTxTracking = (prisma: any) => {
  const trace: Array<{ step: string; inTx: boolean }> = [];
  let depth = 0;
  prisma.$transaction = jest.fn(async (cb: (tx: any) => Promise<any>) => {
    depth += 1;
    try {
      return await cb(prisma);
    } finally {
      depth -= 1;
    }
  });
  const mark = (step: string) => trace.push({ step, inTx: depth > 0 });
  for (const method of ['upsert', 'update'] as const) {
    const original = prisma.orderShipment[method].bind(prisma.orderShipment);
    prisma.orderShipment[method] = jest.fn(async (...args: any[]) => {
      mark('state-write');
      return original(...args);
    });
  }
  prisma.auditLog.create = jest.fn(async (args: any) => {
    mark('audit');
    return { id: 'audit-tx', ...args?.data };
  });
  return { trace };
};

/** Usuario con id UUID real: la ruta transaccional lo conserva tal cual
 * (mismo contenido de auditoría que antes; sin normalización visible). */
const txUser = {
  id: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
  role: 'Ow',
} as any;

describe('ConfirmQuoteFlowAction — POST /api/sales/orders/:orderId/confirm-quote', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let audit: any;
  let action: ConfirmQuoteFlowAction;

  beforeEach(() => {
    prisma = makePrisma(makeOrder({ id: 'uuid-#1727', orderNumber: '#1727', documentTypeId: 50, bsaleDocumentId: 65928 }));
    audit = makeAudit();
    action = new ConfirmQuoteFlowAction(prisma, audit);
  });

  it('para un envío (doc 50) persiste shipping_carrier + cotización y deja shipping_flow_state=QUOTE_CONFIRMED', async () => {
    const result = await action.execute(
      'uuid-#1727',
      {
        courier: 'olva',
        bulto: 'caja_xs',
        zona: 'lima',
        tariffPen: 'S/ 13.00 – 16.00',
        deliveryAddress: 'Av. Los Olivos 123, Lima',
      },
      user,
    );

    // Contract §4.2: sin escritura legada (las columnas son dropeadas).
    expect(legacySqlOf(prisma)).toBe('');
    const typed = typedCreateOf(prisma);
    expect(typed).toEqual(
      expect.objectContaining({
        flowState: 'QUOTE_CONFIRMED',
        carrier: 'olva',
        quote: expect.objectContaining({
          bulto: 'caja_xs',
          zona: 'lima',
          tariffPen: 'S/ 13.00 – 16.00',
        }),
      }),
    );
    // Jamás se toca el estado fiscal
    expect(typed).not.toHaveProperty('state');

    expect(result).toEqual({
      success: true,
      orderNumber: '#1727',
      shippingFlowState: 'QUOTE_CONFIRMED',
      carrier: 'olva',
      quote: { bulto: 'caja_xs', zona: 'lima', tariffPen: 'S/ 13.00 – 16.00' },
    });
  });

  it('para un recojo (doc 49) acepta courier=recojo (modalidad sin courier) y persiste el flujo', async () => {
    prisma = makePrisma(makeOrder());
    action = new ConfirmQuoteFlowAction(prisma, audit);

    const result = await action.execute(
      'uuid-#1725',
      { courier: 'recojo', bulto: 'recojo', zona: 'lima', tariffPen: 'S/ 0.00' },
      user,
    );

    expect(result.shippingFlowState).toBe('QUOTE_CONFIRMED');
    expect(result.carrier).toBe('recojo');
    expect(typedCreateOf(prisma)).toEqual(
      expect.objectContaining({
        flowState: 'QUOTE_CONFIRMED',
        carrier: 'recojo',
        quote: expect.objectContaining({ bulto: 'recojo', tariffPen: 'S/ 0.00' }),
      }),
    );
  });

  it('escribe auditoría QUOTE_CONFIRMED con el payload de la cotización y el resumen legible', async () => {
    await action.execute(
      'uuid-#1727',
      {
        courier: 'olva',
        bulto: 'caja_s',
        zona: 'provincia',
        tariffPen: 'S/ 18.00 – 22.00',
        deliveryAddress: 'Av. Los Olivos 123, Lima',
      },
      user,
    );

    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'QUOTE_CONFIRMED',
        userId: 'user-uuid-9',
        actorRole: 'Ow',
        targetRef: 'uuid-#1727',
        payloadDiff: expect.objectContaining({
          orderNumber: '#1727',
          courier: 'olva',
          bulto: 'caja_s',
          zona: 'provincia',
          tariffPen: 'S/ 18.00 – 22.00',
          text: expect.stringContaining('Cotización confirmada'),
        }),
      }),
    );
  });

  it('rechaza modalidad incorrecta: envío con courier=recojo y recojo con courier de paquetería', async () => {
    await expect(
      action.execute('uuid-#1727', { courier: 'recojo', bulto: 'x', zona: 'lima', tariffPen: '1' }, user),
    ).rejects.toThrow(BadRequestException);

    prisma = makePrisma(makeOrder());
    action = new ConfirmQuoteFlowAction(prisma, audit);
    await expect(
      action.execute('uuid-#1725', { courier: 'olva', bulto: 'x', zona: 'lima', tariffPen: '1' }, user),
    ).rejects.toThrow(BadRequestException);

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('rechaza campos de cotización vacíos con BadRequest y sin persistir', async () => {
    await expect(
      action.execute('uuid-#1727', { courier: 'olva', bulto: '', zona: 'lima', tariffPen: '1' }, user),
    ).rejects.toThrow(BadRequestException);
    await expect(
      action.execute('uuid-#1727', { courier: '', bulto: 'caja_xs', zona: 'lima', tariffPen: '1' }, user),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('retorna NotFoundException para pedido inexistente', async () => {
    prisma = makePrisma(null);
    action = new ConfirmQuoteFlowAction(prisma, audit);
    await expect(
      action.execute('uuid-9999', { courier: 'olva', bulto: 'x', zona: 'lima', tariffPen: '1' }, user),
    ).rejects.toThrow(NotFoundException);
  });

  it('conserva compatibilidad: sin deliveryAddress nuevo reutiliza customer_address persistida', async () => {
    prisma = makePrisma(makeOrder({
      id: 'uuid-#1727',
      orderNumber: '#1727',
      documentTypeId: 50,
      customer_address: 'Av. Persistida 456, Puente Piedra',
    }));
    action = new ConfirmQuoteFlowAction(prisma, audit);

    const result = await action.execute(
      'uuid-#1727',
      { courier: 'olva', bulto: 'caja_xs', zona: 'lima', tariffPen: 'S/ 13.00' },
      user,
    );

    expect(result.success).toBe(true);
    // Sin dirección nueva: la dirección persistida se conserva (el CASE del
    // legado) — hoy la gana la fila tipada viva.
    expect(legacySqlOf(prisma)).toBe('');
    expect(typedCreateOf(prisma).destination).toEqual(
      expect.objectContaining({ address: 'Av. Persistida 456, Puente Piedra' }),
    );
  });

  it('persiste deliveryAddress corregida en customer_address para la emisión de guía (S4)', async () => {
    const result = await action.execute(
      'uuid-#1727',
      {
        courier: 'olva',
        bulto: 'caja_xs',
        zona: 'lima',
        tariffPen: 'S/ 13.00 – 16.00',
        deliveryAddress: '  Urbanización Manzanilla Block F9, Cercado de Lima, Lima  ',
      },
      user,
    );

    expect(result.success).toBe(true);
    expect(legacySqlOf(prisma)).toBe('');
    expect(typedCreateOf(prisma).destination).toEqual(
      expect.objectContaining({
        address: 'Urbanización Manzanilla Block F9, Cercado de Lima, Lima',
      }),
    );
  });

  it('Olva Tienda/Agente (olvaDeliveryType=O) persiste delivery_mode=courier_branch + oficina y permite confirmar sin deliveryAddress usando oficina como respaldo', async () => {
    const result = await action.execute(
      'uuid-#1727',
      {
        courier: 'olva',
        bulto: 'caja_xs',
        zona: 'lima',
        tariffPen: 'S/ 10.50',
        olvaDeliveryType: 'O',
        olvaOfficeId: '755',
        olvaOfficeName: 'OLVA REAL PLAZA SANTA CLARA',
        olvaOfficeAddress: 'AV. NICOLAS AYLLON 8694',
      },
      user,
    );

    expect(result.success).toBe(true);
    expect(legacySqlOf(prisma)).toBe('');
    expect(typedCreateOf(prisma)).toEqual(
      expect.objectContaining({
        deliveryMode: 'courier_branch',
        quote: expect.objectContaining({ courier: 'olva' }),
        destination: expect.objectContaining({
          branch: expect.objectContaining({
            id: '755',
            name: 'OLVA REAL PLAZA SANTA CLARA',
            address: 'AV. NICOLAS AYLLON 8694',
          }),
        }),
      }),
    );
  });

  it('Olva Tienda/Agente (olvaDeliveryType=O) sin olvaOfficeId rechaza con BadRequestException sin persistir', async () => {
    await expect(
      action.execute(
        'uuid-#1727',
        {
          courier: 'olva',
          bulto: 'caja_xs',
          zona: 'lima',
          tariffPen: 'S/ 10.50',
          deliveryAddress: 'Av. Los Olivos 123',
          olvaDeliveryType: 'O',
          olvaOfficeId: '   ',
        },
        user,
      ),
    ).rejects.toThrow(BadRequestException);

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('Olva Domicilio (olvaDeliveryType=D) persiste delivery_mode=home_delivery y limpia delivery_branch_* a NULL', async () => {
    const result = await action.execute(
      'uuid-#1727',
      {
        courier: 'olva',
        bulto: 'caja_xs',
        zona: 'lima',
        tariffPen: 'S/ 13.00',
        deliveryAddress: 'Av. Los Olivos 123, Lima',
        olvaDeliveryType: 'D',
      },
      user,
    );

    expect(result.success).toBe(true);
    expect(legacySqlOf(prisma)).toBe('');
    expect(typedCreateOf(prisma)).toEqual(
      expect.objectContaining({
        deliveryMode: 'home_delivery',
        quote: expect.objectContaining({ courier: 'olva' }),
        destination: expect.objectContaining({ branch: null }),
      }),
    );
  });

  it('T40 (R2.10): la escritura de flujo y la auditoría QUOTE_CONFIRMED ocurren dentro de UNA $transaction', async () => {
    const { trace } = withTxTracking(prisma);
    action = new ConfirmQuoteFlowAction(prisma, audit);

    await action.execute(
      'uuid-#1727',
      {
        courier: 'olva',
        bulto: 'caja_xs',
        zona: 'lima',
        tariffPen: 'S/ 13.00',
        deliveryAddress: 'Av. Los Olivos 123',
      },
      txUser,
    );

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    // Escritura de estado Y auditoría, ambas dentro del callback de la transacción.
    expect(trace).toEqual([
      { step: 'state-write', inTx: true },
      { step: 'audit', inTx: true },
    ]);
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actionCode: 'QUOTE_CONFIRMED',
        userId: txUser.id,
        actorRole: 'Ow',
        targetRef: 'uuid-#1727',
        ipAddress: '127.0.0.1',
        payloadDiff: expect.objectContaining({
          orderNumber: '#1727',
          courier: 'olva',
          bulto: 'caja_xs',
          zona: 'lima',
          // La tarifa la manda el servidor (F5 #2): el rango oficial gana
          // sobre el monto del cliente — mismo contenido que antes del cambio.
          tariffPen: 'S/ 13.00 – 16.00',
          text: expect.stringContaining('Cotización confirmada'),
        }),
      }),
    });
    // En la ruta transaccional la auditoría NO viaja por el writer separado.
    expect(audit.write).not.toHaveBeenCalled();
  });
});

describe('PrepareFlowAction (HU-010) — POST /api/sales/orders/:orderId/prepare', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let audit: any;
  let action: PrepareFlowAction;

  beforeEach(() => {
    prisma = makePrisma(makeOrder({ id: 'uuid-#1725', orderNumber: '#1725' }));
    audit = makeAudit();
    action = new PrepareFlowAction(prisma, audit);
  });

  it('avisos de recojo: alistar dispara la notificación nativa de Shopify sin cambiar el flujo', async () => {
    const customerNotifications = {
      notifyReadyForPickup: jest.fn().mockResolvedValue({ status: 'SENT' }),
    };
    action = new PrepareFlowAction(prisma, audit, customerNotifications as any);

    const result = await action.execute('uuid-#1725', { preparedByName: 'Farid' }, user);

    expect(customerNotifications.notifyReadyForPickup).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'uuid-#1725', orderNumber: '#1725' }),
    );
    expect(result.shippingFlowState).toBe('PREPARED');
    expect(result.customerNotification).toEqual({ status: 'SENT' });
  });

  it('persiste responsable (nombre + fecha/hora reales) y shipping_flow_state=PREPARED', async () => {
    const result = await action.execute('uuid-#1725', { preparedByName: '  Farid  ' }, user);

    // Contract §4.2: sin escritura legada (responsibleName/responsibleAt/
    // shipping_flow_state son dropeadas).
    expect(legacySqlOf(prisma)).toBe('');
    const typed = typedCreateOf(prisma);
    expect(typed).toEqual(
      expect.objectContaining({
        flowState: 'PREPARED',
        preparedBy: 'Farid',
        preparedAt: expect.any(Date),
      }),
    );
    // Estado fiscal intacto
    expect(typed).not.toHaveProperty('state');

    expect(result.success).toBe(true);
    expect(result.responsibleName).toBe('Farid');
    expect(result.shippingFlowState).toBe('PREPARED');
    expect(result.responsibleAt).toBeTruthy();
  });

  it('escribe auditoría ORDER_PREPARED con name + at', async () => {
    const result = await action.execute('uuid-#1725', { preparedByName: 'Samir' }, user);

    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'ORDER_PREPARED',
        userId: 'user-uuid-9',
        targetRef: 'uuid-#1725',
        payloadDiff: expect.objectContaining({
          name: 'Samir',
          at: result.responsibleAt,
          text: expect.stringContaining('Pedido alistado'),
        }),
      }),
    );
  });

  it('rechaza nombre vacío con BadRequest (HU-010: sin responsable NO avanza) y no persiste', async () => {
    await expect(action.execute('uuid-#1725', { preparedByName: '   ' }, user)).rejects.toThrow(
      BadRequestException,
    );
    await expect(action.execute('uuid-#1725', {}, user)).rejects.toThrow(BadRequestException);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('retorna NotFoundException para pedido inexistente', async () => {
    prisma = makePrisma(null);
    action = new PrepareFlowAction(prisma, audit);
    await expect(action.execute('uuid-9999', { preparedByName: 'X' }, user)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('T40 (R2.13): la escritura PREPARED y la auditoría ORDER_PREPARED ocurren dentro de UNA $transaction', async () => {
    const { trace } = withTxTracking(prisma);
    action = new PrepareFlowAction(prisma, audit);

    const result = await action.execute('uuid-#1725', { preparedByName: 'Samir' }, txUser);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(trace).toEqual([
      { step: 'state-write', inTx: true },
      { step: 'audit', inTx: true },
    ]);
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actionCode: 'ORDER_PREPARED',
        userId: txUser.id,
        actorRole: 'Ow',
        targetRef: 'uuid-#1725',
        ipAddress: '127.0.0.1',
        payloadDiff: expect.objectContaining({
          name: 'Samir',
          at: result.responsibleAt,
          text: expect.stringContaining('Pedido alistado'),
        }),
      }),
    });
    expect(audit.write).not.toHaveBeenCalled();
  });
});

describe('DeliverStoreFlowAction (HU-008/HU-011) — POST /api/sales/orders/:orderId/deliver-store', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let audit: any;
  let erp: { addDocumentComment: jest.Mock };
  let action: DeliverStoreFlowAction;

  beforeEach(() => {
    prisma = makePrisma(makeOrder());
    audit = makeAudit();
    erp = { addDocumentComment: jest.fn().mockResolvedValue(undefined) };
    action = new DeliverStoreFlowAction(prisma, audit, erp as any);
  });

  it('solo acepta recojo (doc 49): envíos → BadRequest', async () => {
    prisma = makePrisma(makeOrder({ id: 'uuid-#1727', orderNumber: '#1727', documentTypeId: 50 }));
    action = new DeliverStoreFlowAction(prisma, audit, erp as any);
    await expect(
      action.execute('uuid-#1727', { dniVerified: true, confirmed: true }, user),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('exige la confirmación del DNI físico (dniVerified + confirmed), si no → BadRequest', async () => {
    await expect(
      action.execute('uuid-#1725', { dniVerified: false, confirmed: true }, user),
    ).rejects.toThrow(BadRequestException);
    await expect(action.execute('uuid-#1725', {}, user)).rejects.toThrow(BadRequestException);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(erp.addDocumentComment).not.toHaveBeenCalled();
  });

  it('happy path: shipping_flow_state=DELIVERED_STORE + auditoría + reflejo BSale «ENTREGADO <fecha> — Guía sin guía»', async () => {
    const result = await action.execute(
      'uuid-#1725',
      { dniVerified: true, confirmed: true },
      user,
    );

    expect(legacySqlOf(prisma)).toBe('');
    const typed = typedCreateOf(prisma);
    expect(typed).toEqual(expect.objectContaining({ flowState: 'DELIVERED_STORE' }));
    expect(typed).not.toHaveProperty('state');

    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'ORDER_DELIVERED_STORE',
        userId: 'user-uuid-9',
        targetRef: 'uuid-#1725',
        payloadDiff: expect.objectContaining({ dniVerified: true }),
      }),
    );

    // HU-011: reflejo en el documento BSale con guía real o «sin guía»
    expect(erp.addDocumentComment).toHaveBeenCalledTimes(1);
    const [docId, comment] = erp.addDocumentComment.mock.calls[0];
    expect(docId).toBe(65930);
    expect(comment).toMatch(/^ENTREGADO \d{2}\/\d{2}\/\d{4} — Guía sin guía$/);
    expect(result).toEqual({
      success: true,
      orderNumber: '#1725',
      shippingFlowState: 'DELIVERED_STORE',
      reflection: 'ok',
      bsaleComment: comment,
    });
  });

  it('usa la guía persistida cuando existe: «ENTREGADO <fecha> — Guía <número>»', async () => {
    prisma = makePrisma(makeOrder({ shipping_guide_number: 'REC-1725' }));
    action = new DeliverStoreFlowAction(prisma, audit, erp as any);

    const result = await action.execute(
      'uuid-#1725',
      { dniVerified: true, confirmed: true },
      user,
    );

    expect(erp.addDocumentComment.mock.calls[0][1]).toContain('Guía REC-1725');
    expect(result.reflection).toBe('ok');
  });

  it('el reflejo BSale es NO FATAL: si el espejo falla (404) la entrega persiste y se audita REFLECTION_PENDING', async () => {
    erp.addDocumentComment.mockRejectedValue(
      new Error('COMMENT_MIRROR_FAILED: POST comments.json → 404 Not Found'),
    );

    const result = await action.execute(
      'uuid-#1725',
      { dniVerified: true, confirmed: true },
      user,
    );

    expect(result.success).toBe(true);
    expect(result.shippingFlowState).toBe('DELIVERED_STORE');
    expect(result.reflection).toBe('pending');
    expect(legacySqlOf(prisma)).toBe('');
    expect(typedCreateOf(prisma)).toEqual(
      expect.objectContaining({ flowState: 'DELIVERED_STORE' }),
    );

    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'REFLECTION_PENDING',
        targetRef: 'uuid-#1725',
        payloadDiff: expect.objectContaining({
          reason: expect.stringContaining('404'),
          bsaleDocumentId: 65930,
        }),
      }),
    );
    // ORDER_DELIVERED_STORE también quedó escrito
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: 'ORDER_DELIVERED_STORE' }),
    );
  });

  it('sin documento BSale → REFLECTION_PENDING (no fatal) con la acción local completada', async () => {
    prisma = makePrisma(makeOrder({ bsaleDocumentId: null }));
    action = new DeliverStoreFlowAction(prisma, audit, erp as any);

    const result = await action.execute(
      'uuid-#1725',
      { dniVerified: true, confirmed: true },
      user,
    );

    expect(result.success).toBe(true);
    expect(result.reflection).toBe('pending');
    expect(erp.addDocumentComment).not.toHaveBeenCalled();
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'REFLECTION_PENDING',
        payloadDiff: expect.objectContaining({ reason: expect.stringContaining('DOCUMENTO') }),
      }),
    );
  });

  it('retorna NotFoundException para pedido inexistente', async () => {
    prisma = makePrisma(null);
    action = new DeliverStoreFlowAction(prisma, audit, erp as any);
    await expect(
      action.execute('uuid-9999', { dniVerified: true, confirmed: true }, user),
    ).rejects.toThrow(NotFoundException);
  });

  it('T40 (R2.17): la escritura DELIVERED_STORE y la auditoría ORDER_DELIVERED_STORE ocurren dentro de UNA $transaction', async () => {
    const { trace } = withTxTracking(prisma);
    action = new DeliverStoreFlowAction(prisma, audit, erp as any);

    await action.execute('uuid-#1725', { dniVerified: true, confirmed: true }, txUser);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(trace).toEqual([
      { step: 'state-write', inTx: true },
      { step: 'audit', inTx: true },
    ]);
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actionCode: 'ORDER_DELIVERED_STORE',
        userId: txUser.id,
        actorRole: 'Ow',
        targetRef: 'uuid-#1725',
        ipAddress: '127.0.0.1',
        payloadDiff: expect.objectContaining({
          dniVerified: true,
          confirmed: true,
          text: 'Entregado en mostrador — DNI físico verificado',
        }),
      }),
    });
    expect(audit.write).not.toHaveBeenCalled();
  });
});

describe('DispatchFlowAction (HU-010) — POST /api/sales/orders/:orderId/dispatch', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let audit: any;
  let erp: { addDocumentComment: jest.Mock };

  const envioOrder = () =>
    makeOrder({
      id: 'uuid-#1727',
      orderNumber: '#1727',
      documentTypeId: 50,
      bsaleDocumentId: 65928,
      shipping_guide_number: '46003610-26',
    });

  beforeEach(() => {
    prisma = makePrisma(envioOrder());
    audit = makeAudit();
    erp = { addDocumentComment: jest.fn().mockResolvedValue(undefined) };
  });

  it('T40 (R2.10): la escritura DISPATCHED y la auditoría ORDER_DISPATCHED ocurren dentro de UNA $transaction', async () => {
    const { trace } = withTxTracking(prisma);
    const action = new DispatchFlowAction(prisma, audit, erp as any);

    const result = await action.execute('uuid-#1727', { responsibleName: 'Farid' }, txUser);

    expect(result.success).toBe(true);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(trace).toEqual([
      { step: 'state-write', inTx: true },
      { step: 'audit', inTx: true },
    ]);
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actionCode: 'ORDER_DISPATCHED',
        userId: txUser.id,
        actorRole: 'Ow',
        targetRef: 'uuid-#1727',
        ipAddress: '127.0.0.1',
        payloadDiff: expect.objectContaining({
          name: 'Farid',
          guide: '46003610-26',
          text: expect.stringContaining('Despachado'),
        }),
      }),
    });
    expect(audit.write).not.toHaveBeenCalled();
  });
});

/**
 * T37 / TK08-1118 — defensa en backend: un pedido ya despachado (DISPATCHED /
 * DELIVERED_STORE) o con correlativo de despacho BSale (DC01) JAMÁS admite una
 * nueva emisión de guía. El rechazo es 400 ANTES de tocar la courier.
 */
describe('EmitGuideFlowAction — pedido despachado jamás re-emite guía (T37)', () => {
  let olva: { createShipmentWithDetails: jest.Mock };
  let shalom: { createShipment: jest.Mock };
  let detailsProvider: { getDetails: jest.Mock };
  let audit: ReturnType<typeof makeAudit>;

  const makeAction = (order: any) => {
    const prisma = makePrisma(order);
    // findOrderInWindow recorre la ventana de 50 pedidos (el doble de este
    // spec no trae findMany por defecto).
    prisma.orderJournal.findMany.mockResolvedValue(order ? [order] : []);
    return {
      prisma,
      action: new EmitGuideFlowAction(
        prisma as any,
        olva as any,
        shalom as any,
        detailsProvider as any,
        audit as any,
      ),
    };
  };

  /** Pedido envío (doc 50) ya cerrado por el flujo (sin guía: el caso
   *  peligroso — hoy caería en la emisión normal). */
  const closedOrder = (overrides: Record<string, any> = {}) => {
    const order = makeOrder({
      id: 'uuid-#1821',
      orderNumber: '#1821',
      documentTypeId: 50,
      shipping_carrier: 'olva',
      ...overrides,
    }) as any;
    return order;
  };

  const expectRejectedDispatched = async (order: any) => {
    const { action, prisma } = makeAction(order);
    const err: any = await action.execute('#1821', user, 'olva').then(
      () => null,
      (e) => e,
    );
    expect(err).not.toBeNull();
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getStatus()).toBe(400);
    expect(err.message).toContain('ORDER_ALREADY_DISPATCHED');
    // Cero llamadas a la courier y cero escrituras: el rechazo es ANTES de emitir.
    expect(olva.createShipmentWithDetails).not.toHaveBeenCalled();
    expect(shalom.createShipment).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  };

  beforeAll(() => applySenderEnv());
  afterAll(() => clearSenderEnv());

  beforeEach(() => {
    olva = { createShipmentWithDetails: jest.fn() };
    shalom = { createShipment: jest.fn() };
    detailsProvider = { getDetails: jest.fn() };
    audit = makeAudit();
  });

  it('DISPATCHED → 400 ORDER_ALREADY_DISPATCHED sin llamar a la courier', async () => {
    await expectRejectedDispatched(closedOrder({ shipping_flow_state: 'DISPATCHED' }));
  });

  it('DELIVERED_STORE → 400 ORDER_ALREADY_DISPATCHED sin llamar a la courier', async () => {
    await expectRejectedDispatched(closedOrder({ shipping_flow_state: 'DELIVERED_STORE' }));
  });

  it('con despacho BSale DC01 (aunque el flujo no diga DISPATCHED) → 400 ORDER_ALREADY_DISPATCHED', async () => {
    const order = closedOrder();
    order.shipping_dispatch_serial = 'DC01-5328';
    await expectRejectedDispatched(order);
  });

  it('DISPATCHED con guía ya emitida (caso #1821) → el código es ORDER_ALREADY_DISPATCHED, no un error genérico de guía', async () => {
    await expectRejectedDispatched(
      closedOrder({ shipping_flow_state: 'DISPATCHED', shipping_guide_number: '46004330-26' }),
    );
  });

  it('PRESERVE: un pedido NO despachado pasa el guard y sigue su flujo normal', async () => {
    detailsProvider.getDetails.mockRejectedValue(new Error('DETAILS_DOWN'));
    const { action } = makeAction(
      closedOrder({ shipping_flow_state: 'QUOTE_CONFIRMED', shipping_guide_number: null }),
    );

    const result = await action.execute('#1821', user, 'olva');

    // No lanzó ORDER_ALREADY_DISPATCHED: llegó hasta
    // la resolución de detalles (el guard no bloquea pedidos abiertos).
    expect(result.success).toBe(false);
    expect(result.error).toBe('DETAILS_DOWN');
  });
});
