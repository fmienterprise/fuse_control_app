import { SalesController } from './sales.controller';
import { OrderState, UserRole } from '@fuse/shared-types';
import { INTERCEPTORS_METADATA } from '@nestjs/common/constants';
import { lastValueFrom, of } from 'rxjs';
import { BsaleErpAdapter } from '../../../shared/adapters/bsale/bsale-erp.adapter';
import { DefaultBsaleHttpClient } from '../../../shared/adapters/bsale/bsale-http.client';
import { SalesOrderLookupService } from '../application/use-cases/sales-queries/sales-order-lookup.service';
import { BsaleVoidGuardService } from '../application/use-cases/sales-queries/bsale-void-guard.service';
import { GetSalesOrdersUseCase } from '../application/use-cases/sales-queries/get-orders.query';
import { GetSalesReviewQueueUseCase } from '../application/use-cases/sales-queries/get-review-queue.query';
import { GetSalesReviewQueueCountUseCase } from '../application/use-cases/sales-queries/get-review-queue-count.query';
import { GetSalesOrderDetailUseCase } from '../application/use-cases/sales-queries/get-order-detail.query';
import { BsaleDocumentReadsUseCase } from '../application/use-cases/sales-queries/bsale-document-queries.use-case';
import { ResolveSalesReviewUseCase } from '../application/use-cases/sales-queries/resolve-review.use-case';
import { ReissueSalesOrderUseCase } from '../application/use-cases/sales-queries/reissue-after-void.use-case';
import { ConvertSalesOrderToShippingUseCase } from '../application/use-cases/sales-queries/convert-to-shipping.use-case';
import { ConvertSalesOrderToPickupUseCase } from '../application/use-cases/sales-queries/convert-to-pickup.use-case';
import { UpdateSalesCustomerAndEmitUseCase } from '../application/use-cases/sales-queries/update-customer-and-emit.use-case';
import { ChangeSalesCustomerDocumentUseCase } from '../application/use-cases/sales-queries/change-customer-document.use-case';
import { UpdateSalesCustomerUseCase } from '../application/use-cases/sales-queries/update-customer.use-case';

/**
 * G-04/G-05 — Construye el controlador con la MISMA forma de dependencias
 * histórica de este spec: el primer argumento es el doble con forma
 * Prisma (hoy el puerto de datos `SalesDataPort`) y el resto son los
 * dobles de reconciliación / poller / emisión / ERP. Cada caso de uso se
 * arma a mano con esos dobles, de modo que los asserts de comportamiento
 * (llamadas al ORM, orden de invocación, JSON de respuesta) quedan
 * idénticos a los del controlador con Prisma embebido.
 */
function buildController(
  prisma: any,
  reconcile: any = {},
  poller: any = {},
  emit: any = {},
  erp?: any,
  bsalePolling?: any,
): SalesController {
  const data = prisma as any;
  const bsaleErp = erp ?? new BsaleErpAdapter(new DefaultBsaleHttpClient());
  const lookup = new SalesOrderLookupService(data);
  const voidGuard = new BsaleVoidGuardService(data, bsaleErp);
  const shippingVariants = {
    resolveShippingVariantId: (zone: 'lima' | 'provincia'): number =>
      zone === 'provincia'
        ? Number(process.env.BSALE_SHIPPING_VARIANT_PROV || 454)
        : Number(process.env.BSALE_SHIPPING_VARIANT_LIMA || 453),
  };
  return new SalesController(
    new GetSalesOrdersUseCase(data),
    new GetSalesReviewQueueUseCase(data),
    new GetSalesOrderDetailUseCase(data, lookup),
    new BsaleDocumentReadsUseCase(data, bsaleErp),
    new ResolveSalesReviewUseCase(data, lookup, bsaleErp, emit),
    new ReissueSalesOrderUseCase(data, voidGuard, emit),
    new ConvertSalesOrderToShippingUseCase(data, lookup, voidGuard, shippingVariants),
    new ConvertSalesOrderToPickupUseCase(data, lookup, voidGuard),
    new UpdateSalesCustomerAndEmitUseCase(data, emit),
    new ChangeSalesCustomerDocumentUseCase(data, lookup, voidGuard, emit),
    new UpdateSalesCustomerUseCase(data, lookup),
    reconcile,
    poller,
    emit,
    bsalePolling,
    new GetSalesReviewQueueCountUseCase(data),
  );
}

/**
 * Doble de `$transaction` con AMBAS formas del puerto (T46): arreglo de
 * operaciones (la forma histórica que estos dobles ya emulaban) y callback
 * con handle de transacción (convert atómico: estado + espejo + auditoría).
 * El callback recibe un handle cuyas tiendas son los MISMOS jest.fn —
 * aserciones existentes siguen observando cada llamada — y
 * `orderJournal.update` devuelve la fila fusionada, emulando lo que el ORM
 * haría dentro de la transacción. Recibe un PROVEEDOR del doble (el objeto
 * `prisma` aún no existe dentro de su propio literal).
 */
function makeTransactionDouble(prismaRef: () => any, order: any) {
  const mapOp = (op: any) => (op?.__op === 'journal_update' ? { ...order, ...op.data } : op);
  return jest.fn(async (arg: any) => {
    const prisma = prismaRef();
    if (typeof arg !== 'function') return (arg as any[]).map(mapOp);
    const tx = { ...prisma };
    const baseUpdate = prisma.orderJournal?.update;
    if (typeof baseUpdate === 'function') {
      tx.orderJournal = {
        ...prisma.orderJournal,
        update: (args: any) => {
          const res = baseUpdate(args);
          return res?.__op === 'journal_update' ? mapOp(res) : res;
        },
      };
    }
    return arg(tx);
  });
}

/**
 * T17 (desviación 2 de la demo T16) — GET /api/sales/orders debe fusionar
 * las columnas de flujo AÑADIDAS con SQL plano, incluida
 * `shipping_security_code` (el PIN real de la courier).
 *
 * La tarjeta «Guía · PIN de recojo» de /sales/view se alimenta SOLO de este
 * endpoint: si el PIN no viaja aquí, la vista no puede mostrar un dato real
 * que sí está persistido (y nunca debe inventarlo en su lugar).
 */
describe('SalesController.getOrders — fusión de columnas de flujo (T15/T17)', () => {
  const orderRow = {
    id: 'uuid-1727',
    orderNumber: '#1727',
    state: 'COMPLETED',
    lines: [],
    salesId: 'SHOPIFY-1727',
  };

  /**
   * Fase 3 (T5): doble del modelo tipado `orders` + `order_shipments` con la
   * MISMA data que el fixture legado anterior, más la lectura mínima del
   * legado que conserva el par social §2.1 y branch.found §4.1.
   */
  const makePrisma = (typedOrders: any[], legacySocialRows: any[] = []) => {
    const prisma: any = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue([orderRow]),
        count: jest.fn().mockResolvedValue(1),
      },
      order: {
        findMany: jest.fn().mockResolvedValue(typedOrders),
      },
      $queryRaw: jest.fn().mockResolvedValue(legacySocialRows),
    };
    return prisma;
  };

  const build = (prisma: any) =>
    buildController(prisma, {} as any, {} as any, {} as any);

  it('fusiona shipping_guide_number y shipping_security_code (guía y PIN reales)', async () => {
    const prisma = makePrisma(
      [
        {
          salesId: 'SHOPIFY-1727',
          isFraudHeld: true,
          fraudHoldMeta: {
            reason: 'Contracargo confirmado',
            heldBy: null,
            heldAt: null,
            releasedBy: null,
            releasedAt: null,
          },
          customerPhone: '987654321',
          salesChannel: 'WhatsApp',
          // §2.1: el par social se consolida en UN campo tipado (el overlay
          // legado seller_name/customer_instagram se retiró en la Fase 4).
          customerSocialHandle: 'samir',
          shipment: {
            flowState: 'DISPATCHED',
            deliveryMode: null,
            carrier: 'olva',
            guideNumber: '46003610-26',
            courierVerificationCode: '4821',
            pickupPin: '9042',
            dispatchSerial: 'DC01-5158',
            dispatchRetry: null,
            preparedBy: 'María Quispe',
            preparedAt: new Date('2026-11-22T05:00:00Z'),
            destination: {
              address: 'Urbanización Manzanilla Block F9, Cercado de Lima, Lima',
              district: 'Cercado de Lima',
              province: 'Lima',
            },
            quote: { bulto: 'caja_xs', zona: 'lima', tariffPen: 'S/ 13.00 – 16.00' },
          },
        },
      ],
      [
        {
          id: 'uuid-1727',
          seller_name: 'samir',
          customer_instagram: null,
          delivery_branch_found: null,
        },
      ],
    );

    const res = await build(prisma).getOrders();

    expect(res.items).toHaveLength(1);
    expect(res.items[0].shippingGuideNumber).toBe('46003610-26');
    expect(res.items[0].shippingDispatchSerial).toBe('DC01-5158');
    expect(res.items[0].shippingSecurityCode).toBe('4821');
    expect((res.items[0] as any).shippingShalomClave).toBe('9042');
    expect((res.items[0] as any).shalomClave).toBe('9042');
    expect(res.items[0].shippingCarrier).toBe('olva');
    expect(res.items[0].shippingFlowState).toBe('DISPATCHED');
    expect(res.items[0].responsibleName).toBe('María Quispe');
    expect(res.items[0].fraudHold).toBe(true);
    expect(res.items[0].fraudHoldReason).toBe('Contracargo confirmado');
    expect(res.items[0].customerAddress).toBe(
      'Urbanización Manzanilla Block F9, Cercado de Lima, Lima',
    );
    expect(res.items[0].customerPhone).toBe('987654321');
    expect(res.items[0].customerDistrict).toBe('Cercado de Lima');
    expect(res.items[0].customerProvince).toBe('Lima');
    expect((res.items[0] as any).salesChannel).toBe('WhatsApp');
    expect((res.items[0] as any).sellerName).toBe('samir');
  });

  it('sin columnas de flujo (base vieja) responde con guía/PIN en null y fraudHold en false, nunca inventados', async () => {
    const prisma = makePrisma([]);

    const res = await build(prisma).getOrders();

    expect(res.items[0].shippingGuideNumber).toBeNull();
    expect(res.items[0].shippingDispatchSerial).toBeNull();
    expect(res.items[0].shippingSecurityCode).toBeNull();
    expect((res.items[0] as any).shippingShalomClave).toBeNull();
    expect((res.items[0] as any).shalomClave).toBeNull();
    expect(res.items[0].fraudHold).toBe(false);
    expect(res.items[0].fraudHoldReason).toBeNull();
  });
});

/**
 * HU-004 — Espejo de observaciones: el único campo observable del espejo en
 * BSale son los atributos dinámicos (`GET /documents/:id/attributes.json`);
 * las observaciones del documento no se exponen en el GET del documento.
 */
