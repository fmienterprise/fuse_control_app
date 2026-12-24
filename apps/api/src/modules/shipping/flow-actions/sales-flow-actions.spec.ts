import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfirmQuoteFlowAction } from './confirm-quote.flow-action';
import { PrepareFlowAction } from './prepare.flow-action';
import { DeliverStoreFlowAction } from './deliver-store.flow-action';
import { DispatchFlowAction } from './dispatch.flow-action';
import { OrderObservationsService } from '../../sales/application/order-observations.service';

/**
 * T15 — Acciones REALES del flujo de envíos/recojos con persistencia + auditoría.
 *
 * Cada acción tiene: happy path · validaciones (nombre vacío, modalidad
 * incorrecta, guía ausente) · auditoría escrita · reflejo BSale no fatal
 * (HU-011: si el espejo falla se audita REFLECTION_PENDING y la acción local
 * NUNCA falla).
 *
 * Columnas AÑADIDAS con SQL plano (nada de prisma db push/migrate):
 *   orders_journal.shipping_flow_state · quote_bulto · quote_zona · quote_tariff_pen
 * `state` (fiscal, OrderState) JAMÁS se toca: COMPLETED es terminal.
 */
const user = {
  id: 'user-uuid-9',
  email: 'samir@fuseapprl.com',
  fullName: 'Samir (Dirección FUSE)',
  role: 'Ow',
} as any;

interface FlowOrderOverrides {
  id?: string;
  orderNumber?: string;
  shopifyOrderId?: string | null;
  documentTypeId?: number;
  bsaleDocumentId?: number | null;
  shipping_flow_state?: string | null;
  shipping_carrier?: string | null;
  shipping_guide_number?: string | null;
  responsibleName?: string | null;
  responsibleAt?: Date | null;
  quote_bulto?: string | null;
  quote_zona?: string | null;
  quote_tariff_pen?: string | null;
  customer_address?: string | null;
}

const makeOrder = (overrides: FlowOrderOverrides = {}) => ({
  id: 'uuid-#1725',
  orderNumber: '#1725',
  documentTypeId: 49,
  bsaleDocumentId: 65930 as number | null,
  shipping_flow_state: null as string | null,
  shipping_carrier: null as string | null,
  shipping_guide_number: null as string | null,
  responsibleName: null as string | null,
  responsibleAt: null as Date | null,
  quote_bulto: null as string | null,
  quote_zona: null as string | null,
  quote_tariff_pen: null as string | null,
  customer_address: null as string | null,
  ...overrides,
});

/**
 * Prisma simulado con la misma forma que guide-flow-actions.spec:
 *  - $queryRaw con SELECT … FROM orders_journal WHERE id → carga del pedido
 *  - $executeRaw  → UPDATE (se registra la sentencia para aserciones)
 *  - $queryRaw con SELECT de lectura → devuelve lo que el UPDATE persistió
 */
const makePrisma = (order: ReturnType<typeof makeOrder> | null) => {
  const prisma: any = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn(),
    orderJournal: { findUnique: jest.fn(), findMany: jest.fn() },
    orderObservation: { findMany: jest.fn().mockResolvedValue([]) },
    auditLog: { findMany: jest.fn().mockResolvedValue([]) },
  };
  prisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
    const sql = strings.join('?');
    // Carga del pedido por id
    if (sql.includes('SELECT id')) {
      return order ? [{ ...order }] : [];
    }
    // Lectura de vuelta tras el UPDATE (prepare) → devuelve el timestamp real
    if (sql.includes('responsibleAt')) {
      return [
        {
          ...order,
          responsibleAt: order?.responsibleAt ?? new Date('2026-11-21T20:15:00.000Z'),
        },
      ];
    }
    return [];
  });
  return prisma;
};

const sqlOf = (mock: jest.Mock, call = 0) => mock.mock.calls[call][0].join('?');
const argsOf = (mock: jest.Mock, call = 0) => mock.mock.calls[call].slice(1);

