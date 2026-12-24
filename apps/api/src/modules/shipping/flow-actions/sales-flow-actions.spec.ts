import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfirmQuoteFlowAction } from './confirm-quote.flow-action';
import { PrepareFlowAction } from './prepare.flow-action';
import { DeliverStoreFlowAction } from './deliver-store.flow-action';
import {
  argsOf,
  makeAudit,
  makeOrder,
  makePrisma,
  sqlOf,
  user,
} from './sales-flow-actions.harness';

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