describe('SalesController.getBsaleDocument — atributos dinámicos (espejo)', () => {
  const build = () => buildController({} as any, {} as any, {} as any, {} as any);
  const DOC = { id: 65930, number: 428, serialNumber: 'B128-428', totalAmount: 84.15 };

  afterEach(() => jest.restoreAllMocks());

  it('expone los atributos del documento (campo donde se verifica el espejo)', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async (url: any) => {
      if (String(url).endsWith('/attributes.json')) {
        return {
          ok: true,
          json: async () => ({
            items: [{ id: 12, name: 'OBSERVACION_FUSE', value: 'Observación de prueba — espejo BSale' }],
            count: 1,
          }),
        } as any;
      }
      return { ok: true, json: async () => DOC } as any;
    });

    const res = await build().getBsaleDocument('65930');

    expect(res.attributes).toEqual([
      { id: 12, name: 'OBSERVACION_FUSE', value: 'Observación de prueba — espejo BSale' },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('si la lectura de atributos falla, el comprobante sigue respondiendo (mejor esfuerzo)', async () => {
    jest.spyOn(global, 'fetch').mockImplementation(async (url: any) => {
      if (String(url).endsWith('/attributes.json')) throw new Error('red caída');
      return { ok: true, json: async () => DOC } as any;
    });

    const res = await build().getBsaleDocument('65930');

    expect(res.id).toBe(65930);
    expect(res.attributes).toEqual([]);
  });

  it('devuelve el correlativo REAL de BSale (serialNumber), nunca el ID interno', async () => {
    jest.spyOn(global, 'fetch').mockImplementation(async (url: any) => {
      if (String(url).endsWith('/attributes.json')) {
        return { ok: true, json: async () => ({ items: [], count: 0 }) } as any;
      }
      return { ok: true, json: async () => DOC } as any;
    });

    const res = await build().getBsaleDocument('65930');

    expect(res.serialNumber).toBe('B128-428');
    expect(res.number).toBe(428);
  });

  it('sin serialNumber devuelve null (la UI muestra «Comprobante sin correlativo»)', async () => {
    jest.spyOn(global, 'fetch').mockImplementation(async (url: any) => {
      if (String(url).endsWith('/attributes.json')) {
        return { ok: true, json: async () => ({ items: [], count: 0 }) } as any;
      }
      return { ok: true, json: async () => ({ id: 65930, number: 428 }) } as any;
    });

    const res = await build().getBsaleDocument('65930');

    expect(res.serialNumber).toBeNull();
    expect(String(res.serialNumber)).not.toMatch(/Doc\s*#/i);
  });
});

/**
 * T24 — Espejo de observaciones al cliente: `GET /api/sales/clients/:code`
 * es la superficie de LECTURA del espejo post-emisión (el `note` del cliente
 * BSale es donde queda la traza cuando el documento ya emitido no es
 * editable). Solo lectura, devuelve el cliente verbatim de BSale.
 */
describe('SalesController.getBsaleClient — lectura verbatim del cliente (espejo T24)', () => {
  const build = () => buildController({} as any, {} as any, {} as any, {} as any);
  const CLIENT = {
    id: 9012,
    code: '72188944',
    firstName: 'George',
    lastName: 'Ccapa Chambi',
    note: '[FUSE 23/11/2026] Observación de prueba T24',
    state: 0,
  };

  afterEach(() => jest.restoreAllMocks());

  it('resuelve por código EXACTO y devuelve el cliente de BSale tal cual (verbatim)', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async (url: any) => {
      if (String(url).includes('/clients.json?code=')) {
        return {
          ok: true,
          json: async () => ({
            items: [
              { id: 9013, code: '721889440' },
              { id: 9012, code: '72188944' },
            ],
          }),
        } as any;
      }
      return { ok: true, json: async () => CLIENT } as any;
    });

    const res = await build().getBsaleClient('72188944');

    expect(res).toEqual(CLIENT);
    expect(String(fetchMock.mock.calls[1][0])).toContain('/clients/9012.json');
  });

  it('si BSale no tiene el código responde un error honesto (nunca un cliente inventado)', async () => {
    jest.spyOn(global, 'fetch').mockImplementation(async () =>
      ({ ok: true, json: async () => ({ items: [] }) }) as any,
    );

    const res = await build().getBsaleClient('00000000');

    expect(res).toEqual({ error: 'CLIENT_NOT_FOUND', code: '00000000' });
  });
});

describe('SalesController — cambio de prenda y re-emisión tras anulación en BSale', () => {
  const actor = { id: 'u-1', email: 'farid@fmienterprise.com', fullName: 'Farid', role: 'Sa' } as any;

  function makeController(
    order: any,
    mappings: any[] = [],
    deps: { emitUseCase?: any; bsaleErp?: any } = {},
  ) {
    const prisma: any = {
      orderJournal: {
        findUnique: jest.fn().mockResolvedValue(order),
        findFirst: jest.fn().mockResolvedValue(order),
        update: jest.fn((args) => ({ __op: 'journal_update', ...args })),
      },
      variantMapping: {
        findMany: jest.fn().mockResolvedValue(mappings),
      },
      orderLine: {
        update: jest.fn((args) => ({ __op: 'line_update', ...args })),
      },
      orderObservation: {
        create: jest.fn((args) => ({ __op: 'obs_create', ...args })),
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({ id: 'audit-1' }),
      },
      $transaction: makeTransactionDouble(() => prisma, order),
    };
    const emitUseCase = deps.emitUseCase ?? {
      execute: jest.fn().mockResolvedValue({ processed: 0, results: [] }),
    };
    const bsaleErp = deps.bsaleErp ?? {
      readDocumentWithAttributes: jest.fn(async (documentId: number) => ({
        document: { id: documentId, state: 1 },
        rawAttributes: [],
      })),
      emitSalesDocument: jest.fn(),
    };
    const controller = buildController(
      prisma,
      {} as any,
      {} as any,
      emitUseCase,
      bsaleErp,
    );
    return { controller, prisma, emitUseCase, bsaleErp };
  }

  it('replace_variant actualiza la línea y crea automáticamente la observación para BSale', async () => {
    const order = {
      id: 'ord-1746',
      shopifyOrderId: '19061292925026',
      orderNumber: '#1746',
      salesId: 'SHOPIFY-19061292925026',
      bsaleDocumentId: null,
      lines: [{ id: 'line-1', shopifyVariantId: '67917257637988', bsaleVariantId: 0 }],
    };
    const { controller, prisma } = makeController(order, [
      {
        shopifyVariantId: '67917270876260',
        bsaleVariantId: 1556,
        productName: 'LONG SLEEVE ANGELUS',
        size: 'M',
        imageUrl: null,
      },
    ]);

    await controller.resolveReview(
      '19061292925026',
      {
        resolution: 'replace_variant',
        note: 'Cliente aceptó cambio por falta de talla S',
        replacements: [{ lineId: 'line-1', newShopifyVariantId: '67917270876260' }],
      },
      actor,
    );

    expect(prisma.orderLine.update).toHaveBeenCalledWith({
      where: { id: 'line-1' },
      data: { shopifyVariantId: '67917270876260', bsaleVariantId: 1556 },
    });
    expect(prisma.orderObservation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orderId: 'ord-1746',
        text: expect.stringContaining('Viene de Shopify #1746'),
      }),
    });
    expect(prisma.orderJournal.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ state: 'VALIDATED', errorCode: null }),
      }),
    );
  });

  it('reissueAfterVoid exige el motivo (viaja en el comentario de BSale) y no pide confirmación manual de anulación', async () => {
    const order = {
      id: 'ord-1747',
      shopifyOrderId: '19061292925028',
      orderNumber: '#1747',
      salesId: 'SHOPIFY-19061292925028',
      bsaleDocumentId: 18200,
      lines: [{ id: 'line-1', shopifyVariantId: '67917263011940', bsaleVariantId: 1555 }],
    };
    const { controller } = makeController(order);

    await expect(
      controller.reissueAfterVoid('19061292925028', { reason: '   ' }, actor),
    ).rejects.toThrow(/REASON_REQUIRED/);
  });

  it('reissueAfterVoid verifies the void, preserves rotation/observation/audit and emits through the existing queue', async () => {
    const order = {
      id: 'ord-1747',
      shopifyOrderId: '19061292925028',
      orderNumber: '#1747',
      salesId: 'SHOPIFY-19061292925028',
      bsaleDocumentId: 18200,
      legacyTopLevelField: 'preserve-me',
      lines: [{ id: 'line-1', shopifyVariantId: '67917263011940', bsaleVariantId: 1555 }],
    };
    const emitUseCase = {
      execute: jest.fn().mockResolvedValue({
        processed: 2,
        emitted: 2,
        results: [
          {
            orderId: 'another-pending-order',
            outcome: 'EMITTED',
            bsaleDocumentId: 18999,
          },
          {
            orderId: 'ord-1747',
            orderNumber: '#1747',
            outcome: 'EMITTED',
            bsaleDocumentId: 18201,
            bsaleSerialNumber: 'TK07-1026',
          },
        ],
      }),
    };
    const { controller, prisma, bsaleErp } = makeController(
      order,
      [
        {
          shopifyVariantId: '67917270909028',
          bsaleVariantId: 1557,
          productName: 'LONG SLEEVE ANGELUS',
          size: 'M',
          imageUrl: null,
        },
      ],
      { emitUseCase },
    );

    const res = await controller.reissueAfterVoid(
      '19061292925028',
      {
        reason: 'Prenda faltante en almacén; cliente cambió a Angelus M',
        replacements: [{ lineId: 'line-1', newShopifyVariantId: '67917270909028' }],
      },
      actor,
      { ip: '10.0.0.8' } as any,
    );

    expect(bsaleErp.readDocumentWithAttributes).toHaveBeenCalledWith(18200);
    expect(bsaleErp.readDocumentWithAttributes.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.orderJournal.update.mock.invocationCallOrder[0],
    );
    expect(prisma.orderJournal.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          salesId: 'SHOPIFY-19061292925028-R1',
          bsaleDocumentId: null,
          state: 'VALIDATED',
        }),
      }),
    );
    expect(prisma.orderObservation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        text: expect.stringMatching(/Viene de Shopify #1747.*#18200.*LONG SLEEVE ANGELUS \(M\)/),
      }),
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actionCode: 'ORDER_REISSUED_AFTER_VOID',
        targetRef: 'ord-1747',
        payloadDiff: expect.objectContaining({
          voidedBsaleDocumentId: 18200,
          nextSalesId: 'SHOPIFY-19061292925028-R1',
        }),
      }),
    });
    expect(emitUseCase.execute).toHaveBeenCalledWith({
      userId: actor.id,
      actorRole: actor.role,
      ipAddress: '10.0.0.8',
      manual: true,
    });
    // The existing use case processes the pending queue; the response selects
    // this order's actual outcome without hiding the other queue results.
    expect(res.emission.results).toHaveLength(2);
    expect(res.orderOutcome).toEqual(
      expect.objectContaining({
        orderId: 'ord-1747',
        outcome: 'EMITTED',
        bsaleDocumentId: 18201,
        bsaleSerialNumber: 'TK07-1026',
      }),
    );
    expect(res.order.salesId).toBe('SHOPIFY-19061292925028-R1');
    // Backward compatibility: the previous response exposed updated order
    // fields at top level, so existing consumers must keep reading them.
    expect(res.salesId).toBe('SHOPIFY-19061292925028-R1');
    expect(res.state).toBe('VALIDATED');
    expect(res.legacyTopLevelField).toBe('preserve-me');
    expect(bsaleErp.emitSalesDocument).not.toHaveBeenCalled();
  });

  it('reissueAfterVoid rotates an existing R9 salesId to R10', async () => {
    const order = {
      id: 'ord-r9',
      shopifyOrderId: '19061292925028',
      orderNumber: '#1747',
      salesId: 'SHOPIFY-19061292925028-R9',
      bsaleDocumentId: 18200,
      state: 'FAILED',
      errorCode: 'BSALE_VOIDED',
      lines: [],
    };
    const { controller, prisma } = makeController(order);

    const res = await controller.reissueAfterVoid(
      '19061292925028',
      { reason: 'Segunda reemisión verificada' },
      actor,
    );

    expect(prisma.orderJournal.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          salesId: 'SHOPIFY-19061292925028-R10',
          bsaleDocumentId: null,
          bsaleSerialNumber: null,
          state: 'VALIDATED',
        }),
      }),
    );
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        payloadDiff: expect.objectContaining({
          oldSalesId: 'SHOPIFY-19061292925028-R9',
          nextSalesId: 'SHOPIFY-19061292925028-R10',
        }),
      }),
    });
    expect(res.salesId).toBe('SHOPIFY-19061292925028-R10');
  });

  it('reissueAfterVoid permite una venta nacida en BSale usando su salesId y conserva el prefijo BSALE', async () => {
    const order = {
      id: '7b43553b-7b41-4977-aadf-870a4c079061',
      shopifyOrderId: null,
      orderNumber: 'TK08-1063',
      salesId: 'BSALE-18197',
      bsaleDocumentId: 18197,
      state: 'FAILED',
      errorCode: 'BSALE_VOIDED',
      lines: [{ id: 'line-bsale', shopifyVariantId: '', bsaleVariantId: 1555 }],
    };
    const { controller, prisma } = makeController(order);

    const res = await controller.reissueAfterVoid(
      'BSALE-18197',
      { reason: 'Anulación registrada; se emite el reemplazo' },
      actor,
    );

    expect(prisma.orderJournal.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            { shopifyOrderId: 'BSALE-18197' },
            { salesId: 'BSALE-18197' },
            { orderNumber: 'BSALE-18197' },
          ]),
        }),
      }),
    );
    expect(prisma.orderJournal.update).toHaveBeenCalledWith(
      expect.objectContaining({
        // La ruta acepta el salesId BSALE: el update va por el id resuelto,
        // no por shopifyOrderId (null en ventas BSale → P2025 tras anular).
        where: { id: '7b43553b-7b41-4977-aadf-870a4c079061' },
        data: expect.objectContaining({
          salesId: 'BSALE-18197-R1',
          bsaleDocumentId: null,
          state: 'VALIDATED',
        }),
      }),
    );
    expect(res.salesId).toBe('BSALE-18197-R1');
  });

  it.each([
    ['missing', { document: null, rawAttributes: [] }, /BSALE_VOID_VERIFICATION_UNAVAILABLE/],
    ['unreadable', new Error('BSALE_READ_FAILED: network down'), /BSALE_VOID_VERIFICATION_UNAVAILABLE/],
  ])('reissueAfterVoid rejects an %s BSale document without mutation or replacement emission', async (_case, readResult, expectedError) => {
    const order = {
      id: 'ord-1747',
      shopifyOrderId: '19061292925028',
      orderNumber: '#1747',
      salesId: 'SHOPIFY-19061292925028',
      bsaleDocumentId: 18200,
      lines: [],
    };
    const { controller, prisma, emitUseCase, bsaleErp } = makeController(order);
    if (readResult instanceof Error) {
      bsaleErp.readDocumentWithAttributes.mockRejectedValueOnce(readResult);
    } else {
      bsaleErp.readDocumentWithAttributes.mockResolvedValueOnce(readResult);
    }

    await expect(
      controller.reissueAfterVoid(
        '19061292925028',
        { reason: 'Pérdida física' },
        actor,
      ),
    ).rejects.toThrow(expectedError);

    expect(bsaleErp.readDocumentWithAttributes).toHaveBeenCalledWith(18200);
    expect(prisma.orderJournal.update).not.toHaveBeenCalled();
    expect(prisma.orderLine.update).not.toHaveBeenCalled();
    expect(prisma.orderObservation.create).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(emitUseCase.execute).not.toHaveBeenCalled();
    expect(bsaleErp.emitSalesDocument).not.toHaveBeenCalled();
  });

  it('si BSale reporta el comprobante vigente, FUSE Control lo anula automáticamente antes de tocar la orden', async () => {
    const order = {
      id: 'ord-auto-void',
      shopifyOrderId: '19061292925099',
      orderNumber: '#1799',
      salesId: 'SHOPIFY-19061292925099',
      bsaleDocumentId: 18299,
      lines: [],
    };
    const bsaleErp = {
      getDocumentVoidState: jest.fn(async () => ({
        state: 0,
        hasReturn: false,
        creditNoteDocumentId: null,
        creditNoteNumber: null,
      })),
      voidDocument: jest.fn().mockResolvedValue({
        returnId: 812,
        creditNoteDocumentId: 18299,
        creditNoteNumber: 66123,
        alreadyVoided: false,
      }),
      emitSalesDocument: jest.fn(),
    };
    const { controller, prisma } = makeController(order, [], { bsaleErp });

    await controller.reissueAfterVoid('19061292925099', { reason: 'Pérdida física' }, actor);

    expect(bsaleErp.voidDocument).toHaveBeenCalledWith({
      bsaleDocumentId: 18299,
      bsaleDocumentNumber: null,
      reason: 'Pérdida física',
    });
    expect(bsaleErp.voidDocument.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.orderJournal.update.mock.invocationCallOrder[0],
    );
  });

  it('getOrders ordena por Pedido Web (#1747 → #1727) descendente en vez del timestamp de ingesta', async () => {
    const prisma: any = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue([
          { id: '1', orderNumber: '#1727', createdAt: new Date('2026-12-01T15:51:05Z'), shopifyCreatedAt: new Date('2026-11-17T21:13:00Z'), lines: [] },
          { id: '2', orderNumber: '#1747', createdAt: new Date('2026-12-01T19:51:00Z'), shopifyCreatedAt: new Date('2026-12-01T19:50:00Z'), lines: [] },
          { id: '3', orderNumber: '#1745', createdAt: new Date('2026-12-01T15:51:01Z'), shopifyCreatedAt: new Date('2026-11-30T04:49:00Z'), lines: [] },
        ]),
        count: jest.fn().mockResolvedValue(3),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    const controller = buildController(prisma, {} as any, {} as any, {} as any);
    const res = await controller.getOrders();
    expect(res.items.map((i: any) => i.orderNumber)).toEqual(['#1747', '#1745', '#1727']);
  });

  it('getOrders enriquece las líneas de producto con nombre, talla, SKU y stock de BSale Of. 3', async () => {
    const prisma: any = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'ord-1744',
            orderNumber: '#1744',
            createdAt: new Date('2026-12-01T15:51:05Z'),
            shopifyCreatedAt: new Date('2026-11-30T00:00:00Z'),
            lines: [
              { id: 'l1', shopifyVariantId: 'var-black-m', quantity: 1, isShippingService: false, imageUrl: null },
              { id: 'l2', shopifyVariantId: 'ship-453', quantity: 1, isShippingService: true, imageUrl: null },
            ],
          },
        ]),
        count: jest.fn().mockResolvedValue(1),
      },
      variantMapping: {
        findMany: jest.fn().mockResolvedValue([
          {
            shopifyVariantId: 'var-black-m',
            productName: 'TANK TOP ESSENTIAL BLACK',
            size: 'M',
            bsaleSku: 'TT-BLK-M',
            imageUrl: 'https://cdn.shopify.com/tank.jpg',
            snapshot: { bsaleOfficeAvailable: 0 },
          },
        ]),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    const controller = buildController(prisma, {} as any, {} as any, {} as any);
    const res = await controller.getOrders();
    const [prodLine, shipLine] = res.items[0].lines;
    expect(prodLine).toMatchObject({
      productName: 'TANK TOP ESSENTIAL BLACK',
      size: 'M',
      bsaleSku: 'TT-BLK-M',
      bsaleStock: 0,
      imageUrl: 'https://cdn.shopify.com/tank.jpg',
    });
    expect(shipLine.bsaleStock).toBeUndefined();
  });
});