const makeAudit = () => ({ write: jest.fn().mockResolvedValue({}) });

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

    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const sql = sqlOf(prisma.$executeRaw);
    expect(sql).toContain('shipping_flow_state');
    expect(sql).toContain('shipping_carrier');
    expect(sql).toContain('quote_bulto');
    expect(sql).toContain('quote_zona');
    expect(sql).toContain('quote_tariff_pen');
    expect(argsOf(prisma.$executeRaw)).toEqual(
      expect.arrayContaining(['QUOTE_CONFIRMED', 'olva', 'caja_xs', 'lima', 'S/ 13.00 – 16.00']),
    );
    // Jamás se toca el estado fiscal
    expect(sql).not.toMatch(/SET\s+state\s*=/);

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
    expect(argsOf(prisma.$executeRaw)).toEqual(
      expect.arrayContaining(['recojo', 'S/ 0.00']),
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
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(sqlOf(prisma.$executeRaw)).toContain('ELSE customer_address');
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
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const sql = sqlOf(prisma.$executeRaw);
    expect(sql).toContain('customer_address');
    expect(argsOf(prisma.$executeRaw)).toEqual(
      expect.arrayContaining([
        'Urbanización Manzanilla Block F9, Cercado de Lima, Lima',
      ]),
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
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const sql = sqlOf(prisma.$executeRaw);
    expect(sql).toContain("delivery_mode = 'courier_branch'");
    expect(sql).toContain("delivery_courier = 'olva'");
    expect(sql).toContain('delivery_branch_id');
    expect(sql).toContain('delivery_branch_name');
    expect(sql).toContain('delivery_branch_address');
    expect(argsOf(prisma.$executeRaw)).toEqual(
      expect.arrayContaining([
        '755',
        'OLVA REAL PLAZA SANTA CLARA',
        'AV. NICOLAS AYLLON 8694',
      ]),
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
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const sql = sqlOf(prisma.$executeRaw);
    expect(sql).toContain("delivery_mode = 'home_delivery'");
    expect(sql).toContain("delivery_courier = 'olva'");
    expect(sql).toContain('delivery_branch_id = NULL');
    expect(sql).toContain('delivery_branch_name = NULL');
    expect(sql).toContain('delivery_branch_address = NULL');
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

    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const sql = sqlOf(prisma.$executeRaw);
    expect(sql).toContain('responsibleName');
    expect(sql).toContain('responsibleAt');
    expect(argsOf(prisma.$executeRaw)).toEqual(expect.arrayContaining(['PREPARED', 'Farid']));
    // Estado fiscal intacto
    expect(sql).not.toMatch(/SET\s+state\s*=/);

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

    const sql = sqlOf(prisma.$executeRaw);
    expect(sql).toContain('shipping_flow_state');
    expect(argsOf(prisma.$executeRaw)).toContain('DELIVERED_STORE');
    expect(sql).not.toMatch(/SET\s+state\s*=/);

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
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);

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
});

