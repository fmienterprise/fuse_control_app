import { UpdateSalesCustomerAndEmitUseCase } from './update-customer-and-emit.use-case';

/**
 * T54 (S1) — regresión de uso para `POST /sales/orders/:id/update-customer-and-emit`
 * (S5: completar/corregir cliente + disparar emisión en BSale).
 *
 * Fija el comportamiento REAL del caso de uso sobre puertos mockeados:
 * validación antes de tocar la orden, escritura del cliente con
 * `manualCustomerVerified`, UNA sola invocación de emisión y el guard
 * `ORDER_ALREADY_EMITTED` como única defensa contra doble emisión (el caso
 * de uso NO deduplica llamadas mientras la orden siga sin comprobante).
 */
const ORDER_ID = 'ord-uuid-1750';

const makeOrder = (over: Record<string, any> = {}) => ({
  id: ORDER_ID,
  shopifyOrderId: '6190999999',
  orderNumber: '#1750',
  customerDniRuc: '00000000',
  customerName: '1234',
  state: 'REVIEW_REQUIRED',
  errorCode: 'CLIENT_DNI_UNVERIFIED',
  bsaleDocumentId: null,
  reviewContext: null,
  ...over,
});

const makeData = (order: any) => ({
  orderJournal: {
    findFirst: jest.fn().mockResolvedValue(order),
    update: jest.fn().mockImplementation(async (args: any) => ({ ...order, ...args?.data })),
  },
  auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-s5' }) },
});

const makeEmit = () => ({
  execute: jest.fn().mockResolvedValue({
    processed: 1,
    emitted: 1,
    results: [
      {
        orderId: ORDER_ID,
        orderNumber: '#1750',
        outcome: 'EMITTED',
        bsaleDocumentId: 18500,
        bsaleSerialNumber: 'TK08-1100',
      },
    ],
  }),
});

const build = (data: any, emit: any) =>
  new UpdateSalesCustomerAndEmitUseCase(data as any, emit as any);

const actor = {
  id: 'u-ops-1',
  email: 'naya@fuse.pe',
  fullName: 'Naya',
  role: 'Op',
} as any;

/**
 * T55 (S1) — doble con estado COMPARTIDO journal↔orders para la paridad de
 * estados: ambas filas parten iguales (REVIEW_REQUIRED) y el espejo debe
 * mantenerlas iguales tras la verificación manual del cliente.
 */
const makeParityData = (order: any) => {
  const data: any = makeData(order);
  const journalRow = { ...order };
  const ordersRow: any = {
    id: 'typed-parity-uce',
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
    updateMany: jest.fn(async (args: any) => {
      if (args?.where?.salesId !== ordersRow.salesId) return { count: 0 };
      Object.assign(ordersRow, args.data);
      return { count: 1 };
    }),
  };
  return { data, journalRow, ordersRow };
};