describe('SalesController.getOrders — filtros multi-canal T9d (source, channel)', () => {
  it('GET /orders?source=BSALE&channel=REDES filtra en Prisma y devuelve solo docs de redes', async () => {
    const redesRow = {
      id: 'uuid-redes-1',
      shopifyOrderId: null,
      orderNumber: 'B001-0901',
      salesId: 'BSALE-901',
      source: 'BSALE',
      channel: 'REDES',
      state: 'COMPLETED',
      documentTypeId: 45,
      paidAt: new Date('2026-12-02T12:00:00Z'),
      createdAt: new Date('2026-12-02T12:01:00Z'),
      lines: [],
    };
    const prisma: any = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue([redesRow]),
        count: jest.fn().mockResolvedValue(1),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    const controller = buildController(prisma, {} as any, {} as any, {} as any);

    const res = await (controller as any).getOrders(undefined, undefined, 'BSALE', 'REDES');

    expect(prisma.orderJournal.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          source: 'BSALE',
          channel: 'REDES',
        }),
      }),
    );
    expect(res.items).toHaveLength(1);
    expect(res.items[0].source).toBe('BSALE');
    expect(res.items[0].channel).toBe('REDES');
  });

  it('soporta múltiples valores separados por coma en source y ordena más reciente primero por fecha de emisión/creación', async () => {
    const olderShopify = {
      id: 'uuid-shop-1',
      shopifyOrderId: '7001',
      orderNumber: '#1999',
      salesId: 'SHOPIFY-7001',
      source: 'SHOPIFY',
      channel: 'WEB',
      state: 'COMPLETED',
      documentTypeId: 50,
      shopifyCreatedAt: new Date('2026-11-29T10:00:00Z'),
      paidAt: new Date('2026-11-29T10:00:00Z'),
      createdAt: new Date('2026-11-29T10:05:00Z'),
      lines: [],
    };
    const newerBsale = {
      id: 'uuid-bsale-2',
      shopifyOrderId: null,
      orderNumber: 'B001-0042',
      salesId: 'BSALE-42',
      source: 'BSALE',
      channel: 'TIENDA',
      state: 'COMPLETED',
      documentTypeId: 51,
      shopifyCreatedAt: null,
      paidAt: new Date('2026-12-02T14:00:00Z'),
      createdAt: new Date('2026-12-02T14:05:00Z'),
      lines: [],
    };

    const prisma: any = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue([olderShopify, newerBsale]),
        count: jest.fn().mockResolvedValue(2),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    const controller = buildController(prisma, {} as any, {} as any, {} as any);

    const res = await (controller as any).getOrders('ALL', undefined, 'SHOPIFY,BSALE', 'ALL');

    expect(prisma.orderJournal.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          source: { in: ['SHOPIFY', 'BSALE'] },
        }),
      }),
    );
    expect(res.items.map((i: any) => i.id)).toEqual(['uuid-bsale-2', 'uuid-shop-1']);
  });
});