describe('DispatchFlowAction (HU-010/HU-011) — POST /api/sales/orders/:orderId/dispatch', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let audit: any;
  let erp: { addDocumentComment: jest.Mock };
  let action: DispatchFlowAction;

  const envioOrder = (overrides: FlowOrderOverrides = {}) =>
    makeOrder({
      id: 'uuid-#1727',
      orderNumber: '#1727',
      documentTypeId: 50,
      bsaleDocumentId: 65928,
      shipping_guide_number: '46003610-26',
      ...overrides,
    });

  beforeEach(() => {
    prisma = makePrisma(envioOrder());
    audit = makeAudit();
    erp = { addDocumentComment: jest.fn().mockResolvedValue(undefined) };
    action = new DispatchFlowAction(prisma, audit, erp as any);
  });

  it('solo acepta envío (doc 45 y 50): recojo (49) → BadRequest', async () => {
    prisma = makePrisma(makeOrder({ id: 'uuid-#1725', orderNumber: '#1725', documentTypeId: 49 }));
    action = new DispatchFlowAction(prisma, audit, erp as any);
    await expect(
      action.execute('uuid-#1725', { responsibleName: 'Samir' }, user),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('exige guía persistida (emit-guide o register-guide): sin guía → BadRequest con mensaje claro y NO cambia el estado', async () => {
    prisma = makePrisma(envioOrder({ shipping_guide_number: null }));
    action = new DispatchFlowAction(prisma, audit, erp as any);

    await expect(
      action.execute('uuid-#1727', { responsibleName: 'Samir' }, user),
    ).rejects.toThrow(/guía/i);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
    expect(erp.addDocumentComment).not.toHaveBeenCalled();
  });

  it('exige responsable con nombre no vacío: vacío → BadRequest sin persistir', async () => {
    await expect(action.execute('uuid-#1727', { responsibleName: '  ' }, user)).rejects.toThrow(
      BadRequestException,
    );
    await expect(action.execute('uuid-#1727', {}, user)).rejects.toThrow(BadRequestException);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('despachar envía courier, tracking y enlace a la notificación de Shopify', async () => {
    prisma = makePrisma(envioOrder({ shipping_carrier: 'olva', shopifyOrderId: '19061292925028' }));
    const customerNotifications = {
      notifyDispatched: jest.fn().mockResolvedValue({ status: 'SENT' }),
    };
    action = new DispatchFlowAction(prisma, audit, erp as any, customerNotifications as any);

    const result = await action.execute('uuid-#1727', { responsibleName: 'Farid' }, user);

    expect(customerNotifications.notifyDispatched).toHaveBeenCalledWith(
      expect.objectContaining({ shopifyOrderId: '19061292925028' }),
      {
        carrier: 'Olva Courier',
        guideNumber: '46003610-26',
        trackingUrl: 'https://tracking.olvacourier.com/?q=46003610-26',
      },
    );
    expect(result.customerNotification).toEqual({ status: 'SENT' });
  });

  it('happy path: shipping_flow_state=DISPATCHED + responsable + auditoría ORDER_DISPATCHED + reflejo «DESPACHADO <fecha> — Guía <número>»', async () => {
    const result = await action.execute(
      'uuid-#1727',
      { responsibleName: 'Farid' },
      user,
    );

    const sql = sqlOf(prisma.$executeRaw);
    expect(sql).toContain('shipping_flow_state');
    expect(sql).toContain('responsibleName');
    expect(sql).not.toMatch(/SET\s+state\s*=/);
    expect(argsOf(prisma.$executeRaw)).toEqual(
      expect.arrayContaining(['DISPATCHED', 'Farid']),
    );

    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'ORDER_DISPATCHED',
        userId: 'user-uuid-9',
        targetRef: 'uuid-#1727',
        payloadDiff: expect.objectContaining({
          name: 'Farid',
          guide: '46003610-26',
          text: expect.stringContaining('Despachado'),
        }),
      }),
    );

    expect(erp.addDocumentComment).toHaveBeenCalledTimes(1);
    const [docId, comment] = erp.addDocumentComment.mock.calls[0];
    expect(docId).toBe(65928);
    expect(comment).toMatch(/^DESPACHADO \d{2}\/\d{2}\/\d{4} — Guía 46003610-26$/);

    expect(result).toEqual({
      success: true,
      orderNumber: '#1727',
      shippingFlowState: 'DISPATCHED',
      guideNumber: '46003610-26',
      dispatchSerial: null,
      responsibleName: 'Farid',
      reflection: 'ok',
      bsaleComment: comment,
    });
  });

  it('el reflejo BSale es NO FATAL: 404 → REFLECTION_PENDING y el despacho persiste', async () => {
    erp.addDocumentComment.mockRejectedValue(new Error('POST comments.json → 404 Not Found'));

    const result = await action.execute('uuid-#1727', { responsibleName: 'Samir' }, user);

    expect(result.success).toBe(true);
    expect(result.shippingFlowState).toBe('DISPATCHED');
    expect(result.reflection).toBe('pending');
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'REFLECTION_PENDING',
        targetRef: 'uuid-#1727',
      }),
    );
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: 'ORDER_DISPATCHED' }),
    );
  });

  it('retorna NotFoundException para pedido inexistente', async () => {
    prisma = makePrisma(null);
    action = new DispatchFlowAction(prisma, audit, erp as any);
    await expect(
      action.execute('uuid-9999', { responsibleName: 'X' }, user),
    ).rejects.toThrow(NotFoundException);
  });
});

