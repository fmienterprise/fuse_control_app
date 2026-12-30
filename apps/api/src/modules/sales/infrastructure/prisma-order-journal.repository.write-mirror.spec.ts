import { PrismaOrderJournalRepository } from './prisma-order-journal.repository';
import { applyUpdateToFixture } from '../../shipping/flow-actions/sales-flow-actions.harness';

/**
 * Fase 4/contract §4.2 — espejo tipado de las escrituras del repositorio
 * (G-06: split de `prisma-order-journal.repository.spec.ts`, que quedaba
 * sobre el umbral de 700 líneas). Mismas aserciones y MISMOS valores que el
 * bloque original: `orders` se CREA para toda orden nueva (backfill §4.2) y
 * lo escrito en el legado se replica al tipado con el valor persistido.
 */
/**
 * Fase 4 (T6) — espejo tipado de las escrituras del repositorio: `orders` se
 * CREA para toda orden nueva (backfill §4.2) y lo escrito en el legado se
 * replica al tipado con el MISMO valor (la fila se relee YA escrita).
 */
describe('PrismaOrderJournalRepository — espejo tipado Fase 4 (writeTypedState)', () => {
  const baseRow = (over: Record<string, any> = {}) => ({
    id: 'journal-typed-1', salesId: 'SHOPIFY-6190482190', orderNumber: '#1900',
    source: 'SHOPIFY', channel: 'WEB', state: 'RECEIVED', documentTypeId: 50,
    customerName: 'Cliente FUSE', customerDniRuc: '61137172', grossTotalPen: '173.44',
    paidAt: new Date('2026-11-20T10:05:00Z'), createdAt: new Date('2026-11-20T10:00:00Z'),
    updatedAt: new Date('2026-11-20T10:00:00Z'), shipping_dispatch_retry: false,
    fraud_hold: false, fraud_hold_reason: null, fraud_hold_by: null, fraud_hold_at: null,
    fraud_hold_released_by: null, fraud_hold_released_at: null, sales_channel: null,
    seller_name: null, customer_instagram: null, customer_address: null,
    customer_district: null, customer_province: null, customer_carrier_hint: null,
    delivery_mode: null, delivery_courier: null, delivery_choice_source: null,
    delivery_choice_conflict: false, delivery_address2_raw: null, ...over,
  });

  const makeDouble = (row: any) => ({
    row,
    orderJournal: { create: jest.fn().mockResolvedValue({ id: row.id, lines: [] }) },
    $executeRaw: jest.fn(async (strings: TemplateStringsArray, ...args: any[]) => {
      applyUpdateToFixture(strings.join('?'), args, row);
      return 1;
    }),
    $queryRaw: jest.fn(async () => [{ ...row }]),
    order: {
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockImplementation(async (args: any) => ({ id: 'typed-repo', ...args?.create })),
    },
    orderShipment: {
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockImplementation(async (args: any) => ({ ...args?.create })),
    },
  });

  it('createOrderWithLines crea la fila orders ausente con el mapa §4.2 (sin satélite si no hay logística)', async () => {
    const dbl = makeDouble(baseRow());
    const repo = new PrismaOrderJournalRepository(dbl as any);

    await repo.createOrderWithLines({
      shopifyOrderId: '6190482190', orderNumber: '#1900', salesId: 'SHOPIFY-6190482190',
      documentTypeId: 50, customerName: 'Cliente FUSE', grossTotalPen: '173.44',
      paidAt: new Date('2026-12-05T10:00:00.000Z'), lines: [],
    });

    expect(dbl.order.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { salesId: 'SHOPIFY-6190482190' },
        create: expect.objectContaining({ salesId: 'SHOPIFY-6190482190', orderNumber: '#1900', documentTypeId: 50 }),
      }),
    );
    expect(dbl.orderShipment.upsert).not.toHaveBeenCalled();
  });

  it('createOrderWithLines replica los datos de entrega (incl. choiceSource/address2Raw) al tipado', async () => {
    const row = baseRow({ delivery_mode: 'home_delivery', delivery_courier: 'olva',
      delivery_choice_source: 'web', delivery_address2_raw: 'Addr 2' });
    const dbl = makeDouble(row);
    const repo = new PrismaOrderJournalRepository(dbl as any);

    await repo.createOrderWithLines({
      shopifyOrderId: '6190482190', orderNumber: '#1900', salesId: 'SHOPIFY-6190482190',
      documentTypeId: 50, customerName: 'Cliente FUSE', grossTotalPen: '173.44',
      paidAt: new Date('2026-12-05T10:00:00.000Z'), deliveryMode: 'home_delivery',
      deliveryCourier: 'olva', deliveryChoiceSource: 'web', deliveryAddress2Raw: 'Addr 2',
      lines: [],
    });

    // Contract §4.2: delivery_* es dropeada — el legado no se escribe…
    expect(dbl.$executeRaw).not.toHaveBeenCalled();
    // …y el tipado recibe los MISMOS hechos.
    expect(dbl.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          deliveryMode: 'home_delivery',
          quote: expect.objectContaining({ courier: 'olva', choiceSource: 'web', choiceConflict: false }),
          destination: expect.objectContaining({ address2Raw: 'Addr 2' }),
          dispatchRetry: false,
        }),
      }),
    );
  });

  it('saveContactFields replica la dirección/distrito/hint COALESCE-resueltos al tipado', async () => {
    const dbl = makeDouble(baseRow({ id: 'journal-contact' }));
    const repo = new PrismaOrderJournalRepository(dbl as any);

    await repo.saveContactFields('journal-contact', {
      customerPhone: '987654321', customerAddress: 'Av. Los Rosales 123',
      customerDistrict: 'Los Olivos', customerCarrierHint: 'Olva Delivery',
    });

    expect(dbl.orderShipment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          destination: expect.objectContaining({ address: 'Av. Los Rosales 123', district: 'Los Olivos' }),
          quote: expect.objectContaining({ carrierHint: 'Olva Delivery' }),
        }),
      }),
    );
    expect(dbl.order.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { salesId: 'SHOPIFY-6190482190' } }),
    );
  });
});