describe('SalesController.updateCustomerAndEmit (S5 — completar cliente y auto re-emisión)', () => {
  const actor = {
    id: 'u-ops-1',
    email: 'naya@fuse.pe',
    fullName: 'Naya',
    role: 'Op',
  } as any;

  it('actualiza DNI/nombre, marca manualCustomerVerified, registra auditoría y dispara emisión', async () => {
    const existingOrder = {
      id: 'ord-uuid-1750',
      shopifyOrderId: '6190999999',
      orderNumber: '#1750',
      customerDniRuc: '00000000',
      customerName: '1234',
      state: 'REVIEW_REQUIRED',
      errorCode: 'CLIENT_DNI_UNVERIFIED',
      bsaleDocumentId: null,
      reviewContext: null,
    };
    const updatedOrder = {
      ...existingOrder,
      customerDniRuc: '72849102',
      customerName: 'Mateo Quispe Vargas',
      state: 'VALIDATED',
      errorCode: null,
      reviewContext: { manualCustomerVerified: true, updatedBy: 'Naya' },
    };
    const prisma: any = {
      orderJournal: {
        findFirst: jest.fn().mockResolvedValue(existingOrder),
        update: jest.fn().mockResolvedValue(updatedOrder),
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({ id: 'audit-s5' }),
      },
    };
    const emitUseCase: any = {
      execute: jest.fn().mockResolvedValue({
        processed: 1,
        emitted: 1,
        reviewRequired: 0,
        reconciling: 0,
        skipped: 0,
        recovered: 0,
        aborted: false,
        results: [
          {
            orderId: 'ord-uuid-1750',
            orderNumber: '#1750',
            outcome: 'EMITTED',
            bsaleDocumentId: 18500,
            bsaleSerialNumber: 'TK08-1100',
          },
        ],
      }),
    };

    const controller = buildController(prisma, {} as any, {} as any, emitUseCase);
    const res = await controller.updateCustomerAndEmit(
      'ord-uuid-1750',
      { customerDniRuc: '72849102', customerName: 'Mateo Quispe Vargas' },
      actor,
      { ip: '10.0.0.5' } as any,
    );

    expect(prisma.orderJournal.findFirst).toHaveBeenCalledWith({
      where: {
        OR: [{ id: 'ord-uuid-1750' }, { shopifyOrderId: 'ord-uuid-1750' }],
      },
    });
    expect(prisma.orderJournal.update).toHaveBeenCalledWith({
      where: { id: 'ord-uuid-1750' },
      data: expect.objectContaining({
        customerDniRuc: '72849102',
        customerName: 'Mateo Quispe Vargas',
        state: 'VALIDATED',
        errorCode: null,
        reviewContext: expect.objectContaining({
          manualCustomerVerified: true,
          updatedBy: 'Naya',
          updatedAt: expect.any(String),
        }),
      }),
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actionCode: 'CUSTOMER_DATA_UPDATED_FOR_EMISSION',
        targetRef: 'ord-uuid-1750',
      }),
    });
    expect(emitUseCase.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u-ops-1',
        actorRole: 'Op',
        ipAddress: '10.0.0.5',
        manual: true,
      }),
    );
    expect(res.orderOutcome).toEqual(
      expect.objectContaining({
        outcome: 'EMITTED',
        bsaleDocumentId: 18500,
        bsaleSerialNumber: 'TK08-1100',
      }),
    );
  });

  it('rechaza DNI inválido, nombre inválido o pedido ya emitido sin tocar BSale', async () => {
    const prisma: any = {
      orderJournal: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'ord-emitted',
          orderNumber: '#1751',
          bsaleDocumentId: 18100,
        }),
        update: jest.fn(),
      },
    };
    const emitUseCase: any = { execute: jest.fn() };
    const controller = buildController(prisma, {} as any, {} as any, emitUseCase);

    await expect(
      controller.updateCustomerAndEmit('ord-emitted', {
        customerDniRuc: '00000000',
        customerName: 'Juan Perez',
      }),
    ).rejects.toThrow('CLIENT_DNI_INVALID');

    await expect(
      controller.updateCustomerAndEmit('ord-emitted', {
        customerDniRuc: '72849102',
        customerName: '12345',
      }),
    ).rejects.toThrow('CLIENT_NAME_MISSING');

    await expect(
      controller.updateCustomerAndEmit('ord-emitted', {
        customerDniRuc: '72849102',
        customerName: 'Juan Perez',
      }),
    ).rejects.toThrow('ORDER_ALREADY_EMITTED');

    expect(prisma.orderJournal.update).not.toHaveBeenCalled();
    expect(emitUseCase.execute).not.toHaveBeenCalled();
  });
});