describe('GET /api/sales/orders/:orderId/history — los eventos nuevos aparecen con quién y cuándo reales', () => {
  let service: OrderObservationsService;
  let prisma: any;
  let audit: any;
  let journalPort: any;

  beforeEach(() => {
    audit = makeAudit();
    prisma = {
      orderJournal: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'uuid-#1725',
          orderNumber: '#1725',
          createdAt: new Date('2026-11-01T10:00:00Z'),
        }),
      },
      orderObservation: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            actionCode: 'ORDER_PREPARED',
            createdAt: new Date('2026-11-21T20:15:00Z'),
            payloadDiff: {
              name: 'Farid',
              text: 'Pedido alistado — responsable: Farid',
            },
            user: { fullName: 'Farid (Almacén FUSE)' },
            actorRole: 'Op',
          },
          {
            actionCode: 'QUOTE_CONFIRMED',
            createdAt: new Date('2026-11-21T20:10:00Z'),
            payloadDiff: { text: 'Cotización confirmada — Olva · Caja XS · Lima / Callao' },
            user: null,
            actorRole: 'Op',
          },
        ]),
      },
    };
    // Dobles del contrato de puertos (G-03): mismas filas que el doble de
    // Prisma anterior — findUnique → findOrderById, orderObservation.findMany
    // → listObservations, auditLog.findMany → listAuditTrail (mismo orden).
    journalPort = {
      findOrderById: (id: string) => prisma.orderJournal.findUnique({ where: { id } }),
      listObservations: () => prisma.orderObservation.findMany(),
      listAuditTrail: jest.fn(() => prisma.auditLog.findMany()),
    };
    service = new OrderObservationsService(
      journalPort as any,
      audit as any,
      { listShipments: jest.fn().mockResolvedValue({ items: [] }) } as any,
      undefined,
    );
  });

  it('incluye los eventos de auditoría del flujo con who = nombre real del usuario (o rol como fallback) y when = timestamp', async () => {
    const events = await service.history('uuid-#1725');

    const prepared = events.find((e) => e.what.startsWith('Pedido alistado'));
    expect(prepared).toBeTruthy();
    expect(prepared!.who).toBe('Farid (Almacén FUSE)');
    expect(prepared!.when).toBe('2026-11-21T20:15:00.000Z');
    expect(prepared!.source).toBe('Sistema');

    const quoted = events.find((e) => e.what.startsWith('Cotización confirmada'));
    expect(quoted).toBeTruthy();
    expect(quoted!.who).toBe('Op'); // fallback: sin usuario de sesión
    expect(quoted!.when).toBe('2026-11-21T20:10:00.000Z');

    // Orden descendente por fecha
    expect(events[0].when >= events[1].when).toBe(true);
  });

  it('la consulta de auditoría trae el usuario asociado (join) para el «quién»', async () => {
    await service.history('uuid-#1725');
    // G-03: el «quién» (join con users) es contrato del journal port —
    // history() pide la traza de auditoría del pedido con el límite del
    // historial; el SQL exacto (where targetRef + include user) está fijado
    // en order-journal-read.adapter.spec.ts.
    expect(journalPort.listAuditTrail).toHaveBeenCalledWith('uuid-#1725', 50);
  });
});

/**
 * HU-007 CA-5 / FT-004 RF-006 — «bloqueo por contracargo»: el despacho es una
 * acción de FLUJO y un pedido en retención NO puede despacharse. El guard lee
 * la columna añadida con SQL plano `fraud_hold` ANTES de cualquier escritura.
 */