/**
 * T51 (S1) — Espejo winner-only de TRANSICIONES DE ESTADO `orders_journal` →
 * `orders` (paridad §4.2). El diseño original (ed5699b) espejaba con
 * `syncOrder` tras ganar la carrera («state/errorCode del legado → orders»);
 * la Fase 4 (481d102) retiró el dual-write sin reemplazo tipado para
 * keep-list `state`/`errorCode` → toda transición posterior dejaba el
 * hueco vivo (producción: journal=COMPLETED vs orders=RECEIVED). Este
 * bloque reproduce la divergencia y la cierra reutilizando el mapa
 * compartido `mapLegacyRowToOrder`.
 */
describe('PrismaOrderJournalRepository — espejo de transiciones de estado a orders (T51)', () => {
  const stateRow = (overrides: Record<string, any> = {}) => ({
    id: 'journal-t51',
    salesId: 'SHOPIFY-19020707004516',
    orderNumber: '#1900',
    source: 'SHOPIFY',
    channel: 'WEB',
    state: 'COMPLETED',
    documentTypeId: 49,
    shippingServiceVariantId: 453,
    bsaleDocumentId: 18076,
    bsaleSerialNumber: 'TK07-1025',
    sellerId: 8,
    customerDniRuc: '61137172',
    customerName: 'Cliente FUSE',
    grossTotalPen: '173.44',
    errorCode: null,
    reviewContext: null,
    paidAt: new Date('2026-11-20T10:05:00Z'),
    shopifyCreatedAt: null,
    createdAt: new Date('2026-12-01T10:00:00Z'),
    updatedAt: new Date('2026-12-29T11:00:00Z'),
    ...overrides,
  });

  /** Doble fiel: CAS del journal + espejo tipado leído-escrito post-write. */
  const makeStateDouble = (
    journalRow: any,
    ordersRow: any,
    options: { casCount?: number } = {},
  ) => {
    const casCount = options.casCount ?? 1;
    return {
      orderJournal: {
        update: jest.fn(async (args: any) => {
          Object.assign(journalRow, args.data);
          return { ...journalRow };
        }),
        updateMany: jest.fn(async (args: any) => {
          const matches = Object.entries(args.where as Record<string, any>).every(
            ([key, value]) => journalRow[key] === value,
          );
          if (!matches || casCount !== 1) return { count: 0 };
          Object.assign(journalRow, args.data);
          return { count: 1 };
        }),
        findUnique: jest.fn(async () => ({ ...journalRow })),
      },
      order: {
        updateMany: jest.fn(async (args: any) => {
          if (args.where?.salesId !== ordersRow.salesId) return { count: 0 };
          Object.assign(ordersRow, args.data);
          return { count: 1 };
        }),
      },
    };
  };

  const voidSnapshot = (journalRow: any): any => ({
    orderId: journalRow.id,
    state: journalRow.state,
    errorCode: journalRow.errorCode ?? null,
    salesId: journalRow.salesId,
    bsaleDocumentId: journalRow.bsaleDocumentId,
    bsaleSerialNumber: journalRow.bsaleSerialNumber,
    documentTypeId: journalRow.documentTypeId,
  });

  it('reproduce la divergencia viva y la cierra: la anulación deja journal y orders iguales (state/errorCode)', async () => {
    const journalRow = stateRow();
    // Divergencia real de producción: el journal avanza, la fila tipada se
    // queda en el estado de creación (RECEIVED).
    const ordersRow = {
      salesId: journalRow.salesId,
      state: 'RECEIVED',
      errorCode: null,
      bsaleDocumentId: null,
      bsaleSerialNumber: null,
    };
    const dbl = makeStateDouble(journalRow, ordersRow);
    const repo = new PrismaOrderJournalRepository(dbl as any);

    const won = await repo.transitionToBsaleVoided(voidSnapshot(journalRow));

    expect(won).toBe(true);
    // RED observado: orders seguía en RECEIVED mientras journal quedaba
    // FAILED (la divergencia exacta reportada en producción).
    expect(ordersRow.state).toBe('FAILED');
    expect(ordersRow.errorCode).toBe('BSALE_VOIDED');
    expect(ordersRow.state).toBe(journalRow.state);
    expect(ordersRow.errorCode).toBe(journalRow.errorCode);
    expect(ordersRow.bsaleDocumentId).toBe(18076);
    expect(ordersRow.bsaleSerialNumber).toBe('TK07-1025');
  });

  it('el espejo es winner-only: una carrera perdida (count=0) no toca orders', async () => {
    const journalRow = stateRow();
    const ordersRow = {
      salesId: journalRow.salesId,
      state: 'RECEIVED',
      errorCode: null,
      bsaleDocumentId: null,
      bsaleSerialNumber: null,
    };
    const dbl = makeStateDouble(journalRow, ordersRow, { casCount: 0 });
    const repo = new PrismaOrderJournalRepository(dbl as any);

    const won = await repo.transitionToBsaleVoided(voidSnapshot(journalRow));

    expect(won).toBe(false);
    expect(dbl.order.updateMany).not.toHaveBeenCalled();
    expect(ordersRow.state).toBe('RECEIVED');
    expect(journalRow.state).toBe('COMPLETED');
  });

  it('refleja el identityPatch adjunto (bsaleDocumentId/serial) además del estado en la misma carrera ganada', async () => {
    const journalRow = stateRow({ bsaleDocumentId: null, bsaleSerialNumber: null });
    const ordersRow = {
      salesId: journalRow.salesId,
      state: 'COMPLETED',
      errorCode: null,
      bsaleDocumentId: null,
      bsaleSerialNumber: null,
    };
    const dbl = makeStateDouble(journalRow, ordersRow);
    const repo = new PrismaOrderJournalRepository(dbl as any);

    const won = await repo.transitionToBsaleVoided(voidSnapshot(journalRow), {
      bsaleDocumentId: 18076,
      bsaleSerialNumber: 'TK07-1025',
    });

    expect(won).toBe(true);
    expect(ordersRow.state).toBe('FAILED');
    expect(ordersRow.errorCode).toBe('BSALE_VOIDED');
    expect(ordersRow.bsaleDocumentId).toBe(18076);
    expect(ordersRow.bsaleSerialNumber).toBe('TK07-1025');
    expect(ordersRow.state).toBe(journalRow.state);
  });

  it('saveState replica state/errorCode a orders (la otra escritura central de estado)', async () => {
    const journalRow = stateRow();
    const ordersRow = {
      salesId: journalRow.salesId,
      state: 'COMPLETED',
      errorCode: null,
      bsaleDocumentId: 18076,
      bsaleSerialNumber: 'TK07-1025',
    };
    const dbl = makeStateDouble(journalRow, ordersRow);
    const repo = new PrismaOrderJournalRepository(dbl as any);

    await repo.saveState('journal-t51', 'FAILED' as any, { errorCode: 'BSALE_VOIDED' });

    expect(dbl.orderJournal.update).toHaveBeenCalledTimes(1);
    expect(ordersRow.state).toBe('FAILED');
    expect(ordersRow.errorCode).toBe('BSALE_VOIDED');
    expect(ordersRow.state).toBe(journalRow.state);
    expect(ordersRow.errorCode).toBe(journalRow.errorCode);
  });

  it('saveState replica también customerName y reviewContext parcheados (el write-set completo del método)', async () => {
    const journalRow = stateRow();
    const ordersRow = {
      salesId: journalRow.salesId,
      state: 'COMPLETED',
      errorCode: null,
      customerName: 'Cliente FUSE',
      reviewContext: null,
    };
    const dbl = makeStateDouble(journalRow, ordersRow);
    const repo = new PrismaOrderJournalRepository(dbl as any);

    await repo.saveState('journal-t51', 'RECONCILING' as any, {
      errorCode: 'EMISSION_FAILED',
      customerName: 'MARIA RIOS',
      reviewContext: { autoRetryAttempts: 1 },
    });

    expect(ordersRow.state).toBe('RECONCILING');
    expect(ordersRow.errorCode).toBe('EMISSION_FAILED');
    expect(ordersRow.customerName).toBe('MARIA RIOS');
    expect(ordersRow.reviewContext).toEqual({ autoRetryAttempts: 1 });
    expect(ordersRow.state).toBe(journalRow.state);
    expect(ordersRow.customerName).toBe(journalRow.customerName);
  });

  const assertStateMirror = async (
    run: (repo: PrismaOrderJournalRepository) => Promise<void>,
    expectedState: string,
    expectedError: string | null,
  ) => {
    const journalRow = stateRow();
    const ordersRow = {
      salesId: journalRow.salesId,
      state: 'RECEIVED',
      errorCode: null,
      bsaleDocumentId: null,
      bsaleSerialNumber: null,
    };
    const dbl = makeStateDouble(journalRow, ordersRow);
    const repo = new PrismaOrderJournalRepository(dbl as any);

    await run(repo);

    expect(ordersRow.state).toBe(expectedState);
    expect(ordersRow.errorCode).toBe(expectedError);
    expect(ordersRow.state).toBe(journalRow.state);
    expect(ordersRow.errorCode).toBe(journalRow.errorCode);
  };

  it('updateStateToCompleted replica su transición a orders', async () => {
    await assertStateMirror(
      (repo) => repo.updateStateToCompleted('journal-t51', 18076, 'TK07-1025'),
      'COMPLETED',
      null,
    );
  });

  it('updateStateToReviewRequired replica su transición a orders', async () => {
    await assertStateMirror(
      (repo) => repo.updateStateToReviewRequired('journal-t51', 'AMBIGUOUS_MATCH', { hint: 1 }),
      'REVIEW_REQUIRED',
      'AMBIGUOUS_MATCH',
    );
  });

  it('updateStateToValidated replica su transición a orders', async () => {
    await assertStateMirror(
      (repo) => repo.updateStateToValidated('journal-t51', true),
      'VALIDATED',
      'ABSENCE_VERIFIED_READY_TO_RETRY',
    );
  });

  /**
   * T60 (S1) — paridad residual reportada por la unidad void-delta:
   * `reclassifyDeliveryModality` escribía `documentTypeId` /
   * `shippingServiceVariantId` (campos con paridad §4.2) SOLO en el journal
   * y no los espejaba a `orders`, dejando la modalidad operativa divergida
   * (journal=51 vs orders=50) hasta el siguiente backfill.
   */
  it('reclassifyDeliveryModality replica documentTypeId/shippingServiceVariantId a orders (paridad §4.2)', async () => {
    const journalRow = stateRow({ documentTypeId: 49, shippingServiceVariantId: 453 });
    const ordersRow = {
      salesId: journalRow.salesId,
      state: 'COMPLETED',
      errorCode: null,
      documentTypeId: 50,
      shippingServiceVariantId: null,
    };
    const dbl = makeStateDouble(journalRow, ordersRow);
    const repo = new PrismaOrderJournalRepository(dbl as any);

    await repo.reclassifyDeliveryModality('journal-t51', {
      documentTypeId: 51,
      shippingServiceVariantId: 777,
    });

    expect(dbl.orderJournal.update).toHaveBeenCalledTimes(1);
    // RED observado: el journal cambiaba de modalidad y orders seguía en 50/null.
    expect(ordersRow.documentTypeId).toBe(51);
    expect(ordersRow.shippingServiceVariantId).toBe(777);
    expect(ordersRow.documentTypeId).toBe(journalRow.documentTypeId);
    expect(ordersRow.shippingServiceVariantId).toBe(journalRow.shippingServiceVariantId);
  });

  it('reclassifyDeliveryModality degrada sin superficie tipada (patrón writeTypedState): solo escribe el legado', async () => {
    const update = jest.fn().mockResolvedValue({ id: 'journal-legacy' });
    const repo = new PrismaOrderJournalRepository({ orderJournal: { update } } as any);

    await expect(
      repo.reclassifyDeliveryModality('journal-legacy', {
        documentTypeId: 51,
        shippingServiceVariantId: null,
      }),
    ).resolves.toBeUndefined();
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('degrada sin superficie tipada (patrón writeTypedState): dobles sin modelo orders escriben el legado sin romper', async () => {
    const update = jest.fn().mockResolvedValue({ id: 'journal-legacy' });
    const repo = new PrismaOrderJournalRepository({ orderJournal: { update } } as any);

    await expect(
      repo.saveState('journal-legacy', 'FAILED' as any, { errorCode: 'BSALE_VOIDED' }),
    ).resolves.toBeUndefined();
    expect(update).toHaveBeenCalledTimes(1);

    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const legacyRepo = new PrismaOrderJournalRepository({
      orderJournal: { updateMany },
    } as any);
    await expect(
      legacyRepo.transitionToBsaleVoided({
        orderId: 'journal-legacy',
        state: 'COMPLETED',
      } as any),
    ).resolves.toBe(true);
    expect(updateMany).toHaveBeenCalledTimes(1);
  });
});