describe('SalesController.convertToShipping — conversión RT (49) a Envío (50)', () => {
  const actor = { id: 'u-1', email: 'farid@fmienterprise.com', fullName: 'Farid', role: 'Sa' } as any;

  function makeController(order: any, bsaleErp?: any) {
    const prisma: any = {
      orderJournal: {
        findUnique: jest.fn().mockResolvedValue(order),
        update: jest.fn((args) => ({ __op: 'journal_update', ...args })),
      },
      orderLine: {
        create: jest.fn((args) => ({ __op: 'line_create', ...args })),
      },
      orderObservation: {
        create: jest.fn((args) => ({ __op: 'obs_create', ...args })),
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({ id: 'audit-conv-1' }),
      },
      $transaction: makeTransactionDouble(() => prisma, order),
    };
    const erp = bsaleErp ?? {
      getDocumentVoidState: jest.fn(async () => ({
        state: 1,
        hasReturn: false,
        creditNoteDocumentId: null,
        creditNoteNumber: null,
      })),
    };
    const controller = buildController(prisma, {} as any, {} as any, {} as any, erp);
    return { controller, prisma, bsaleErp: erp };
  }

  it('valida motivo, dirección y tipo de documento 49 cuando ya tiene doc BSale', async () => {
    const emittedRt = {
      id: 'ord-rt-1',
      shopifyOrderId: '9001',
      orderNumber: '#1801',
      salesId: 'SHOPIFY-9001',
      documentTypeId: 49,
      bsaleDocumentId: 66001,
      lines: [],
    };
    const { controller } = makeController(emittedRt);

    await expect(
      controller.convertToShipping(
        '9001',
        { reason: '  ', shippingAddress: 'Av. Larco 123' },
        actor,
      ),
    ).rejects.toThrow(/REASON_REQUIRED/);

    await expect(
      controller.convertToShipping(
        '9001',
        { reason: 'Cliente pidió envío', shippingAddress: '  ' },
        actor,
      ),
    ).rejects.toThrow(/SHIPPING_ADDRESS_REQUIRED/);

    const alreadyShipping = { ...emittedRt, documentTypeId: 50 };
    const { controller: shipCtrl } = makeController(alreadyShipping);
    await expect(
      shipCtrl.convertToShipping(
        '9001',
        { reason: 'Cambio', shippingAddress: 'Av. Larco 123' },
        actor,
      ),
    ).rejects.toThrow(/ALREADY_SHIPPING/);

    const bsaleRedesRt = { ...emittedRt, shopifyOrderId: null, source: 'BSALE', documentTypeId: 51 };
    const { controller: redesRtCtrl, bsaleErp: redesErp } = makeController(bsaleRedesRt);
    await expect(
      redesRtCtrl.convertToShipping(
        'BSALE-20944',
        { reason: 'Cliente pidió envío', shippingAddress: 'Los carrizos 169' },
        actor,
      ),
    ).rejects.toThrow(/BSALE_REDES_USE_OPERATIONAL_SWITCH/);
    expect(redesErp.getDocumentVoidState).not.toHaveBeenCalled();

    const bsaleRedesShipping = { ...emittedRt, shopifyOrderId: null, source: 'BSALE', documentTypeId: 45 };
    const { controller: redesShipCtrl, bsaleErp: redesShipErp } = makeController(bsaleRedesShipping);
    await expect(
      redesShipCtrl.convertToPickup('BSALE-20945', { reason: 'Cliente prefiere recoger' }, actor),
    ).rejects.toThrow(/BSALE_REDES_USE_OPERATIONAL_SWITCH/);
    expect(redesShipErp.getDocumentVoidState).not.toHaveBeenCalled();
  });

  it('convierte RT emitido a Envío: rota salesId (-R1), limpia BSale, agrega línea de envío y registra observación', async () => {
    const emittedRt = {
      id: 'ord-rt-2',
      shopifyOrderId: '9002',
      orderNumber: '#1802',
      salesId: 'SHOPIFY-9002',
      documentTypeId: 49,
      bsaleDocumentId: 66002,
      bsaleSerialNumber: 'TK08-200',
      lines: [{ id: 'l-1', isShippingService: false }],
    };
    const { controller, prisma } = makeController(emittedRt);

    await controller.convertToShipping(
      '9002',
      {
        reason: 'Cliente no puede recoger en tienda',
        shippingCarrier: 'olva',
        shippingAddress: 'Av. Benavides 456',
        shippingDistrict: 'Miraflores',
        shippingProvince: 'Lima',
        shippingAmountPen: 15,
        zone: 'lima',
      },
      actor,
    );

    expect(prisma.orderLine.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orderJournalId: 'ord-rt-2',
        shopifyVariantId: 'shipping-rt-conversion',
        bsaleVariantId: 453,
        quantity: 1,
        shopifyUnitPricePen: 15,
        isShippingService: true,
      }),
    });

    expect(prisma.orderObservation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orderId: 'ord-rt-2',
        text: 'Cambio de RT a Envío (olva) — reemplaza doc BSale TK08-200 anulado · Dirección: Av. Benavides 456 · Motivo: Cliente no puede recoger en tienda · Flete agregado: S/ 15.00',
      }),
    });

    expect(prisma.orderJournal.update).toHaveBeenCalledWith({
      where: { id: 'ord-rt-2' },
      data: expect.objectContaining({
        documentTypeId: 50,
        salesId: 'SHOPIFY-9002-R1',
        bsaleDocumentId: null,
        bsaleSerialNumber: null,
        state: 'VALIDATED',
        errorCode: null,
        reviewContext: expect.objectContaining({
          resolution: 'convert_rt_to_shipping',
          voidedBsaleDocumentId: 66002,
          shippingCarrier: 'olva',
          shippingAddress: 'Av. Benavides 456',
          shippingDistrict: 'Miraflores',
          shippingProvince: 'Lima',
          shippingAmountPen: 15,
          reason: 'Cliente no puede recoger en tienda',
          resolvedBy: 'Farid',
        }),
      }),
    });
  });

  it('convierte RT sin documento BSale emitido sin exigir confirmación de anulación y usa variante 454 para provincia', async () => {
    const pendingRt = {
      id: 'ord-rt-3',
      shopifyOrderId: '9003',
      orderNumber: '#1803',
      salesId: 'SHOPIFY-9003',
      documentTypeId: 49,
      bsaleDocumentId: null,
      grossTotalPen: 100,
      lines: [{ id: 'l-1', isShippingService: false }],
    };
    const { controller, prisma } = makeController(pendingRt);

    await controller.convertToShipping(
      '9003',
      {
        reason: 'Pidió envío a Cusco antes de emitir',
        shippingCarrier: 'shalom',
        shippingAddress: 'Av. El Sol 100',
        shippingProvince: 'Cusco',
        shippingAmountPen: 22,
        zone: 'provincia',
      },
      actor,
    );

    expect(prisma.orderLine.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        bsaleVariantId: 454,
        shopifyUnitPricePen: 22,
        isShippingService: true,
      }),
    });
    expect(prisma.orderObservation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        text: 'Cambio de RT a Envío (shalom) — Dirección: Av. El Sol 100 · Motivo: Pidió envío a Cusco antes de emitir · Flete agregado: S/ 22.00',
      }),
    });
    const updateCall = prisma.orderJournal.update.mock.calls[0][0];
    expect(updateCall.data.documentTypeId).toBe(50);
    expect(updateCall.data.salesId).toBeUndefined();
    // El total cobrado sube con el flete para que la emisión represente el monto real.
    expect(updateCall.data.grossTotalPen).toBe(122);
  });

  it('convierte RT sin flete y deja el total intacto', async () => {
    const pendingRt = {
      id: 'ord-rt-4',
      shopifyOrderId: '9004',
      orderNumber: '#1804',
      salesId: 'SHOPIFY-9004',
      documentTypeId: 49,
      bsaleDocumentId: null,
      grossTotalPen: 89.1,
      lines: [{ id: 'l-1', isShippingService: false }],
    };
    const { controller, prisma } = makeController(pendingRt);

    await controller.convertToShipping(
      '9004',
      {
        reason: 'Cliente pide delivery sin costo',
        shippingCarrier: 'olva',
        shippingAddress: 'Av. Los Alisos 123',
        shippingDistrict: 'Los Olivos',
        zone: 'lima',
      },
      actor,
    );

    expect(prisma.orderLine.create).not.toHaveBeenCalled();
    const updateCall = prisma.orderJournal.update.mock.calls[0][0];
    expect(updateCall.data.grossTotalPen).toBeUndefined();
    expect(updateCall.data.shippingServiceVariantId).toBeUndefined();
  });

  it('convertToPickup exige motivo y solo acepta envíos (doc 50)', async () => {
    const emittedEnvio = {
      id: 'ord-env-1',
      shopifyOrderId: '9101',
      orderNumber: '#1811',
      salesId: 'SHOPIFY-9101',
      documentTypeId: 50,
      bsaleDocumentId: 21001,
      grossTotalPen: 93.58,
      lines: [
        { id: 'l-1', isShippingService: false, shopifyUnitPricePen: 81.58, quantity: 1, allocatedDiscountPen: 0 },
        { id: 'l-ship', isShippingService: true, shopifyUnitPricePen: 12, quantity: 1, allocatedDiscountPen: 0 },
      ],
    };
    const { controller } = makeController(emittedEnvio);

    await expect(
      controller.convertToPickup('9101', { reason: '  ' }, actor),
    ).rejects.toThrow(/REASON_REQUIRED/);
  });

  it('convertToPickup cambia doc 50 → 49, elimina línea de envío, descuenta flete de grossTotalPen y genera -R1', async () => {
    const emittedEnvio = {
      id: 'ord-env-2',
      shopifyOrderId: '9102',
      orderNumber: '#1812',
      salesId: 'SHOPIFY-9102',
      documentTypeId: 50,
      bsaleDocumentId: 21002,
      grossTotalPen: 93.58,
      lines: [
        { id: 'l-1', isShippingService: false, shopifyUnitPricePen: 81.58, quantity: 1, allocatedDiscountPen: 0 },
        { id: 'l-ship', isShippingService: true, shopifyUnitPricePen: 12, quantity: 1, allocatedDiscountPen: 0 },
      ],
    };
    const { controller, prisma } = makeController(emittedEnvio);
    prisma.orderLine.deleteMany = jest.fn().mockResolvedValue({ count: 1 });

    await controller.convertToPickup(
      '9102',
      { reason: 'Cliente prefiere recoger en Los Olivos' },
      actor,
    );

    expect(prisma.orderLine.deleteMany).toHaveBeenCalledWith({
      where: { orderJournalId: 'ord-env-2', isShippingService: true },
    });
    expect(prisma.orderJournal.update).toHaveBeenCalledWith({
      where: { id: 'ord-env-2' },
      data: expect.objectContaining({
        documentTypeId: 49,
        shippingServiceVariantId: null,
        grossTotalPen: 81.58,
        salesId: 'SHOPIFY-9102-R1',
        bsaleDocumentId: null,
        bsaleSerialNumber: null,
        state: 'VALIDATED',
      }),
    });
    expect(prisma.orderObservation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        text: expect.stringMatching(/Cambio de Envío a RT.*#21002.*Flete descontado: S\/ 12\.00/),
      }),
    });
  });

  it('venta nacida en BSale (sin shopifyOrderId): convierte por salesId/UUID y actualiza por id, nunca por el parámetro', async () => {
    const bsaleRt = {
      id: 'ord-bsale-rt',
      shopifyOrderId: null,
      orderNumber: 'TK08-70001',
      salesId: 'BSALE-70001',
      documentTypeId: 49,
      bsaleDocumentId: null,
      bsaleSerialNumber: null,
      grossTotalPen: 50,
      lines: [],
    };
    const { controller, prisma } = makeController(bsaleRt);
    // La resolución real es por identificador flexible (findFirst); el
    // findUnique por shopifyOrderId jamás debe encontrarla.
    prisma.orderJournal.findFirst = jest.fn(async () => bsaleRt);
    prisma.orderJournal.findUnique = jest.fn(async () => null);

    await controller.convertToShipping(
      'BSALE-70001',
      { reason: 'Cliente pidió envío a provincia', shippingAddress: 'Av. Real 123, Huancayo' },
      actor,
    );

    expect(prisma.orderJournal.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'ord-bsale-rt' } }),
    );
    expect(prisma.orderJournal.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: { shopifyOrderId: expect.anything() } }),
    );
  });

  it('resolveReview identity con salesId BSale: resuelve la orden y actualiza por id', async () => {
    const bsaleOrder = {
      id: 'ord-bsale-rev',
      shopifyOrderId: null,
      orderNumber: 'TK05-70002',
      salesId: 'BSALE-70002',
      lines: [],
    };
    const { controller, prisma } = makeController(bsaleOrder);
    prisma.orderJournal.findFirst = jest.fn(async () => bsaleOrder);
    prisma.orderJournal.findUnique = jest.fn(async () => null);
    prisma.orderJournal.update = jest.fn().mockResolvedValue({ id: 'ord-bsale-rev' });

    await controller.resolveReview(
      'BSALE-70002',
      { confirmedDniRuc: '28124510', confirmedName: 'Ana Maria Perez' } as any,
      actor,
    );

    expect(prisma.orderJournal.update).toHaveBeenCalledWith({
      where: { id: 'ord-bsale-rev' },
      data: expect.objectContaining({
        customerDniRuc: '28124510',
        customerName: 'Ana Maria Perez',
        state: 'VALIDATED',
      }),
    });
  });

  it('anula desde FUSE Control sin intervención manual y persiste la devolución en reviewContext', async () => {
    const emittedRt = {
      id: 'ord-rt-fuse',
      shopifyOrderId: '9009',
      orderNumber: '#1809',
      salesId: 'SHOPIFY-9009',
      documentTypeId: 49,
      bsaleDocumentId: 66009,
      grossTotalPen: 100,
      lines: [{ id: 'l-1', isShippingService: false }],
    };
    const bsaleErp = {
      getDocumentVoidState: jest.fn(async () => ({
        state: 0,
        hasReturn: false,
        creditNoteDocumentId: null,
        creditNoteNumber: null,
      })),
      voidDocument: jest.fn().mockResolvedValue({
        returnId: 777,
        creditNoteDocumentId: 66010,
        creditNoteNumber: 900,
        alreadyVoided: false,
      }),
    };
    const { controller, prisma } = makeController(emittedRt, bsaleErp);

    await controller.convertToShipping(
      '9009',
      {
        reason: 'Cliente pidió envío',
        shippingAddress: 'Av. Larco 123',
      },
      actor,
    );

    expect(bsaleErp.voidDocument).toHaveBeenCalledWith({
      bsaleDocumentId: 66009,
      bsaleDocumentNumber: null,
      reason: 'Cliente pidió envío',
    });
    const updateCall = prisma.orderJournal.update.mock.calls[0][0];
    expect(updateCall.data.reviewContext).toEqual(
      expect.objectContaining({
        voidedBsaleDocumentId: 66009,
        bsaleVoid: expect.objectContaining({
          mode: 'api',
          returnId: 777,
          creditNoteDocumentId: 66010,
          creditNoteNumber: 900,
        }),
      }),
    );
  });

  it('bloquea la anulación con ORDER_ALREADY_DISPATCHED si el pedido ya fue despachado o entregado en tienda', async () => {
    const emittedRt = {
      id: 'ord-rt-disp',
      shopifyOrderId: '9010',
      orderNumber: '#1810',
      salesId: 'SHOPIFY-9010',
      documentTypeId: 49,
      bsaleDocumentId: 66010,
      lines: [],
    };
    const { controller, prisma } = makeController(emittedRt);
    // Contract §4.2: el estado de flujo vive en el satélite tipado (el guard
    // de anulación lo lee de order_shipments vía el puente salesId).
    prisma.orderJournal.findFirst = jest
      .fn()
      .mockResolvedValue({ ...emittedRt, salesId: emittedRt.salesId });
    prisma.order = {
      findUnique: jest.fn().mockResolvedValue({
        id: 'typed-rt-disp',
        salesId: emittedRt.salesId,
        shipment: { flowState: 'DISPATCHED' },
      }),
    };

    await expect(
      controller.convertToShipping(
        '9010',
        { reason: 'Cambio', shippingAddress: 'Av. Larco 123' },
        actor,
      ),
    ).rejects.toThrow(/ORDER_ALREADY_DISPATCHED/);
    expect(prisma.orderJournal.update).not.toHaveBeenCalled();
  });
});

/**
 * S4 — Cambio de DNI/RUC con comprobante emitido: exige anular el comprobante
 * (por API o confirmación manual), rota el salesId y deja la orden lista para
 * re-emitir con el nuevo documento. BSale nunca edita el DNI/RUC de un
 * comprobante ya emitido.
 */