describe('DispatchFlowAction — retención por contracargo (HU-007 CA-5)', () => {
  const heldPrisma = (order: any, held: boolean) => {
    const prisma: any = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn(),
      orderJournal: { findUnique: jest.fn(), findMany: jest.fn() },
      orderObservation: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { findMany: jest.fn().mockResolvedValue([]) },
    };
    prisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      if (sql.includes('fraud_hold')) {
        return [{ fraud_hold: held, fraud_hold_reason: held ? 'Contracargo confirmado' : null }];
      }
      if (sql.includes('SELECT id')) return order ? [{ ...order }] : [];
      if (sql.includes('responsibleAt')) {
        return [{ ...order, responsibleAt: new Date('2026-11-24T15:00:00.000Z') }];
      }
      return [];
    });
    return prisma;
  };

  const envio = () =>
    makeOrder({
      id: 'uuid-#1727',
      orderNumber: '#1727',
      documentTypeId: 50,
      bsaleDocumentId: 65928,
      shipping_guide_number: '46003610-26',
    });

  it('pedido en retención → 400 «Pedido en retención por contracargo» SIN despachar ni auditar', async () => {
    const prisma = heldPrisma(envio(), true);
    const audit: any = makeAudit();
    const erp = { addDocumentComment: jest.fn() };
    const action = new DispatchFlowAction(prisma, audit, erp as any);

    await expect(
      action.execute('uuid-#1727', { responsibleName: 'Samir' }, user),
    ).rejects.toThrow('Pedido en retención por contracargo — libéralo antes de continuar');

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
    expect(erp.addDocumentComment).not.toHaveBeenCalled();
  });

  it('RETENCIÓN LIBERADA → el despacho vuelve a funcionar (flujo restaurado)', async () => {
    const prisma = heldPrisma(envio(), false);
    const audit: any = makeAudit();
    const erp = { addDocumentComment: jest.fn().mockResolvedValue(undefined) };
    const action = new DispatchFlowAction(prisma, audit, erp as any);

    const result = await action.execute('uuid-#1727', { responsibleName: 'Samir' }, user);

    expect(result.shippingFlowState).toBe('DISPATCHED');
    expect(sqlOf(prisma.$executeRaw)).toContain('shipping_flow_state');
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: 'ORDER_DISPATCHED' }),
    );
  });
});

