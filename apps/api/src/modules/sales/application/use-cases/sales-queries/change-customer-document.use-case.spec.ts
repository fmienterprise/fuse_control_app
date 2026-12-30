import { ChangeSalesCustomerDocumentUseCase } from './change-customer-document.use-case';
import { SalesOrderLookupService } from './sales-order-lookup.service';
import { BsaleVoidGuardService } from './bsale-void-guard.service';

/**
 * T54 (S1) — regresión de uso para `POST /sales/orders/:id/change-customer-document`
 * (cambio de documento fiscal DNI/RUC → anular comprobante BSale + re-emitir).
 *
 * A diferencia del spec del controlador (que ensambla el caso de uso con
 * dobles), este spec ejercita el CASO DE USO con el `SalesOrderLookupService`
 * y el `BsaleVoidGuardService` REALES sobre puertos mockeados: la cadena de
 * dinero «sin confirmación de anulación NO se reescribe la orden» queda
 * fijada en el nivel de negocio, no en el de wiring.
 */
const ORDER_ID = 'ord-cd-1';

const makeOrder = (over: Record<string, any> = {}) => ({
  id: ORDER_ID,
  shopifyOrderId: '7001',
  orderNumber: '#1901',
  salesId: 'SHOPIFY-7001',
  customerDniRuc: '72471355',
  customerDocumentType: null,
  customerName: 'Cliente Original',
  bsaleDocumentId: 18336,
  bsaleSerialNumber: 'TK08-1080',
  reviewContext: { stockOverrideApproved: true, other: 'ignored' },
  lines: [],
  ...over,
});

/**
 * Doble del puerto `SalesDataPort`: `orderJournal.findFirst` distingue la
 * resolución del caso de uso (`where.OR`) de la lectura best-effort del
 * guard (`where.id` + `select salesId`), y `order.findUnique` devuelve el
 * satélite tipado que lee el guard para el estado de flujo.
 */
const makeData = (order: any, flowState: string | null = 'QUOTE_CONFIRMED') => {
  const data: any = {
    orderJournal: {
      findFirst: jest.fn().mockImplementation(async (args: any) => {
        if (args?.where?.OR) return order;
        if (args?.where?.id) return order ? { salesId: order.salesId } : null;
        return null;
      }),
      update: jest.fn().mockImplementation(async (args: any) => ({ ...order, ...args?.data })),
    },
    order: {
      findUnique: jest
        .fn()
        .mockResolvedValue(flowState ? { shipment: { flowState } } : null),
    },
    orderObservation: { create: jest.fn().mockResolvedValue({ id: 'obs-1' }) },
    auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
    $transaction: jest.fn(async (ops: any[]) => Promise.all(ops)),
  };
  return data;
};

/** Doble del ERP BSale: estado de anulación + anulación real. */
const makeErp = () => ({
  getDocumentVoidState: jest
    .fn()
    .mockResolvedValue({ state: 0, hasReturn: false, creditNoteNumber: null }),
  voidDocument: jest.fn().mockResolvedValue({
    returnId: 901,
    creditNoteDocumentId: 66200,
    creditNoteNumber: 950,
    alreadyVoided: false,
  }),
});

const makeEmit = () => ({
  execute: jest.fn().mockResolvedValue({
    processed: 1,
    results: [{ orderId: ORDER_ID, outcome: 'EMITTED', bsaleDocumentId: 18340 }],
  }),
});

/** Caso de uso REAL + lookup y void-guard REALES sobre los dobles de puerto. */
const build = (data: any, erp: any, emit: any) =>
  new ChangeSalesCustomerDocumentUseCase(
    data as any,
    new SalesOrderLookupService(data as any),
    new BsaleVoidGuardService(data as any, erp as any),
    emit as any,
  );

const actor = { id: 'u-1', email: 'farid@fmienterprise.com', fullName: 'Farid', role: 'Sa' } as any;
const REASON = 'DNI mal registrado en el pedido';

/**
 * T55 (S1) — doble con estado COMPARTIDO journal↔orders: ambas filas parten
 * iguales y el espejo de paridad debe mantenerlas iguales tras la
 * transición. `order.updateMany` es la superficie tipada (sin ella la
 * guardia de degradación no espeja, igual que `writeTypedState`).
 */