describe('SalesController.changeCustomerDocument (S4 — cambio de DNI/RUC con anulación)', () => {
  const actor = { id: 'u-1', email: 'farid@fmienterprise.com', fullName: 'Farid', role: 'Sa' } as any;

  function makeController(order: any, deps: { bsaleErp?: any; emitUseCase?: any } = {}) {
    const prisma: any = {
      orderJournal: {
        findUnique: jest.fn().mockResolvedValue(order),
        update: jest.fn((args) => ({ __op: 'journal_update', ...args })),
      },
      orderObservation: {
        create: jest.fn((args) => ({ __op: 'obs_create', ...args })),
      },
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-cd-1' }) },
      $transaction: makeTransactionDouble(() => prisma, order),
    };
    const emitUseCase = deps.emitUseCase ?? {
      execute: jest.fn().mockResolvedValue({ processed: 0, results: [] }),
    };
    const bsaleErp = deps.bsaleErp ?? {
      getDocumentVoidState: jest.fn(async () => ({
        state: 0,
        hasReturn: false,
        creditNoteDocumentId: null,
        creditNoteNumber: null,
      })),
      voidDocument: jest.fn().mockResolvedValue({
        returnId: 901,
        creditNoteDocumentId: 66200,
        creditNoteNumber: 950,
        alreadyVoided: false,
      }),
    };
    const controller = buildController(prisma, {} as any, {} as any, emitUseCase, bsaleErp);
    return { controller, prisma, emitUseCase, bsaleErp };
  }

  it('exige DNI/RUC válido, motivo y que el documento realmente cambie', async () => {
    const order = {
      id: 'ord-cd-1',
      shopifyOrderId: '7001',
      orderNumber: '#1901',
      salesId: 'SHOPIFY-7001',
      customerDniRuc: '72471355',
      customerName: 'Cliente Original',
      bsaleDocumentId: 18335,
      lines: [],
    };
    const { controller } = makeController(order);

    await expect(
      controller.changeCustomerDocument('7001', { customerDniRuc: '123', reason: 'x' }, actor),
    ).rejects.toThrow(/CLIENT_DNI_INVALID/);
    await expect(
      controller.changeCustomerDocument('7001', { customerDniRuc: '71234567', reason: '  ' }, actor),
    ).rejects.toThrow(/REASON_REQUIRED/);
    await expect(
      controller.changeCustomerDocument(
        '7001',
        { customerDniRuc: '72471355', reason: 'Cambio de cliente' },
        actor,
      ),
    ).rejects.toThrow(/SAME_CUSTOMER_DOCUMENT/);
  });

  it('anula por API, rota salesId (-R1), limpia BSale, marca cliente verificado y re-emite', async () => {
    const order = {
      id: 'ord-cd-2',
      shopifyOrderId: '7002',
      orderNumber: '#1902',
      salesId: 'SHOPIFY-7002',
      customerDniRuc: '72471355',
      customerName: 'Cliente Original',
      bsaleDocumentId: 18336,
      bsaleSerialNumber: 'TK08-1080',
      reviewContext: { stockOverrideApproved: true, other: 'ignored' },
      lines: [],
    };
    const emitUseCase = {
      execute: jest.fn().mockResolvedValue({
        processed: 1,
        results: [{ orderId: 'ord-cd-2', outcome: 'EMITTED', bsaleDocumentId: 18340 }],
      }),
    };
    const { controller, prisma, bsaleErp } = makeController(order, { emitUseCase });

    const res: any = await controller.changeCustomerDocument(
      '7002',
      {
        customerDniRuc: '71234567',
        customerName: 'Ana Lucía Torres',
        reason: 'DNI mal registrado en el pedido',
      },
      actor,
    );

    expect(bsaleErp.voidDocument).toHaveBeenCalledWith({
      bsaleDocumentId: 18336,
      bsaleDocumentNumber: 'TK08-1080',
      reason: 'DNI mal registrado en el pedido',
    });
    const updateCall = prisma.orderJournal.update.mock.calls[0][0];
    expect(updateCall.where).toEqual({ id: 'ord-cd-2' });
    expect(updateCall.data).toEqual(
      expect.objectContaining({
        customerDniRuc: '71234567',
        customerName: 'Ana Lucía Torres',
        state: 'VALIDATED',
        errorCode: null,
        salesId: 'SHOPIFY-7002-R1',
        bsaleDocumentId: null,
        bsaleSerialNumber: null,
      }),
    );
    expect(updateCall.data.reviewContext).toEqual(
      expect.objectContaining({
        resolution: 'change_customer_document',
        manualCustomerVerified: true,
        stockOverrideApproved: true,
        voidedBsaleDocumentId: 18336,
        bsaleVoid: expect.objectContaining({ mode: 'api', returnId: 901 }),
      }),
    );
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actionCode: 'CUSTOMER_DOCUMENT_CHANGED',
        targetRef: 'ord-cd-2',
      }),
    });
    expect(emitUseCase.execute).toHaveBeenCalledWith(
      expect.objectContaining({ userId: actor.id, manual: true }),
    );
    expect(res.order.customerDniRuc).toBe('71234567');
    expect(res.orderOutcome).toEqual(
      expect.objectContaining({ orderId: 'ord-cd-2', outcome: 'EMITTED' }),
    );
  });

  it('acepta el UUID interno que manda el front (order.id) y actualiza por id, no por shopifyOrderId', async () => {
    // Regresión TK08-1078: el front envía order.id (UUID); el update por
    // shopifyOrderId=UUID no encontraba la fila → P2025 → 500 después de
    // anular en BSale, dejando el comprobante anulado y la orden intacta.
    const order = {
      id: 'ae3cf109-bc35-4774-8400-33947003a769',
      shopifyOrderId: '19094015737956',
      orderNumber: '#1762',
      salesId: 'SHOPIFY-19094015737956',
      customerDniRuc: '73843821',
      customerName: 'RUBEN ERNESTO CAMPOS NUÑEZ',
      bsaleDocumentId: 18364,
      bsaleSerialNumber: 'TK08-1078',
      lines: [],
    };
    const { controller, prisma, bsaleErp } = makeController(order);

    await controller.changeCustomerDocument(
      'ae3cf109-bc35-4774-8400-33947003a769',
      {
        customerDniRuc: '28124510',
        reason: 'Cliente menor de edad, se realiza el cambio de DNI - Naysha',
      },
      actor,
    );

    expect(bsaleErp.voidDocument).toHaveBeenCalledWith(
      expect.objectContaining({ bsaleDocumentId: 18364, bsaleDocumentNumber: 'TK08-1078' }),
    );
    const updateCall = prisma.orderJournal.update.mock.calls[0][0];
    expect(updateCall.where).toEqual({ id: 'ae3cf109-bc35-4774-8400-33947003a769' });
    expect(updateCall.data.customerDniRuc).toBe('28124510');
  });

  it('anula y re-emite cuando cambia SOLO el tipo de documento manteniendo el mismo número (DNI -> PASAPORTE)', async () => {
    const order = {
      id: 'ord-cd-doctype-only',
      shopifyOrderId: '7009',
      orderNumber: '#1799',
      salesId: 'SHOPIFY-7009',
      customerDniRuc: '72471355',
      customerDocumentType: 'DNI',
      customerDocumentNumber: '72471355',
      customerName: 'Beatriz Perozo',
      bsaleDocumentId: 18500,
      bsaleSerialNumber: 'TK08-1099',
      lines: [],
    };
    const emitUseCase = {
      execute: jest.fn(async () => ({
        results: [{ orderId: 'ord-cd-doctype-only', outcome: 'EMITTED', bsaleDocumentId: 18501 }],
      })),
    };
    const { controller, prisma, bsaleErp } = makeController(order, { emitUseCase });

    const res: any = await controller.changeCustomerDocument(
      'ord-cd-doctype-only',
      {
        customerDniRuc: '72471355',
        customerDocumentType: 'PASAPORTE',
        reason: 'Cliente extranjero, corregir tipo de documento a PASAPORTE',
      },
      actor,
    );

    expect(bsaleErp.voidDocument).toHaveBeenCalledWith(
      expect.objectContaining({ bsaleDocumentId: 18500, bsaleDocumentNumber: 'TK08-1099' }),
    );
    const updateCall = prisma.orderJournal.update.mock.calls[0][0];
    expect(updateCall.data.customerDocumentType).toBe('PASAPORTE');
    expect(updateCall.data.customerDocumentNumber).toBe('72471355');
    expect(updateCall.data.salesId).toBe('SHOPIFY-7009-R1');
    expect(emitUseCase.execute).toHaveBeenCalledWith(
      expect.objectContaining({ userId: actor.id, manual: true }),
    );
    expect(res.orderOutcome).toEqual(
      expect.objectContaining({ orderId: 'ord-cd-doctype-only', outcome: 'EMITTED' }),
    );
  });

  it('cambia el documento sin comprobante emitido sin pedir anulación', async () => {
    const order = {
      id: 'ord-cd-3',
      shopifyOrderId: '7003',
      orderNumber: '#1903',
      salesId: 'SHOPIFY-7003',
      customerDniRuc: null,
      customerName: 'Cliente',
      bsaleDocumentId: null,
      lines: [],
    };
    const { controller, prisma, bsaleErp } = makeController(order);

    await controller.changeCustomerDocument(
      '7003',
      { customerDniRuc: '71234567', reason: 'Completar DNI' },
      actor,
    );

    expect(bsaleErp.voidDocument).not.toHaveBeenCalled();
    const updateCall = prisma.orderJournal.update.mock.calls[0][0];
    expect(updateCall.data.customerDniRuc).toBe('71234567');
    expect(updateCall.data.salesId).toBeUndefined();
    expect(updateCall.data.reviewContext).toEqual(
      expect.objectContaining({ resolution: 'change_customer_document', manualCustomerVerified: true }),
    );
  });

  it('no crea una segunda devolución si BSale ya reporta el comprobante anulado', async () => {
    const order = {
      id: 'ord-cd-4',
      shopifyOrderId: '7004',
      orderNumber: '#1904',
      salesId: 'SHOPIFY-7004',
      customerDniRuc: '72471355',
      customerName: 'Cliente',
      bsaleDocumentId: 18337,
      lines: [],
    };
    const bsaleErp = {
      getDocumentVoidState: jest.fn(async () => ({
        state: 1,
        hasReturn: false,
        creditNoteDocumentId: null,
        creditNoteNumber: null,
      })),
      voidDocument: jest.fn(),
    };
    const { controller, prisma } = makeController(order, { bsaleErp });

    await controller.changeCustomerDocument(
      '7004',
      { customerDniRuc: '71234567', reason: 'Cambio' },
      actor,
    );

    expect(bsaleErp.voidDocument).not.toHaveBeenCalled();
    const updateCall = prisma.orderJournal.update.mock.calls[0][0];
    expect(updateCall.data.reviewContext).toEqual(
      expect.objectContaining({
        bsaleVoid: expect.objectContaining({ mode: 'already-voided', state: 1 }),
      }),
    );
  });
});

/**
 * S8 — Date range filter (desde/hasta) over the purchase date shown in
 * /sales. Days are inclusive in America/Lima (fixed UTC-5):
 * 2026-12-01 → 2026-12-01T05:00Z and
 * 2026-12-02 → 2026-12-03T04:59:59.999Z.
 */