describe('BSale real dispatch via createDocumentShipping (POST /v1/shippings.json)', () => {
  it('DispatchFlowAction usa createDocumentShipping primero y audita BSALE_SHIPPING_CREATED cuando tiene éxito', async () => {
    const prisma = makePrisma(
      makeOrder({
        id: 'uuid-#1730',
        orderNumber: '#1730',
        documentTypeId: 50,
        bsaleDocumentId: 77100,
        shipping_guide_number: '46009999-26',
      }),
    );
    const audit: any = makeAudit();
    const erp = {
      addDocumentComment: jest.fn().mockResolvedValue(undefined),
      createDocumentShipping: jest.fn().mockResolvedValue({ shippingId: 99123, guideNumber: 551 }),
    };
    const action = new DispatchFlowAction(prisma, audit, erp as any);

    const result = await action.execute('uuid-#1730', { responsibleName: 'Farid' }, user);

    expect(result.success).toBe(true);
    expect(result.shippingFlowState).toBe('DISPATCHED');
    expect(result.reflection).toBe('ok');
    expect(erp.createDocumentShipping).toHaveBeenCalledWith(
      expect.objectContaining({
        bsaleDocumentId: 77100,
        observation: expect.stringContaining('DESPACHADO'),
      }),
    );
    expect(erp.addDocumentComment).not.toHaveBeenCalled();
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'BSALE_SHIPPING_CREATED',
        targetRef: 'uuid-#1730',
        payloadDiff: expect.objectContaining({
          bsaleDocumentId: 77100,
          shippingId: 99123,
        }),
      }),
    );
  });

  it('doc 45 (VENTA ENVIO) despacha y persiste el correlativo DC01 del DESPACHO BSale en shipping_dispatch_serial', async () => {
    const prisma = makePrisma(
      makeOrder({
        id: 'uuid-#1748',
        orderNumber: '#1748',
        documentTypeId: 45,
        bsaleDocumentId: 18207,
        shipping_guide_number: '3299552',
      }),
    );
    const audit: any = makeAudit();
    const erp = {
      addDocumentComment: jest.fn().mockResolvedValue(undefined),
      createDocumentShipping: jest.fn().mockResolvedValue({
        shippingId: 11736,
        guideNumber: 5158,
        guideSerial: 'DC01-5158',
      }),
    };
    const action = new DispatchFlowAction(prisma, audit, erp as any);

    const result = await action.execute('uuid-#1748', { responsibleName: 'Samir' }, user);

    expect(result.success).toBe(true);
    expect(result.dispatchSerial).toBe('DC01-5158');
    // Dos UPDATE: estado de flujo + persistencia del DC01 (nunca `state` fiscal).
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);
    const serialSql = sqlOf(prisma.$executeRaw, 1);
    expect(serialSql).toContain('shipping_dispatch_serial');
    expect(argsOf(prisma.$executeRaw, 1)).toEqual(
      expect.arrayContaining(['DC01-5158', 'uuid-#1748']),
    );
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'BSALE_SHIPPING_CREATED',
        payloadDiff: expect.objectContaining({ dispatchSerial: 'DC01-5158' }),
      }),
    );
  });

  it('DispatchFlowAction es NO FATAL si createDocumentShipping falla: audita BSALE_SHIPPING_FAILED y cae a reflectToBsale', async () => {
    const prisma = makePrisma(
      makeOrder({
        id: 'uuid-#1731',
        orderNumber: '#1731',
        documentTypeId: 50,
        bsaleDocumentId: 77101,
        shipping_guide_number: '46009998-26',
      }),
    );
    const audit: any = makeAudit();
    const erp = {
      addDocumentComment: jest.fn().mockResolvedValue(undefined),
      createDocumentShipping: jest.fn().mockRejectedValue(new Error('BSALE_SHIPPING_NO_DETAILS')),
    };
    const action = new DispatchFlowAction(prisma, audit, erp as any);

    const result = await action.execute('uuid-#1731', { responsibleName: 'Farid' }, user);

    expect(result.success).toBe(true);
    expect(result.shippingFlowState).toBe('DISPATCHED');
    expect(result.reflection).toBe('ok');
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'BSALE_SHIPPING_FAILED',
        targetRef: 'uuid-#1731',
        payloadDiff: expect.objectContaining({
          bsaleDocumentId: 77101,
          reason: expect.stringContaining('BSALE_SHIPPING_NO_DETAILS'),
        }),
      }),
    );
    expect(erp.addDocumentComment).toHaveBeenCalledTimes(1);
  });

  it('DeliverStoreFlowAction usa createDocumentShipping primero y audita BSALE_SHIPPING_CREATED cuando tiene éxito', async () => {
    const prisma = makePrisma(
      makeOrder({
        id: 'uuid-#1732',
        orderNumber: '#1732',
        documentTypeId: 49,
        bsaleDocumentId: 77102,
      }),
    );
    const audit: any = makeAudit();
    const erp = {
      addDocumentComment: jest.fn().mockResolvedValue(undefined),
      createDocumentShipping: jest.fn().mockResolvedValue({ shippingId: 99124, guideNumber: null }),
    };
    const action = new DeliverStoreFlowAction(prisma, audit, erp as any);

    const result = await action.execute(
      'uuid-#1732',
      { dniVerified: true, confirmed: true },
      user,
    );

    expect(result.success).toBe(true);
    expect(result.shippingFlowState).toBe('DELIVERED_STORE');
    expect(result.reflection).toBe('ok');
    expect(erp.createDocumentShipping).toHaveBeenCalledWith(
      expect.objectContaining({
        bsaleDocumentId: 77102,
        observation: expect.stringContaining('ENTREGADO'),
      }),
    );
    expect(erp.addDocumentComment).not.toHaveBeenCalled();
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'BSALE_SHIPPING_CREATED',
        targetRef: 'uuid-#1732',
        payloadDiff: expect.objectContaining({
          bsaleDocumentId: 77102,
          shippingId: 99124,
        }),
      }),
    );
  });

  it('DeliverStoreFlowAction es NO FATAL si createDocumentShipping falla: audita BSALE_SHIPPING_FAILED y cae a reflectToBsale', async () => {
    const prisma = makePrisma(
      makeOrder({
        id: 'uuid-#1733',
        orderNumber: '#1733',
        documentTypeId: 49,
        bsaleDocumentId: 77103,
      }),
    );
    const audit: any = makeAudit();
    const erp = {
      addDocumentComment: jest.fn().mockRejectedValue(new Error('404 Not Found')),
      createDocumentShipping: jest.fn().mockRejectedValue(new Error('BSALE_HTTP_ERROR: 500')),
    };
    const action = new DeliverStoreFlowAction(prisma, audit, erp as any);

    const result = await action.execute(
      'uuid-#1733',
      { dniVerified: true, confirmed: true },
      user,
    );

    expect(result.success).toBe(true);
    expect(result.shippingFlowState).toBe('DELIVERED_STORE');
    expect(result.reflection).toBe('pending');
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'BSALE_SHIPPING_FAILED',
        targetRef: 'uuid-#1733',
        payloadDiff: expect.objectContaining({
          reason: expect.stringContaining('BSALE_HTTP_ERROR: 500'),
        }),
      }),
    );
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: 'REFLECTION_PENDING' }),
    );
  });
});