const makeParityData = (order: any) => {
  const data = makeData(order);
  const journalRow = { ...order };
  const ordersRow: any = {
    id: 'typed-parity-cd',
    salesId: order.salesId,
    state: order.state,
    errorCode: order.errorCode ?? null,
    customerName: order.customerName ?? null,
    bsaleDocumentId: order.bsaleDocumentId ?? null,
    bsaleSerialNumber: order.bsaleSerialNumber ?? null,
    reviewContext: order.reviewContext ?? null,
  };
  data.orderJournal.findUnique = jest.fn(async (args: any) =>
    args?.where?.id === journalRow.id ? { ...journalRow } : null,
  );
  const baseUpdate = data.orderJournal.update;
  data.orderJournal.update = jest.fn(async (args: any) => {
    const res = await baseUpdate(args);
    Object.assign(journalRow, args?.data);
    return res;
  });
  data.order = {
    ...data.order,
    updateMany: jest.fn(async (args: any) => {
      if (args?.where?.salesId !== ordersRow.salesId) return { count: 0 };
      Object.assign(ordersRow, args.data);
      return { count: 1 };
    }),
  };
  return { data, journalRow, ordersRow };
};

describe('ChangeSalesCustomerDocumentUseCase — anulación + re-emisión (S4)', () => {
  it('anula el comprobante BSale, rota el salesId, reescribe la orden en VALIDATED y re-emite UNA vez', async () => {
    const order = makeOrder();
    const data = makeData(order);
    const erp = makeErp();
    const emit = makeEmit();
    const useCase = build(data, erp, emit);

    const res: any = await useCase.execute({
      identifier: '7001',
      body: { customerDniRuc: '71234567', reason: REASON },
      user: actor,
      ip: '10.0.0.8',
    });

    // 1) La verificación y la anulación del comprobante PREVIO ocurren.
    expect(erp.getDocumentVoidState).toHaveBeenCalledTimes(1);
    expect(erp.getDocumentVoidState).toHaveBeenCalledWith(18336, 'TK08-1080');
    expect(erp.voidDocument).toHaveBeenCalledTimes(1);
    expect(erp.voidDocument).toHaveBeenCalledWith({
      bsaleDocumentId: 18336,
      bsaleDocumentNumber: 'TK08-1080',
      reason: REASON,
    });

    // 2) Observación con el comprobante anulado, el cambio y el motivo.
    expect(data.orderObservation.create).toHaveBeenCalledTimes(1);
    expect(data.orderObservation.create).toHaveBeenCalledWith({
      data: {
        orderId: ORDER_ID,
        authorName: 'Farid',
        authorRole: 'Sa',
        kind: 'OTRO',
        text: `Cambio de documento del cliente — reemplaza doc BSale TK08-1080 anulado · DNI 72471355 → DNI 71234567 · Motivo: ${REASON}`,
      },
    });

    // 3) Escrituras de estado en UNA sola transacción (obs + journal).
    expect(data.$transaction).toHaveBeenCalledTimes(1);
    const txOps = data.$transaction.mock.calls[0][0] as any[];
    expect(txOps).toHaveLength(2);
    expect(data.orderJournal.update).toHaveBeenCalledTimes(1);
    expect(data.orderJournal.update).toHaveBeenCalledWith({
      // El update va por el id ya resuelto (regresión TK08-1078), nunca por
      // el parámetro del front.
      where: { id: ORDER_ID },
      data: expect.objectContaining({
        customerDniRuc: '71234567',
        customerDocumentType: 'DNI',
        customerDocumentNumber: '71234567',
        state: 'VALIDATED',
        errorCode: null,
        salesId: 'SHOPIFY-7001-R1',
        bsaleDocumentId: null,
        bsaleSerialNumber: null,
      }),
    });
    // reviewContext exacto: conserva solo stockOverrideApproved y registra
    // el void completo (sin claves ajenas heredadas).
    expect(data.orderJournal.update.mock.calls[0][0].data.reviewContext).toEqual({
      stockOverrideApproved: true,
      resolution: 'change_customer_document',
      manualCustomerVerified: true,
      previousCustomerDniRuc: '72471355',
      previousCustomerDocumentType: 'DNI',
      customerDniRuc: '71234567',
      customerDocumentType: 'DNI',
      voidedBsaleDocumentId: 18336,
      bsaleVoid: {
        mode: 'api',
        returnId: 901,
        creditNoteDocumentId: 66200,
        creditNoteNumber: 950,
        alreadyVoided: false,
      },
      reason: REASON,
      updatedBy: 'Farid',
      updatedAt: expect.any(String),
    });

    // 4) Auditoría CUSTOMER_DOCUMENT_CHANGED con la rotación de salesId.
    expect(data.auditLog.create).toHaveBeenCalledTimes(1);
    expect(data.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'u-1',
        actorRole: 'Sa',
        actionCode: 'CUSTOMER_DOCUMENT_CHANGED',
        targetRef: ORDER_ID,
        payloadDiff: expect.objectContaining({
          orderNumber: '#1901',
          previousDniRuc: '72471355',
          previousDocumentType: 'DNI',
          customerDniRuc: '71234567',
          voidedBsaleDocumentId: 18336,
          oldSalesId: 'SHOPIFY-7001',
          nextSalesId: 'SHOPIFY-7001-R1',
          reason: REASON,
          updatedBy: 'Farid',
        }),
        ipAddress: '10.0.0.8',
      }),
    });

    // 5) Re-emisión: exactamente UNA invocación con el contexto del actor.
    expect(emit.execute).toHaveBeenCalledTimes(1);
    expect(emit.execute).toHaveBeenCalledWith({
      userId: 'u-1',
      actorRole: 'Sa',
      ipAddress: '10.0.0.8',
      manual: true,
    });

    expect(res.order.customerDniRuc).toBe('71234567');
    expect(res.order.state).toBe('VALIDATED');
    expect(res.orderOutcome).toEqual({
      orderId: ORDER_ID,
      outcome: 'EMITTED',
      bsaleDocumentId: 18340,
    });
  });

  it('T55 (S1): la transición a VALIDATED del journal queda espejada en orders (paridad journal↔orders)', async () => {
    const order = makeOrder({ state: 'REVIEW_REQUIRED', errorCode: 'CLIENT_DNI_UNVERIFIED' });
    const { data, journalRow, ordersRow } = makeParityData(order);
    const erp = makeErp();
    const emit = makeEmit();
    const useCase = build(data, erp, emit);

    await useCase.execute({
      identifier: '7001',
      body: { customerDniRuc: '71234567', reason: REASON },
      user: actor,
      ip: '10.0.0.8',
    });

    // El journal SÍ ejecutó la transición (y rotó el salesId)…
    expect(journalRow.state).toBe('VALIDATED');
    expect(journalRow.errorCode).toBe(null);
    expect(journalRow.salesId).toBe('SHOPIFY-7001-R1');
    // …y el tipado debe quedar IGUAL. RED previo: `orders` se quedaba en
    // REVIEW_REQUIRED/CLIENT_DNI_UNVERIFIED mientras el journal avanzaba
    // (la divergencia viva reportada en producción).
    expect(ordersRow.state).toBe('VALIDATED');
    expect(ordersRow.errorCode).toBe(journalRow.errorCode);
    expect(ordersRow.state).toBe(journalRow.state);
    expect(data.order.updateMany).toHaveBeenCalledTimes(1);
    expect(data.order.updateMany).toHaveBeenCalledWith({
      where: { salesId: 'SHOPIFY-7001' },
      data: expect.objectContaining({ state: 'VALIDATED', errorCode: null }),
    });
  });

  it('ORDER_ALREADY_DISPATCHED: la orden que no puede anularse NO se reescribe (sin tx, sin auditoría, sin re-emisión)', async () => {
    const order = makeOrder();
    // El satélite tipado reporta el pedido ya despachado: el void guard
    // bloquea antes de tocar BSale o la orden.
    const data = makeData(order, 'DISPATCHED');
    const erp = makeErp();
    const emit = makeEmit();
    const useCase = build(data, erp, emit);

    await expect(
      useCase.execute({
        identifier: '7001',
        body: { customerDniRuc: '71234567', reason: REASON },
        user: actor,
      }),
    ).rejects.toThrow(/ORDER_ALREADY_DISPATCHED/);

    // Ni anulación ni escritura alguna: la orden queda intacta.
    expect(erp.getDocumentVoidState).not.toHaveBeenCalled();
    expect(erp.voidDocument).not.toHaveBeenCalled();
    expect(data.$transaction).not.toHaveBeenCalled();
    expect(data.orderJournal.update).not.toHaveBeenCalled();
    expect(data.orderObservation.create).not.toHaveBeenCalled();
    expect(data.auditLog.create).not.toHaveBeenCalled();
    expect(emit.execute).not.toHaveBeenCalled();
  });

  it('BSALE_VOID_VERIFICATION_UNAVAILABLE: sin confirmación de BSale la venta NO se modifica (fail-closed)', async () => {
    const order = makeOrder();
    const data = makeData(order);
    const erp = makeErp();
    erp.getDocumentVoidState.mockRejectedValue(new Error('timeout bsale'));
    const emit = makeEmit();
    const useCase = build(data, erp, emit);

    await expect(
      useCase.execute({
        identifier: '7001',
        body: { customerDniRuc: '71234567', reason: REASON },
        user: actor,
      }),
    ).rejects.toThrow(/BSALE_VOID_VERIFICATION_UNAVAILABLE/);

    expect(erp.voidDocument).not.toHaveBeenCalled();
    expect(data.$transaction).not.toHaveBeenCalled();
    expect(data.orderJournal.update).not.toHaveBeenCalled();
    expect(data.orderObservation.create).not.toHaveBeenCalled();
    expect(data.auditLog.create).not.toHaveBeenCalled();
    expect(emit.execute).not.toHaveBeenCalled();
  });

  it('validación: documento inválido, motivo vacío y nombre inválido rechazan SIN resolver la orden', async () => {
    const order = makeOrder();
    const data = makeData(order);
    const erp = makeErp();
    const emit = makeEmit();
    const useCase = build(data, erp, emit);

    // Documento inválido: ni lookup ni BSale.
    await expect(
      useCase.execute({
        identifier: '7001',
        body: { customerDniRuc: '123', reason: REASON },
        user: actor,
      }),
    ).rejects.toThrow(/CLIENT_DNI_INVALID/);

    // Motivo vacío: contrato «el motivo viaja al comentario de BSale».
    await expect(
      useCase.execute({
        identifier: '7001',
        body: { customerDniRuc: '71234567', reason: '   ' },
        user: actor,
      }),
    ).rejects.toThrow(/REASON_REQUIRED/);

    // Nombre inválido (solo dígitos).
    await expect(
      useCase.execute({
        identifier: '7001',
        body: { customerDniRuc: '71234567', customerName: '12345', reason: REASON },
        user: actor,
      }),
    ).rejects.toThrow(/CLIENT_NAME_MISSING/);

    expect(data.orderJournal.findFirst).not.toHaveBeenCalled();
    expect(erp.getDocumentVoidState).not.toHaveBeenCalled();
    expect(erp.voidDocument).not.toHaveBeenCalled();
    expect(data.$transaction).not.toHaveBeenCalled();
    expect(data.orderJournal.update).not.toHaveBeenCalled();
    expect(data.auditLog.create).not.toHaveBeenCalled();
    expect(emit.execute).not.toHaveBeenCalled();
  });

  it('SAME_CUSTOMER_DOCUMENT: sin cambio real de documento no se anula ni se reescribe', async () => {
    const order = makeOrder();
    const data = makeData(order);
    const erp = makeErp();
    const emit = makeEmit();
    const useCase = build(data, erp, emit);

    await expect(
      useCase.execute({
        identifier: '7001',
        body: { customerDniRuc: '72471355', reason: 'Cambio sin cambio' },
        user: actor,
      }),
    ).rejects.toThrow(/SAME_CUSTOMER_DOCUMENT/);

    // Resolvió la orden, pero NO consultó ni anuló nada en BSale.
    expect(data.orderJournal.findFirst).toHaveBeenCalledTimes(1);
    expect(erp.getDocumentVoidState).not.toHaveBeenCalled();
    expect(erp.voidDocument).not.toHaveBeenCalled();
    expect(data.$transaction).not.toHaveBeenCalled();
    expect(data.orderJournal.update).not.toHaveBeenCalled();
    expect(emit.execute).not.toHaveBeenCalled();
  });

  it('ORDER_NOT_FOUND: pedido inexistente → 404 sin escrituras', async () => {
    const data = makeData(null);
    const erp = makeErp();
    const emit = makeEmit();
    const useCase = build(data, erp, emit);

    await expect(
      useCase.execute({
        identifier: '7001',
        body: { customerDniRuc: '71234567', reason: REASON },
        user: actor,
      }),
    ).rejects.toThrow(/ORDER_NOT_FOUND/);

    expect(erp.voidDocument).not.toHaveBeenCalled();
    expect(data.$transaction).not.toHaveBeenCalled();
    expect(data.auditLog.create).not.toHaveBeenCalled();
    expect(emit.execute).not.toHaveBeenCalled();
  });
});