describe('SalesController.getOrders — S8 date range filter (America/Lima)', () => {
  const LIMA_FROM = new Date('2026-12-01T05:00:00.000Z');
  const LIMA_TO = new Date('2026-12-03T04:59:59.999Z');

  const build = (rows: any[] = []) => {
    const findMany = jest.fn().mockResolvedValue(rows);
    const prisma: any = {
      orderJournal: {
        findMany,
        count: jest.fn().mockResolvedValue(rows.length),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    return {
      prisma,
      findMany,
      controller: buildController(prisma, {} as any, {} as any, {} as any),
    };
  };

  it('maps desde/hasta to inclusive Lima day boundaries over the displayed date', async () => {
    const { controller, findMany } = build([
      { id: 'o-1', orderNumber: '#1', state: 'COMPLETED', lines: [] },
    ]);

    await controller.getOrders(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      '2026-12-01',
      '2026-12-02',
    );

    const where = findMany.mock.calls[0][0].where;
    expect(where.AND).toEqual([
      {
        OR: [
          { source: 'SHOPIFY', shopifyCreatedAt: { gte: LIMA_FROM, lte: LIMA_TO } },
          {
            source: 'SHOPIFY',
            shopifyCreatedAt: null,
            paidAt: { gte: LIMA_FROM, lte: LIMA_TO },
          },
          { source: 'BSALE', paidAt: { gte: LIMA_FROM, lte: LIMA_TO } },
        ],
      },
    ]);
  });

  it('accepts a single boundary without inventing the other one', async () => {
    const { controller, findMany } = build();

    await controller.getOrders(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      '2026-12-01',
    );

    const where = findMany.mock.calls[0][0].where;
    expect(where.AND).toEqual([
      {
        OR: [
          { source: 'SHOPIFY', shopifyCreatedAt: { gte: LIMA_FROM } },
          { source: 'SHOPIFY', shopifyCreatedAt: null, paidAt: { gte: LIMA_FROM } },
          { source: 'BSALE', paidAt: { gte: LIMA_FROM } },
        ],
      },
    ]);
  });

  it('rejects invalid or reversed ranges without querying the database', async () => {
    const { controller, findMany } = build();

    await expect(
      controller.getOrders(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        '2026-13-01',
      ),
    ).rejects.toThrow('INVALID_DATE_RANGE');

    await expect(
      controller.getOrders(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        '2026-12-05',
        '2026-12-01',
      ),
    ).rejects.toThrow('INVALID_DATE_RANGE');

    expect(findMany).not.toHaveBeenCalled();
  });

  it('preserves existing filters and combines dates with source/search using AND', async () => {
    const { controller, findMany } = build();

    await controller.getOrders(
      'ALL',
      'B001',
      'BSALE',
      undefined,
      undefined,
      undefined,
      undefined,
      '2026-12-01',
      '2026-12-02',
    );

    const where = findMany.mock.calls[0][0].where;
    expect(where.source).toBe('BSALE');
    expect(where.OR).toEqual(
      expect.arrayContaining([
        { orderNumber: { contains: 'B001', mode: 'insensitive' } },
      ]),
    );
    expect(where.AND).toEqual([expect.objectContaining({ OR: expect.any(Array) })]);
  });

  it('combines modality document types with source and the Lima date range', async () => {
    const { controller, findMany } = build();

    await controller.getOrders(
      'ALL',
      undefined,
      'BSALE',
      undefined,
      '45,50',
      undefined,
      undefined,
      '2026-12-01',
      '2026-12-02',
    );

    const where = findMany.mock.calls[0][0].where;
    expect(where.source).toBe('BSALE');
    expect(where.documentTypeId).toEqual({ in: [45, 50] });
    expect(where.AND).toEqual([expect.objectContaining({ OR: expect.any(Array) })]);
  });

  it('adds no date conditions when dates are absent (previous behavior preserved)', async () => {
    const row = { id: 'o-1', orderNumber: '#1', state: 'COMPLETED', lines: [] };
    const { controller, findMany } = build([row]);

    const res = await controller.getOrders('ALL', undefined, 'SHOPIFY');

    const where = findMany.mock.calls[0][0].where;
    expect(where.AND).toBeUndefined();
    expect(where.OR).toBeUndefined();
    expect(res.items).toHaveLength(1);
  });
});

describe('SalesController.getOrders — extended sales search', () => {
  it('searches dispatch/contact columns and numeric BSale document IDs', async () => {
    // Fase 3: la búsqueda sale del modelo tipado y el puente salesId → id
    // legado usa orderJournal.findMany (por eso el mock despacha por where).
    const findMany = jest.fn().mockImplementation((args: any) =>
      Promise.resolve(
        args?.where?.salesId
          ? [{ id: 'raw-guide-match', salesId: 'S-RAW' }]
          : [],
      ),
    );
    const prisma: any = {
      orderJournal: {
        findMany,
        count: jest.fn().mockResolvedValue(0),
      },
      orderShipment: {
        findMany: jest.fn().mockResolvedValue([{ order: { salesId: 'S-RAW' } }]),
      },
      order: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    const controller = buildController(prisma, {} as any, {} as any, {} as any);
    const mainWhere = () =>
      findMany.mock.calls.find((call: any[]) => call[0]?.where?.OR)?.[0]?.where;

    await controller.getOrders('ALL', 'DC01-5125');
    const guideWhere = mainWhere();
    expect(guideWhere.OR).toContainEqual({ id: { in: ['raw-guide-match'] } });
    expect(guideWhere.OR).toContainEqual({ bsaleSerialNumber: { contains: 'DC01-5125', mode: 'insensitive' } });

    findMany.mockClear();
    await controller.getOrders('ALL', '18075');
    const idWhere = mainWhere();
    expect(idWhere.OR).toContainEqual({ bsaleDocumentId: 18075 });
  });

  it('does not turn whitespace-only search into a match-all raw search', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const prisma: any = {
      orderJournal: { findMany, count: jest.fn().mockResolvedValue(0) },
      $queryRaw: jest.fn((...args: any[]) => Promise.resolve(
        String(args[0]).includes('ILIKE') && args[1] === '%%'
          ? [{ id: 'raw-whitespace-match' }]
          : [],
      )),
    };
    const controller = buildController(prisma, {} as any, {} as any, {} as any);

    await controller.getOrders('ALL', '   ');

    expect(findMany.mock.calls[0][0].where.OR).toEqual([
      { shopifyOrderId: { contains: '   ' } },
      { orderNumber: { contains: '   ', mode: 'insensitive' } },
      { salesId: { contains: '   ', mode: 'insensitive' } },
      { bsaleSerialNumber: { contains: '   ', mode: 'insensitive' } },
      { customerDniRuc: { contains: '   ' } },
      { customerName: { contains: '   ', mode: 'insensitive' } },
    ]);
  });
});

describe('SalesController.getOrderById — T17 detalle individual + shippingShalomClave', () => {
  const orderRow = {
    id: '11111111-1111-4111-8111-111111111727',
    shopifyOrderId: '6190482199',
    orderNumber: '#1727',
    state: 'COMPLETED',
    customerDniRuc: '72471355',
    customerName: 'María Fernanda Ríos',
    lines: [],
    salesId: 'SHOPIFY-6190482199',
  };

  it('devuelve el detalle del pedido con shippingShalomClave y shalomClave desde SQL', async () => {
    const prisma: any = {
      orderJournal: {
        findFirst: jest.fn().mockResolvedValue(orderRow),
      },
      // Fase 3: mismo dato que el fixture legado anterior, en el modelo tipado.
      order: {
        findUnique: jest.fn().mockResolvedValue({
          salesId: 'SHOPIFY-6190482199',
          isFraudHeld: false,
          fraudHoldMeta: null,
          customerPhone: '987654321',
          salesChannel: 'Instagram',
          // §2.1: par social consolidado en el modelo tipado.
          customerSocialHandle: '@samir.fuse',
          shipment: {
            flowState: 'EMITTED_GUIDE',
            deliveryMode: null,
            carrier: 'shalom',
            guideNumber: '106612405',
            courierVerificationCode: 'PTT7',
            pickupPin: '4821',
            dispatchSerial: null,
            dispatchRetry: null,
            preparedBy: null,
            preparedAt: null,
            destination: {
              address: 'Av. Los Olivos 123',
              district: 'Los Olivos',
              province: 'Lima',
            },
            quote: null,
          },
        }),
      },
      // Par social §2.1 + branch.found §4.1: lectura mínima que sigue en el legado.
      $queryRaw: jest.fn().mockResolvedValue([
        {
          seller_name: '@samir.fuse',
          customer_instagram: null,
          delivery_branch_found: null,
        },
      ]),
    };
    const controller = buildController(prisma, {} as any, {} as any, {} as any);

    const res: any = await controller.getOrderById(orderRow.id);

    expect(res.id).toBe(orderRow.id);
    expect(res.shippingCarrier).toBe('shalom');
    expect(res.shippingSecurityCode).toBe('PTT7');
    expect(res.shippingShalomClave).toBe('4821');
    expect(res.shalomClave).toBe('4821');
    expect(res.customerPhone).toBe('987654321');
    expect(res.customerProvince).toBe('Lima');
    expect(res.salesChannel).toBe('Instagram');
    expect(res.sellerName).toBe('@samir.fuse');
  });

  it('devuelve shippingShalomClave en null cuando no existe clave registrada', async () => {
    const prisma: any = {
      orderJournal: {
        findFirst: jest.fn().mockResolvedValue(orderRow),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    const controller = buildController(prisma, {} as any, {} as any, {} as any);

    const res: any = await controller.getOrderById(orderRow.id);

    expect(res.shippingShalomClave).toBeNull();
    expect(res.shalomClave).toBeNull();
  });

  it('lanza ORDER_NOT_FOUND cuando el pedido no existe', async () => {
    const prisma: any = {
      orderJournal: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      $queryRaw: jest.fn(),
    };
    const controller = buildController(prisma, {} as any, {} as any, {} as any);

    await expect(controller.getOrderById('missing-order')).rejects.toThrow('ORDER_NOT_FOUND');
  });
});

describe('SalesController.updateCustomer (T18 / S18 — edición de datos del pedido)', () => {
  const actor: any = { id: 'user-1', fullName: 'Samir Admin', role: 'Ow' };
  const baseOrder = {
    id: '22222222-2222-4222-8222-222222221750',
    shopifyOrderId: '6190999999',
    orderNumber: '#1750',
    bsaleDocumentId: 18055,
    customerDniRuc: '72471355',
    customerName: 'Cliente Original',
  };

  it('actualiza nombre, DNI/RUC y campos de contacto SQL, escribe auditoría y devuelve los campos actualizados', async () => {
    const order = { ...baseOrder, bsaleDocumentId: null };
    const prisma: any = {
      orderJournal: {
        findFirst: jest.fn().mockResolvedValue(order),
        update: jest.fn().mockImplementation(async ({ data }: any) => ({
          ...order,
          ...data,
        })),
      },
      $queryRaw: jest.fn().mockResolvedValue([
        {
          customer_phone: '900000001',
          customer_address: 'Dir previa',
          customer_district: 'Rimac',
          customer_province: 'Lima',
        },
      ]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-t18' }) },
    };
    const controller = buildController(prisma, {} as any, {} as any, {} as any);

    const res: any = await controller.updateCustomer(
      baseOrder.id,
      {
        customerName: '  Ana   Lucía Torres  ',
        customerDniRuc: '71234567',
        customerPhone: '+51 987654321',
        customerAddress: 'Av. Universitaria 456',
        customerDistrict: 'Los Olivos',
        customerProvince: 'Lima',
      },
      actor,
      { ip: '10.0.0.5' } as any,
    );

    expect(prisma.orderJournal.update).toHaveBeenCalledWith({
      where: { id: baseOrder.id },
      data: {
        customerName: 'Ana Lucía Torres',
        customerDniRuc: '71234567',
        customerDocumentNumber: '71234567',
        customerDocumentType: 'DNI',
      },
    });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actionCode: 'CUSTOMER_DATA_UPDATED',
        targetRef: baseOrder.id,
        ipAddress: '10.0.0.5',
      }),
    });
    expect(res).toMatchObject({
      id: baseOrder.id,
      customerName: 'Ana Lucía Torres',
      customerDniRuc: '71234567',
      customerDocument: '71234567',
      customerPhone: '+51 987654321',
      customerAddress: 'Av. Universitaria 456',
      customerDistrict: 'Los Olivos',
      customerProvince: 'Lima',
    });
  });

  it('acepta customerDocument como alias de DNI/RUC y actualización parcial sin exigir todos los campos', async () => {
    const order = { ...baseOrder, bsaleDocumentId: null };
    const prisma: any = {
      orderJournal: {
        findFirst: jest.fn().mockResolvedValue(order),
        update: jest.fn().mockImplementation(async ({ data }: any) => ({
          ...order,
          ...data,
        })),
      },
      $queryRaw: jest.fn().mockResolvedValue([
        {
          customer_phone: '900000001',
          customer_address: 'Av. Antigua 10',
          customer_district: 'Comas',
          customer_province: 'Lima',
        },
      ]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-t18-partial' }) },
    };
    const controller = buildController(prisma, {} as any, {} as any, {} as any);

    const res: any = await controller.updateCustomer(
      baseOrder.id,
      {
        customerDocument: '20123456789',
        customerProvince: 'Callao',
      },
      actor,
    );

    expect(prisma.orderJournal.update).toHaveBeenCalledWith({
      where: { id: baseOrder.id },
      data: {
        customerDniRuc: '20123456789',
        customerDocumentNumber: '20123456789',
        customerDocumentType: 'RUC',
      },
    });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(res.customerDniRuc).toBe('20123456789');
    expect(res.customerProvince).toBe('Callao');
    expect(res.customerPhone).toBe('900000001');
  });

  it('bloquea (409) el cambio de DNI/RUC cuando la orden ya tiene comprobante BSale emitido', async () => {
    const prisma: any = {
      orderJournal: {
        findFirst: jest.fn().mockResolvedValue(baseOrder),
        update: jest.fn(),
      },
      $executeRaw: jest.fn(),
    };
    const controller = buildController(prisma, {} as any, {} as any, {} as any);

    await expect(
      controller.updateCustomer(baseOrder.id, { customerDniRuc: '71234567' }, actor),
    ).rejects.toThrow(/CUSTOMER_DOCUMENT_LOCKED_BY_BSALE_DOCUMENT/);
    expect(prisma.orderJournal.update).not.toHaveBeenCalled();
  });

  it('permite editar nombre y contacto (mismo DNI/RUC) aunque la orden ya tenga comprobante BSale', async () => {
    const prisma: any = {
      orderJournal: {
        findFirst: jest.fn().mockResolvedValue(baseOrder),
        update: jest.fn().mockImplementation(async ({ data }: any) => ({
          ...baseOrder,
          ...data,
        })),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-same-doc' }) },
    };
    const controller = buildController(prisma, {} as any, {} as any, {} as any);

    const res: any = await controller.updateCustomer(
      baseOrder.id,
      { customerDniRuc: baseOrder.customerDniRuc, customerName: 'Cliente Corregido' },
      actor,
    );

    expect(prisma.orderJournal.update).toHaveBeenCalledWith({
      where: { id: baseOrder.id },
      data: {
        customerName: 'Cliente Corregido',
        customerDniRuc: baseOrder.customerDniRuc,
        customerDocumentNumber: baseOrder.customerDniRuc,
        customerDocumentType: 'DNI',
      },
    });
    expect(res.customerName).toBe('Cliente Corregido');
  });

  it('rechaza payloads inválidos (DNI inválido, nombre inválido, teléfono inválido, cuerpo vacío y orden inexistente)', async () => {
    const prisma: any = {
      orderJournal: {
        findFirst: jest.fn().mockResolvedValue(baseOrder),
        update: jest.fn(),
      },
      $executeRaw: jest.fn(),
    };
    const controller = buildController(prisma, {} as any, {} as any, {} as any);

    await expect(controller.updateCustomer(baseOrder.id, {}, actor)).rejects.toThrow(
      'NO_UPDATABLE_FIELDS',
    );
    await expect(
      controller.updateCustomer(baseOrder.id, { customerDniRuc: '00000000' }, actor),
    ).rejects.toThrow('CLIENT_DNI_INVALID');
    await expect(
      controller.updateCustomer(baseOrder.id, { customerName: '12345' }, actor),
    ).rejects.toThrow('CLIENT_NAME_MISSING');
    await expect(
      controller.updateCustomer(baseOrder.id, { customerPhone: 'abc' }, actor),
    ).rejects.toThrow('INVALID_CUSTOMER_PHONE');

    prisma.orderJournal.findFirst.mockResolvedValueOnce(null);
    await expect(
      controller.updateCustomer('nonexistent-id', { customerPhone: '987654321' }, actor),
    ).rejects.toThrow('ORDER_NOT_FOUND');

    expect(prisma.orderJournal.update).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('T32: updateCustomer persiste salesChannel y sellerName en orders_journal y los devuelve', async () => {
    const prisma: any = {
      orderJournal: {
        findFirst: jest.fn().mockResolvedValue(baseOrder),
        update: jest.fn(),
      },
      $queryRaw: jest.fn().mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        // Fila COMPLETA que relee writeTypedState (contract §4.2).
        if (sql.includes('FROM orders_journal WHERE id =')) {
          return [{ ...baseOrder, salesId: (baseOrder as any).salesId ?? 'SALES-T32' }];
        }
        return [
          {
            customer_phone: '987654321',
            customer_address: 'Av. Los Olivos 100',
            customer_district: 'Los Olivos',
            customer_province: 'Lima',
            sales_channel: 'WhatsApp',
            seller_name: 'previo',
          },
        ];
      }),
      $executeRaw: jest.fn().mockResolvedValue(1),
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-t32' }) },
      order: {
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({}),
        upsert: jest
          .fn()
          .mockImplementation(async (args: any) => ({ id: 'typed-t32', ...args?.create })),
      },
      orderShipment: {
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({}),
        upsert: jest.fn().mockResolvedValue({}),
      },
    };
    const controller = buildController(prisma, {} as any, {} as any, {} as any);

    const res: any = await controller.updateCustomer(
      baseOrder.id,
      {
        salesChannel: 'TikTok',
        sellerName: '@usuario.tiktok',
      } as any,
      actor,
    );

    // Contract §4.2: el legado SOLO conserva la keep-list customer_phone;
    // sales_channel/seller_name son columnas dropeadas.
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const sql = prisma.$executeRaw.mock.calls[0][0].join('?');
    expect(sql).toContain('customer_phone');
    expect(sql).not.toMatch(/sales_channel|seller_name/);
    // Tipado: social con los MISMOS valores (§2.1).
    expect(prisma.order.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          salesChannel: 'TikTok',
          customerSocialHandle: '@usuario.tiktok',
        }),
      }),
    );
    expect(res.salesChannel).toBe('TikTok');
    expect(res.sellerName).toBe('@usuario.tiktok');
    expect(res.customerPhone).toBe('987654321');
  });
});

