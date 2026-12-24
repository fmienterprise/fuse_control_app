import {
  BSALE_DISPATCH_SYNC_COMPLETED,
  SyncBsaleDispatchesUseCase,
} from './sync-bsale-dispatches.use-case';
import { makeHarness, makeOrder, makeShipping } from './sync-bsale-dispatches.harness';
describe('SyncBsaleDispatchesUseCase (S11)', () => {
  it('backfills DC01 guide serial on an already dispatched order without changing its flow', async () => {
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DISPATCHED' },
      orders: [makeOrder({ shipping_guide_number: 'G-8001' })],
    });
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({ clientId: null, clientCode: null }),
    ]);

    await harness.useCase.execute();

    expect(harness.flows.get('order-1')).toBe('DISPATCHED');
    expect(harness.guides.get('order-1')).toBe('DC01-5125');
    // La recuperación por documento (T23/T24) vincula el serial sin tocar el
    // flujo y deja observación de trazabilidad en el pedido.
    expect(harness.observations.some((obs) => String(obs.text).includes('DC01-5125'))).toBe(true);
  });

  it('persists DC01 on fallback closure without duplicate audits on rerun', async () => {
    const harness = makeHarness();
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({ clientId: null, clientCode: null }),
    ]);

    expect((await harness.useCase.execute()).closed).toBe(1);
    expect((await harness.useCase.execute()).closed).toBe(0);

    expect(harness.guides.get('order-1')).toBe('DC01-5125');
    expect(harness.audits.filter(
      (row) => row.actionCode === BSALE_DISPATCH_SYNC_COMPLETED,
    )).toHaveLength(1);
  });

  it('rechaza vincular un despacho a nombre de otra persona aunque ítems y total coincidan', async () => {
    const harness = makeHarness({ finalFlows: { 'order-1': 'DISPATCHED' } });
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({ clientId: null, clientCode: '00000000', recipient: 'EDSON ARTURO BAZO ESTEBAN' }),
    ]);

    const result = await harness.useCase.execute();

    expect(result.recovered).toBe(0);
    expect(harness.guides.get('order-1')).toBeUndefined();
    expect(harness.audits.filter(
      (row) => row.actionCode === BSALE_DISPATCH_SYNC_COMPLETED,
    )).toHaveLength(0);
  });

  it('does not fall back when a client relation exists but code is unresolved', async () => {
    const harness = makeHarness();
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({ clientId: 77, clientCode: null }),
    ]);

    await harness.useCase.execute();

    expect(harness.flows.get('order-1')).toBe('PREPARED');
  });

  it('rejects adjacent two-decimal amount mismatches', async () => {
    const harness = makeHarness({
      orders: [makeOrder({ grossTotalPen: '100.01' })],
    });
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({ clientId: null, clientCode: null, guideTotalAmount: 100.02 }),
    ]);

    await harness.useCase.execute();

    expect(harness.flows.get('order-1')).toBe('PREPARED');
  });

  it('T21: backfills DC01 on doc-45 DISPATCHED order with courier guide, preserves guide number, and clears retry flag', async () => {
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DISPATCHED' },
      orders: [
        makeOrder({
          documentTypeId: 45,
          bsaleDocumentId: 18207,
          shipping_guide_number: '3299552',
          shipping_dispatch_serial: null,
          shipping_dispatch_retry: true,
        }),
      ],
    });
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({
        id: 11736,
        guideId: 8002,
        clientId: 77,
        clientCode: '72188944',
        recipient: 'CLIENTE FUSE',
        guideTotalAmount: null,
        guideSerial: 'DC01-5158',
        details: [{ variantId: 101, quantity: 2 }],
      }),
    ]);

    await harness.useCase.execute();

    expect(harness.flows.get('order-1')).toBe('DISPATCHED');
    expect(harness.guideNumbers.get('order-1')).toBe('3299552');
    expect(harness.guides.get('order-1')).toBe('DC01-5158');
    expect(harness.retryFlags.get('order-1')).toBe(false);
    expect(
      harness.audits.some(
        (row) =>
          row.actionCode === BSALE_DISPATCH_SYNC_COMPLETED &&
          row.targetRef === 'order-1' &&
          row.payloadDiff?.guideSerial === 'DC01-5158' &&
          row.payloadDiff?.flowUnchanged === true,
      ),
    ).toBe(true);
  });

  it('T22: retries pending failed BSale dispatch, persists DC01, clears shipping_dispatch_retry, and audits BSALE_SHIPPING_CREATED', async () => {
    const erp = {
      createDocumentShipping: jest.fn().mockResolvedValue({
        shippingId: 12055,
        guideNumber: 5163,
        guideSerial: 'DC01-5163',
      }),
    };
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DISPATCHED' },
      orders: [
        makeOrder({
          documentTypeId: 45,
          bsaleDocumentId: 18207,
          shipping_guide_number: '106612405',
          shipping_dispatch_serial: null,
          shipping_dispatch_retry: true,
        }),
      ],
      erp,
    });

    const result = await harness.useCase.execute();

    expect(erp.createDocumentShipping).toHaveBeenCalledWith(
      expect.objectContaining({
        bsaleDocumentId: 18207,
        observation: expect.stringContaining('106612405'),
      }),
    );
    expect(result.retried).toBe(1);
    expect(harness.guides.get('order-1')).toBe('DC01-5163');
    expect(harness.guideNumbers.get('order-1')).toBe('106612405');
    expect(harness.retryFlags.get('order-1')).toBe(false);
    expect(
      harness.audits.some(
        (row) =>
          row.actionCode === 'BSALE_SHIPPING_CREATED' &&
          row.targetRef === 'order-1' &&
          row.payloadDiff?.dispatchSerial === 'DC01-5163' &&
          row.payloadDiff?.retried === true,
      ),
    ).toBe(true);
    expect(harness.observations.some((obs) => obs.text.includes('DC01-5163'))).toBe(true);
  });

  it('T22: keeps shipping_dispatch_retry=true when BSale retry fails and continues with remaining orders', async () => {
    const erp = {
      createDocumentShipping: jest
        .fn()
        .mockRejectedValueOnce(new Error('Invalid quantity'))
        .mockResolvedValueOnce({
          shippingId: 12056,
          guideNumber: 5164,
          guideSerial: 'DC01-5164',
        }),
    };
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DISPATCHED', 'order-2': 'DISPATCHED' },
      orders: [
        makeOrder({
          id: 'order-1',
          orderNumber: '#1744',
          documentTypeId: 45,
          bsaleDocumentId: 18207,
          shipping_guide_number: '106612405',
          shipping_dispatch_serial: null,
          shipping_dispatch_retry: true,
        }),
        makeOrder({
          id: 'order-2',
          orderNumber: '#1745',
          documentTypeId: 50,
          bsaleDocumentId: 18208,
          shipping_guide_number: '46009998-26',
          shipping_dispatch_serial: null,
          shipping_dispatch_retry: true,
        }),
      ],
      erp,
    });

    const result = await harness.useCase.execute();

    expect(result.errors).toBe(1);
    expect(result.retried).toBe(1);
    expect(harness.retryFlags.get('order-1')).toBe(true);
    expect(harness.guides.get('order-1')).toBeUndefined();
    expect(harness.retryFlags.get('order-2')).toBe(false);
    expect(harness.guides.get('order-2')).toBe('DC01-5164');
    expect(
      harness.audits.some(
        (row) =>
          row.actionCode === 'BSALE_SHIPPING_FAILED' &&
          row.targetRef === 'order-1' &&
          row.payloadDiff?.dispatchRetry === true &&
          row.payloadDiff?.retried === true,
      ),
    ).toBe(true);
  });

  it('T22: does not call createDocumentShipping again if BSALE_SHIPPING_CREATED already exists for that document', async () => {
    const erp = {
      createDocumentShipping: jest.fn(),
    };
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DISPATCHED' },
      orders: [
        makeOrder({
          documentTypeId: 50,
          bsaleDocumentId: 9001,
          shipping_guide_number: '46009999-26',
          shipping_dispatch_serial: null,
          shipping_dispatch_retry: true,
        }),
      ],
      creationAudits: [
        {
          actionCode: 'BSALE_SHIPPING_CREATED',
          targetRef: 'order-1',
          payloadDiff: { bsaleDocumentId: 9001, shippingId: 7001 },
        },
      ],
      erp,
    });
    harness.reader.readByRelation.mockResolvedValue(
      makeShipping({ id: 7001, guideSerial: 'DC01-5199' }),
    );

    const result = await harness.useCase.execute();

    expect(erp.createDocumentShipping).not.toHaveBeenCalled();
    expect(result.retried).toBe(1);
    expect(harness.guides.get('order-1')).toBe('DC01-5199');
    expect(harness.retryFlags.get('order-1')).toBe(false);
  });

  it('T23: vincula el DC01 que ya existía en BSale desde la relación auditada, sin crear un despacho nuevo', async () => {
    const erp = { createDocumentShipping: jest.fn() };
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DISPATCHED' },
      orders: [
        makeOrder({
          documentTypeId: 50,
          bsaleDocumentId: 18201,
          shipping_guide_number: '3298974',
          shipping_dispatch_serial: null,
          shipping_dispatch_retry: false,
        }),
      ],
      creationAudits: [
        {
          actionCode: 'BSALE_SHIPPING_CREATED',
          targetRef: 'order-1',
          payloadDiff: { bsaleDocumentId: 18201, shippingId: 11843, guideNumber: 5179 },
        },
      ],
      erp,
    });
    harness.reader.readByRelation.mockResolvedValue(
      makeShipping({ id: 11843, guideId: 18346, guideNumber: '5179', guideSerial: 'DC01-5179' }),
    );

    const result = await harness.useCase.execute();

    expect(erp.createDocumentShipping).not.toHaveBeenCalled();
    expect(result.recovered).toBe(1);
    expect(harness.guides.get('order-1')).toBe('DC01-5179');
    expect(harness.retryFlags.get('order-1')).toBe(false);
    expect(
      harness.observations.some(
        (obs) => obs.orderId === 'order-1' && String(obs.text).includes('DC01-5179'),
      ),
    ).toBe(true);
  });

  it('T23: no vincula nada cuando el despacho BSale no coincide con las líneas físicas del pedido', async () => {
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DISPATCHED' },
      orders: [
        makeOrder({
          documentTypeId: 50,
          bsaleDocumentId: 18201,
          shipping_guide_number: '3298974',
          shipping_dispatch_serial: null,
        }),
      ],
      creationAudits: [
        {
          actionCode: 'BSALE_SHIPPING_CREATED',
          targetRef: 'order-1',
          payloadDiff: { bsaleDocumentId: 18201, shippingId: 11843 },
        },
      ],
    });
    harness.reader.readByRelation.mockResolvedValue(
      makeShipping({ id: 11843, guideSerial: 'DC01-5179', details: [{ variantId: 999, quantity: 1 }] }),
    );

    const result = await harness.useCase.execute();

    expect(result.recovered).toBe(0);
    expect(harness.guides.get('order-1')).toBeUndefined();
  });

  it('T23: no vincula nada cuando no existe una relación auditada creada por FUSE', async () => {
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DISPATCHED' },
      orders: [
        makeOrder({
          documentTypeId: 50,
          bsaleDocumentId: 18201,
          shipping_guide_number: '3298974',
          shipping_dispatch_serial: null,
        }),
      ],
    });

    const result = await harness.useCase.execute();

    expect(result.recovered).toBe(0);
    expect(harness.reader.readByRelation).not.toHaveBeenCalled();
    expect(harness.guides.get('order-1')).toBeUndefined();
  });

  it('T24: vincula el DC01 de un pedido entregado en tienda sin auditoría cuando ítems y total coinciden con un solo despacho', async () => {
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DELIVERED_STORE' },
      orders: [
        makeOrder({
          documentTypeId: 49,
          bsaleDocumentId: 18310,
          customerName: 'GEORGE ALBERT CCAPA CHAMBI',
          shipping_dispatch_serial: null,
        }),
      ],
    });
    harness.reader.readDocumentDispatchFacts.mockResolvedValue({
      details: [{ variantId: 1341, quantity: 1 }],
      totalAmount: 45,
    });
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({
        id: 11826,
        guideSerial: 'DC01-5166',
        guideTotalAmount: 45,
        recipient: 'GEORGE ALBERT CCAPA CHAMBI',
        details: [{ variantId: 1341, quantity: 1 }],
      }),
    ]);

    const result = await harness.useCase.execute();

    expect(result.recovered).toBe(1);
    expect(harness.guides.get('order-1')).toBe('DC01-5166');
    expect(harness.flows.get('order-1')).toBe('DELIVERED_STORE');
  });

  it('T24: desempata varios despachos con los mismos ítems y total solo por el destinatario', async () => {
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DELIVERED_STORE' },
      orders: [
        makeOrder({
          documentTypeId: 49,
          bsaleDocumentId: 18148,
          customerName: 'Felipe Guerra Egoavil',
          shipping_dispatch_serial: null,
        }),
      ],
    });
    harness.reader.readDocumentDispatchFacts.mockResolvedValue({
      details: [{ variantId: 1554, quantity: 1 }],
      totalAmount: 89.1,
    });
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({ id: 11572, guideSerial: 'DC01-5043', guideTotalAmount: 89.1, recipient: 'JUAN RODRIGO CHUCHON LUERA', details: [{ variantId: 1554, quantity: 1 }] }),
      makeShipping({ id: 11583, guideSerial: 'DC01-5054', guideTotalAmount: 89.1, recipient: 'YEISON RAFAEL MANDUJANO HUAYTA', details: [{ variantId: 1554, quantity: 1 }] }),
      makeShipping({ id: 11705, guideSerial: 'DC01-5138', guideTotalAmount: 89.1, recipient: 'FELIPE LUCIANO GUERRA EGOAVIL', details: [{ variantId: 1554, quantity: 1 }] }),
    ]);

    const result = await harness.useCase.execute();

    expect(result.recovered).toBe(1);
    expect(harness.guides.get('order-1')).toBe('DC01-5138');
  });

  it('T24: no vincula nada cuando ningún despacho coincide con el total del documento', async () => {
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DELIVERED_STORE' },
      orders: [
        makeOrder({
          documentTypeId: 51,
          bsaleDocumentId: 18210,
          customerName: 'JESUS DANIEL CAYANI CONTRERAS',
          shipping_dispatch_serial: null,
        }),
      ],
    });
    harness.reader.readDocumentDispatchFacts.mockResolvedValue({
      details: [{ variantId: 1498, quantity: 1 }],
      totalAmount: 0,
    });
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({ id: 11431, guideSerial: 'DC01-4971', guideTotalAmount: 125, recipient: 'FERNANDO GABRIEL BEGAZO HUARAYA', details: [{ variantId: 1498, quantity: 1 }] }),
      makeShipping({ id: 11643, guideSerial: 'DC01-5100', guideTotalAmount: 126.65, recipient: 'José David', details: [{ variantId: 1498, quantity: 1 }] }),
    ]);

    const result = await harness.useCase.execute();

    expect(result.recovered).toBe(0);
    expect(harness.guides.get('order-1')).toBeUndefined();
  });

  it('T25: acepta el destinatario con una letra de diferencia en el apellido (#1742)', async () => {
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DELIVERED_STORE' },
      orders: [
        makeOrder({
          documentTypeId: 49,
          bsaleDocumentId: 18196,
          customerName: 'Leonardo Pinilllos',
          shipping_dispatch_serial: null,
        }),
      ],
    });
    harness.reader.readDocumentDispatchFacts.mockResolvedValue({
      details: [
        { variantId: 1136, quantity: 1 },
        { variantId: 1342, quantity: 1 },
      ],
      totalAmount: 99.36,
    });
    harness.reader.listRecentActive.mockResolvedValue([
      makeShipping({
        id: 11732,
        guideSerial: 'DC01-5157',
        guideTotalAmount: 99.36,
        recipient: 'LEONARDO ALFREDO PINILLOS HUAMAN',
        details: [
          { variantId: 1136, quantity: 1 },
          { variantId: 1342, quantity: 1 },
        ],
      }),
    ]);

    const result = await harness.useCase.execute();

    expect(result.recovered).toBe(1);
    expect(harness.guides.get('order-1')).toBe('DC01-5157');
  });

  it('T22 dual-write (T4): el reintento de despacho espeja orders con el id del pedido', async () => {
    const erp = {
      createDocumentShipping: jest.fn().mockResolvedValue({
        shippingId: 12055,
        guideNumber: 5163,
        guideSerial: 'DC01-5163',
      }),
    };
    const harness = makeHarness({
      finalFlows: { 'order-1': 'DISPATCHED' },
      orders: [
        makeOrder({
          documentTypeId: 45,
          bsaleDocumentId: 18207,
          shipping_guide_number: '106612405',
          shipping_dispatch_serial: null,
          shipping_dispatch_retry: true,
        }),
      ],
      erp,
    });
    const dualWrite = {
      syncOrder: jest
        .fn()
        .mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'updated' }),
    };
    const useCase = new SyncBsaleDispatchesUseCase(
      harness.store as any,
      harness.reader as any,
      erp as any,
      dualWrite as any,
    );

    const result = await useCase.execute();

    expect(result.retried).toBe(1);
    expect(harness.guides.get('order-1')).toBe('DC01-5163');
    // El reintento escribe shipping_dispatch_serial/retry en orders_journal y
    // el espejo orders/order_shipments lo refleja en la misma ruta.
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith('order-1');
  });
});