describe('UpdateSalesCustomerAndEmitUseCase — cliente verificado + emisión (S5)', () => {
  it('T55 (S1): la transición a VALIDATED queda espejada en orders (paridad journal↔orders)', async () => {
    const order = makeOrder({ salesId: 'SHOPIFY-6190999999' });
    const { data, journalRow, ordersRow } = makeParityData(order);
    const emit = makeEmit();
    const useCase = build(data, emit);

    await useCase.execute({
      id: ORDER_ID,
      body: { customerDniRuc: '72849102', customerName: 'Mateo Quispe Vargas' },
      user: actor,
      ip: '10.0.0.5',
    });

    // El journal SÍ ejecutó la transición…
    expect(journalRow.state).toBe('VALIDATED');
    expect(journalRow.errorCode).toBe(null);
    // …y el tipado debe quedar IGUAL. RED previo: `orders` seguía en
    // REVIEW_REQUIRED/CLIENT_DNI_UNVERIFIED (la divergencia viva de producción).
    expect(ordersRow.state).toBe('VALIDATED');
    expect(ordersRow.errorCode).toBe(journalRow.errorCode);
    expect(ordersRow.state).toBe(journalRow.state);
    expect(data.order.updateMany).toHaveBeenCalledTimes(1);
    expect(data.order.updateMany).toHaveBeenCalledWith({
      where: { salesId: 'SHOPIFY-6190999999' },
      data: expect.objectContaining({ state: 'VALIDATED', errorCode: null }),
    });
  });

  it('escribe los campos del cliente en VALIDATED, audita y dispara la emisión UNA vez', async () => {
    const order = makeOrder();
    const data = makeData(order);
    const emit = makeEmit();
    const useCase = build(data, emit);

    const res: any = await useCase.execute({
      id: ORDER_ID,
      body: { customerDniRuc: '72849102', customerName: 'Mateo Quispe Vargas' },
      user: actor,
      ip: '10.0.0.5',
    });

    expect(data.orderJournal.findFirst).toHaveBeenCalledWith({
      where: {
        OR: [{ id: ORDER_ID }, { shopifyOrderId: ORDER_ID }],
      },
    });
    expect(data.orderJournal.update).toHaveBeenCalledTimes(1);
    expect(data.orderJournal.update).toHaveBeenCalledWith({
      where: { id: ORDER_ID },
      data: expect.objectContaining({
        customerDniRuc: '72849102',
        customerDocumentType: 'DNI',
        customerDocumentNumber: '72849102',
        customerName: 'Mateo Quispe Vargas',
        state: 'VALIDATED',
        errorCode: null,
      }),
    });
    // reviewContext exacto: solo el hecho de verificación manual (sin
    // claves heredadas de otro contexto).
    expect(data.orderJournal.update.mock.calls[0][0].data.reviewContext).toEqual({
      manualCustomerVerified: true,
      updatedBy: 'Naya',
      updatedAt: expect.any(String),
    });

    expect(data.auditLog.create).toHaveBeenCalledTimes(1);
    expect(data.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'u-ops-1',
        actorRole: 'Op',
        actionCode: 'CUSTOMER_DATA_UPDATED_FOR_EMISSION',
        targetRef: ORDER_ID,
        payloadDiff: expect.objectContaining({
          orderNumber: '#1750',
          previousDniRuc: '00000000',
          customerDniRuc: '72849102',
          previousName: '1234',
          customerName: 'Mateo Quispe Vargas',
          updatedBy: 'Naya',
        }),
        ipAddress: '10.0.0.5',
      }),
    });

    expect(emit.execute).toHaveBeenCalledTimes(1);
    expect(emit.execute).toHaveBeenCalledWith({
      userId: 'u-ops-1',
      actorRole: 'Op',
      ipAddress: '10.0.0.5',
      manual: true,
    });

    expect(res.order.customerDniRuc).toBe('72849102');
    expect(res.order.state).toBe('VALIDATED');
    expect(res.orderOutcome).toEqual({
      orderId: ORDER_ID,
      orderNumber: '#1750',
      outcome: 'EMITTED',
      bsaleDocumentId: 18500,
      bsaleSerialNumber: 'TK08-1100',
    });
  });

  it('validación: documento inválido y nombre inválido rechazan SIN resolver la orden ni emitir', async () => {
    const order = makeOrder();
    const data = makeData(order);
    const emit = makeEmit();
    const useCase = build(data, emit);

    // DNI todo-ceros → inválido (validación ANTES del lookup).
    await expect(
      useCase.execute({
        id: ORDER_ID,
        body: { customerDniRuc: '00000000', customerName: 'Juan Perez' },
        user: actor,
      }),
    ).rejects.toThrow(/CLIENT_DNI_INVALID/);

    // Nombre solo-dígitos → inválido.
    await expect(
      useCase.execute({
        id: ORDER_ID,
        body: { customerDniRuc: '72849102', customerName: '12345' },
        user: actor,
      }),
    ).rejects.toThrow(/CLIENT_NAME_MISSING/);

    expect(data.orderJournal.findFirst).not.toHaveBeenCalled();
    expect(data.orderJournal.update).not.toHaveBeenCalled();
    expect(data.auditLog.create).not.toHaveBeenCalled();
    expect(emit.execute).not.toHaveBeenCalled();
  });

  it('ORDER_NOT_FOUND: pedido inexistente → 404 sin escrituras ni emisión', async () => {
    const data = makeData(null);
    const emit = makeEmit();
    const useCase = build(data, emit);

    await expect(
      useCase.execute({
        id: 'ord-que-no-existe',
        body: { customerDniRuc: '72849102', customerName: 'Juan Perez' },
        user: actor,
      }),
    ).rejects.toThrow(/ORDER_NOT_FOUND/);

    expect(data.orderJournal.update).not.toHaveBeenCalled();
    expect(data.auditLog.create).not.toHaveBeenCalled();
    expect(emit.execute).not.toHaveBeenCalled();
  });

  it('ORDER_ALREADY_EMITTED: con comprobante BSale no se reescribe el cliente ni se vuelve a emitir', async () => {
    const order = makeOrder({ bsaleDocumentId: 18100, orderNumber: '#1751' });
    const data = makeData(order);
    const emit = makeEmit();
    const useCase = build(data, emit);

    await expect(
      useCase.execute({
        id: ORDER_ID,
        body: { customerDniRuc: '72849102', customerName: 'Juan Perez' },
        user: actor,
      }),
    ).rejects.toThrow(/ORDER_ALREADY_EMITTED/);

    expect(data.orderJournal.update).not.toHaveBeenCalled();
    expect(data.auditLog.create).not.toHaveBeenCalled();
    expect(emit.execute).not.toHaveBeenCalled();
  });

  it('comportamiento real en llamadas repetidas: sin dedupe mientras no haya comprobante; el guard ORDER_ALREADY_EMITTED corta la segunda tras emitir', async () => {
    const order = makeOrder();
    const data = makeData(order);
    const emit = makeEmit();
    const useCase = build(data, emit);
    const body = { customerDniRuc: '72849102', customerName: 'Juan Perez' };

    // 1ª llamada: escribe + emite.
    await useCase.execute({ id: ORDER_ID, body, user: actor });
    // 2ª llamada con la orden todavía SIN comprobante (emisión no aplicada):
    // el caso de uso NO deduplica — vuelve a escribir y a disparar la cola.
    await useCase.execute({ id: ORDER_ID, body, user: actor });

    expect(data.orderJournal.update).toHaveBeenCalledTimes(2);
    expect(emit.execute).toHaveBeenCalledTimes(2);

    // La emisión real deja el comprobante en la orden: la siguiente llamada
    // es rechazada por el guard de estado (NO por dedupe de llamada) y la
    // emisión no se dispara una tercera vez.
    order.bsaleDocumentId = 18500;
    await expect(
      useCase.execute({ id: ORDER_ID, body, user: actor }),
    ).rejects.toThrow(/ORDER_ALREADY_EMITTED/);

    expect(data.orderJournal.update).toHaveBeenCalledTimes(2);
    expect(emit.execute).toHaveBeenCalledTimes(2);
  });
});