describe('SalesController.getCronStatus (T36 / S32-API — countdown BSale sync)', () => {
  it('devuelve bsaleSync desde SalesBsalePollingScheduler cuando está inyectado', () => {
    const mockBsalePolling: any = {
      getCronStatus: jest.fn().mockReturnValue({
        cronExpression: '*/5 * * * *',
        intervalMs: 300_000,
        lastRunAt: '2026-12-05T14:00:00.000Z',
        nextRunAt: '2026-12-05T14:05:00.000Z',
        serverTime: '2026-12-05T14:02:30.000Z',
      }),
    };
    const controller = buildController(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      undefined,
      mockBsalePolling,
    );

    const res = (controller as any).getCronStatus();

    expect(mockBsalePolling.getCronStatus).toHaveBeenCalledTimes(1);
    expect(res).toEqual({
      bsaleSync: {
        cronExpression: '*/5 * * * *',
        intervalMs: 300_000,
        lastRunAt: '2026-12-05T14:00:00.000Z',
        nextRunAt: '2026-12-05T14:05:00.000Z',
      },
      serverTime: '2026-12-05T14:02:30.000Z',
    });
  });

  it('devuelve un fallback válido con computeNextCronRun cuando bsalePolling no está inyectado', () => {
    const controller = buildController({} as any, {} as any, {} as any, {} as any);

    const res = (controller as any).getCronStatus();

    expect(res.bsaleSync.cronExpression).toBeTruthy();
    expect(res.bsaleSync.intervalMs).toBeGreaterThan(0);
    expect(res.bsaleSync.lastRunAt).toBeNull();
    expect(new Date(res.bsaleSync.nextRunAt).getTime()).toBeGreaterThan(
      new Date(res.serverTime).getTime(),
    );
  });
});

describe('SalesController.getReviewQueueCount — GET /sales/review-queue/count (T42)', () => {
  it('delega en el caso de uso de conteo y responde {count} sin descargar la cola', async () => {
    const data: any = {
      orderJournal: {
        count: jest.fn().mockResolvedValue(4),
        findMany: jest.fn(),
      },
    };
    const controller = buildController(data);

    await expect(controller.getReviewQueueCount()).resolves.toEqual({ count: 4 });
    expect(data.orderJournal.count).toHaveBeenCalledTimes(1);
    expect(data.orderJournal.count).toHaveBeenCalledWith({
      where: { state: OrderState.REVIEW_REQUIRED },
    });
    // T42: el badge jamás debe recibir filas — solo el conteo.
    expect(data.orderJournal.findMany).not.toHaveBeenCalled();
  });
});

describe('R2.7 — PII de cliente acotado por rol (GET /sales/orders y GET /sales/review-queue)', () => {
  const PII_FIELDS = [
    'customerDniRuc',
    'customerPhone',
    'customerAddress',
    'customerDistrict',
    'customerProvince',
    'customerInstagram',
  ];

  /** Respuesta real de GET /sales/orders: la consume /overview de TODOS los roles. */
  const ordersBody = {
    metrics: { total: 1, shippingCount: 1, pickupCount: 0 },
    items: [
      {
        id: 'uuid-1',
        orderNumber: '#1842',
        customerName: 'María Fernanda Ríos',
        customerDniRuc: '72849102',
        customerPhone: '+51 987 654 321',
        customerAddress: 'Av. Los Rosales 123',
        customerDistrict: 'Los Olivos',
        customerProvince: 'Lima',
        customerInstagram: '@maria',
      },
    ],
  };

  /**
   * Ejecuta el handler con la cadena de interceptores que Nest monta desde la
   * metadata `@UseInterceptors` (el mismo pipeline que ve el HTTP real).
   */
  async function respondAs(role: string, handler: Function, body: unknown) {
    const interceptors = ((Reflect.getMetadata(INTERCEPTORS_METADATA, handler) as any[]) || []).map(
      (Interceptor) => new Interceptor(),
    );
    const context = {
      switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
    } as any;
    const chain = interceptors.reduceRight<any>(
      (next, interceptor) => ({ handle: () => interceptor.intercept(context, next) }),
      { handle: () => of(body) },
    );
    return lastValueFrom(chain.handle());
  }

  it('CATALOG no recibe los campos PII de cliente en GET /sales/orders', async () => {
    const res: any = await respondAs(
      UserRole.CATALOG,
      SalesController.prototype.getOrders,
      ordersBody,
    );

    for (const field of PII_FIELDS) {
      expect(res.items[0]).not.toHaveProperty(field);
    }
    // El /overview de CATALOG sigue intacto: nombre y KPIs no son PII acotado.
    expect(res.items[0].customerName).toBe('María Fernanda Ríos');
    expect(res.items[0].orderNumber).toBe('#1842');
    expect(res.metrics).toEqual(ordersBody.metrics);
  });

  it('CATALOG no recibe los campos PII de cliente en GET /sales/review-queue', async () => {
    const res: any = await respondAs(
      UserRole.CATALOG,
      SalesController.prototype.getReviewQueue,
      [ordersBody.items[0]],
    );

    expect(res).toHaveLength(1);
    for (const field of PII_FIELDS) {
      expect(res[0]).not.toHaveProperty(field);
    }
    expect(res[0].customerName).toBe('María Fernanda Ríos');
  });

  it('Sa/Ow/Op siguen recibiendo el PII completo (operación diaria intacta)', async () => {
    for (const role of [UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.OPERATOR]) {
      const res: any = await respondAs(role, SalesController.prototype.getOrders, ordersBody);

      expect(res.items[0]).toMatchObject({
        customerDniRuc: '72849102',
        customerPhone: '+51 987 654 321',
        customerAddress: 'Av. Los Rosales 123',
        customerDistrict: 'Los Olivos',
        customerProvince: 'Lima',
        customerInstagram: '@maria',
      });
    }
  });
});
