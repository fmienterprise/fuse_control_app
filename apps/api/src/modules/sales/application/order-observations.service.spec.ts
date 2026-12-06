import { BadRequestException, NotFoundException } from '@nestjs/common';
import { OrderObservationsService } from './order-observations.service';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';

/**
 * HU-009 — Observaciones de pedido sincronizadas con BSale (TDD Suite).
 * Samir: "SI LA OBSERVACIÓN MENCIONA UNIR O COMBINAR PEDIDOS, TIENE QUE SALIR
 * DESTACADA EN ROJO."
 */
describe('OrderObservationsService (TDD Suite — HU-009 observaciones de pedido)', () => {
  let service: OrderObservationsService;
  let prismaMock: any;
  let auditMock: jest.Mocked<AuditLogWriter>;
  let shipmentsMock: { listShipments: jest.Mock };
  let erpMock: {
    fetchOfficeStocks: jest.Mock;
    fetchVariantPrices: jest.Mock;
    fetchStockHistory: jest.Mock;
    emitSalesDocument: jest.Mock;
    resolveOrCreateClient: jest.Mock;
    addDocumentComment: jest.Mock;
    addClientNote: jest.Mock;
    readDocumentObservations: jest.Mock;
    readClientNote: jest.Mock;
  };

  const author = {
    id: 'user-uuid-1',
    email: 'samir@fuseapprl.com',
    fullName: 'Samir (Dirección FUSE)',
    role: 'Ow' as any,
  };

  const existingOrder = {
    id: 'order-uuid-1',
    orderNumber: '#1727',
    customerDniRuc: '72188944',
  };

  const createdRow = {
    id: 'obs-uuid-1',
    orderId: 'order-uuid-1',
    authorName: 'Samir (Dirección FUSE)',
    authorRole: 'Ow',
    text: 'Unir el pedido 100 con el 101',
    kind: 'UNIR_PEDIDOS',
    createdAt: new Date('2026-11-21T10:00:00.000Z'),
  };

  beforeEach(() => {
    prismaMock = {
      orderJournal: {
        findUnique: jest.fn().mockResolvedValue(existingOrder),
      },
      orderObservation: {
        create: jest.fn().mockResolvedValue(createdRow),
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(createdRow),
        delete: jest.fn().mockResolvedValue(createdRow),
      },
      auditLog: {
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    auditMock = {
      write: jest.fn().mockResolvedValue({ id: 'audit-1' }),
    } as any;
    shipmentsMock = {
      listShipments: jest.fn().mockResolvedValue({ total: 0, items: [] }),
    };
    erpMock = {
      fetchOfficeStocks: jest.fn().mockResolvedValue([]),
      fetchVariantPrices: jest.fn().mockResolvedValue([]),
      fetchStockHistory: jest.fn().mockResolvedValue([]),
      emitSalesDocument: jest.fn(),
      resolveOrCreateClient: jest.fn(),
      addDocumentComment: jest.fn().mockResolvedValue(undefined),
      addClientNote: jest.fn().mockResolvedValue({
        clientId: 9012,
        note: '[FUSE 23/11/2026] Cliente solicita cambiar el día de entrega',
      }),
      readDocumentObservations: jest.fn().mockResolvedValue({
        comment: null,
        attributes: [],
      }),
      readClientNote: jest.fn().mockResolvedValue({ clientId: 9012, note: null }),
    };
    service = new OrderObservationsService(prismaMock, auditMock, shipmentsMock as any, erpMock);
  });

  it('clasifica UNIR_PEDIDOS cuando el texto menciona "unir" (sin distinguir mayúsculas)', async () => {
    prismaMock.orderObservation.create.mockResolvedValueOnce({
      ...createdRow,
      text: 'Unir el pedido 100 con el 101',
      kind: 'UNIR_PEDIDOS',
    });

    const result = await service.create(
      'order-uuid-1',
      'Unir el pedido 100 con el 101',
      author,
    );

    expect(prismaMock.orderObservation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orderId: 'order-uuid-1',
        authorName: 'Samir (Dirección FUSE)',
        authorRole: 'Ow',
        text: 'Unir el pedido 100 con el 101',
        kind: 'UNIR_PEDIDOS',
      }),
    });
    expect(result.kind).toBe('UNIR_PEDIDOS');
  });

  it('clasifica OTRO cuando el texto no menciona unir ni combinar', async () => {
    prismaMock.orderObservation.create.mockResolvedValueOnce({
      ...createdRow,
      text: 'Cliente pide factura a nombre de la empresa',
      kind: 'OTRO',
    });

    const result = await service.create(
      'order-uuid-1',
      'Cliente pide factura a nombre de la empresa',
      author,
    );

    expect(prismaMock.orderObservation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ kind: 'OTRO' }),
    });
    expect(result.kind).toBe('OTRO');
  });

  it('ignora acentos y mayúsculas: "COMBINAR" y "Únir" también clasifican como UNIR_PEDIDOS', async () => {
    await service.create('order-uuid-1', 'COMBINAR los paquetes 100 y 101', author);
    expect(prismaMock.orderObservation.create).toHaveBeenLastCalledWith({
      data: expect.objectContaining({ kind: 'UNIR_PEDIDOS' }),
    });

    await service.create('order-uuid-1', 'Únir el pedido 1727 con el 1728', author);
    expect(prismaMock.orderObservation.create).toHaveBeenLastCalledWith({
      data: expect.objectContaining({ kind: 'UNIR_PEDIDOS' }),
    });
  });

  it('escribe una entrada de auditoría OBSERVATION_ADDED apuntando al pedido', async () => {
    await service.create('order-uuid-1', 'Unir el pedido 100 con el 101', author);

    expect(auditMock.write).toHaveBeenCalledTimes(1);
    expect(auditMock.write).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-uuid-1',
        actorRole: 'Ow',
        actionCode: 'OBSERVATION_ADDED',
        targetRef: 'order-uuid-1',
        payloadDiff: expect.objectContaining({
          text: 'Unir el pedido 100 con el 101',
          kind: 'UNIR_PEDIDOS',
        }),
      }),
    );
  });

  it('rechaza el guardado sin texto', async () => {
    await expect(service.create('order-uuid-1', '   ', author)).rejects.toThrow(
      BadRequestException,
    );
    expect(prismaMock.orderObservation.create).not.toHaveBeenCalled();
    expect(auditMock.write).not.toHaveBeenCalled();
  });

  it('rechaza observaciones para un pedido inexistente', async () => {
    prismaMock.orderJournal.findUnique.mockResolvedValueOnce(null);

    await expect(
      service.create('order-uuid-404', 'Alguna observación', author),
    ).rejects.toThrow(NotFoundException);
    expect(prismaMock.orderObservation.create).not.toHaveBeenCalled();
  });

  it('lista las observaciones del pedido ordenadas por fecha descendente', async () => {
    prismaMock.orderObservation.findMany.mockResolvedValueOnce([createdRow]);

    const items = await service.list('order-uuid-1');

    expect(prismaMock.orderObservation.findMany).toHaveBeenCalledWith({
      where: { orderId: 'order-uuid-1' },
      orderBy: { createdAt: 'desc' },
    });
    expect(items).toEqual([
      {
        id: 'obs-uuid-1',
        text: 'Unir el pedido 100 con el 101',
        kind: 'UNIR_PEDIDOS',
        authorName: 'Samir (Dirección FUSE)',
        createdAt: createdRow.createdAt,
      },
    ]);
  });

  describe('Espejo de observaciones hacia BSale (HU-004 espejo desde ahora)', () => {
    it('espeja la observación al REGISTRO del cliente y audita OBSERVATION_MIRRORED_CLIENT (T24)', async () => {
      prismaMock.orderJournal.findUnique.mockResolvedValueOnce({
        ...existingOrder,
        bsaleDocumentId: 65930,
      });
      erpMock.addClientNote.mockResolvedValueOnce({
        clientId: 7212,
        note: '[FUSE 23/11/2026] Cliente solicita cambiar el día de entrega',
      });

      await service.create('order-uuid-1', 'Cliente solicita cambiar el día de entrega', author);

      // El documento emitido NO es editable en la instancia (400 «not
      // editable», verificado en vivo): la traza post-emisión va al cliente.
      expect(erpMock.addClientNote).toHaveBeenCalledTimes(1);
      expect(erpMock.addClientNote).toHaveBeenCalledWith(
        '72188944',
        'Cliente solicita cambiar el día de entrega',
      );
      expect(erpMock.addDocumentComment).not.toHaveBeenCalled();
      expect(auditMock.write).toHaveBeenCalledWith(
        expect.objectContaining({
          actionCode: 'OBSERVATION_MIRRORED_CLIENT',
          targetRef: 'order-uuid-1',
          payloadDiff: expect.objectContaining({
            clientId: 7212,
            note: expect.stringContaining('[FUSE 23/11/2026]'),
            bsaleDocumentId: 65930,
          }),
        }),
      );
    });

    it('registra "espejo pendiente de emisión" y no llama a BSale si el pedido aún no tiene documento', async () => {
      prismaMock.orderObservation.create.mockResolvedValueOnce({
        ...createdRow,
        text: 'Observación antes de emitir',
      });

      const result = await service.create('order-uuid-1', 'Observación antes de emitir', author);

      expect(result.text).toBe('Observación antes de emitir');
      expect(erpMock.addClientNote).not.toHaveBeenCalled();
      expect(erpMock.addDocumentComment).not.toHaveBeenCalled();
    });

    it('NUNCA hace fallar el guardado local si el espejo al cliente falla (audita y sigue)', async () => {
      prismaMock.orderJournal.findUnique.mockResolvedValueOnce({
        ...existingOrder,
        bsaleDocumentId: 65930,
      });
      erpMock.addClientNote.mockRejectedValueOnce(
        new Error('COMMENT_MIRROR_FAILED: PUT /clients/9012.json → 400 bad request'),
      );

      const result = await service.create('order-uuid-1', 'Observación con espejo caído', author);

      expect(result.id).toBe('obs-uuid-1');
      expect(prismaMock.orderObservation.create).toHaveBeenCalledTimes(1);
      expect(auditMock.write).toHaveBeenCalledWith(
        expect.objectContaining({
          actionCode: 'OBSERVATION_MIRROR_FAILED',
          targetRef: 'order-uuid-1',
          payloadDiff: expect.objectContaining({
            text: 'Observación con espejo caído',
            bsaleDocumentId: 65930,
            error: expect.stringContaining('COMMENT_MIRROR_FAILED'),
          }),
        }),
      );
    });
  });

  describe('DELETE de observaciones (borrado duro + auditoría)', () => {
    it('elimina la fila de forma dura y audita OBSERVATION_DELETED con el texto borrado', async () => {
      const removed = await service.remove('order-uuid-1', 'obs-uuid-1', author, '127.0.0.1');

      expect(prismaMock.orderObservation.findFirst).toHaveBeenCalledWith({
        where: { id: 'obs-uuid-1', orderId: 'order-uuid-1' },
      });
      expect(prismaMock.orderObservation.delete).toHaveBeenCalledWith({
        where: { id: 'obs-uuid-1' },
      });
      expect(auditMock.write).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-uuid-1',
          actorRole: 'Ow',
          actionCode: 'OBSERVATION_DELETED',
          targetRef: 'order-uuid-1',
          payloadDiff: expect.objectContaining({
            obsId: 'obs-uuid-1',
            text: 'Unir el pedido 100 con el 101',
          }),
          ipAddress: '127.0.0.1',
        }),
      );
      expect(removed).toEqual({ id: 'obs-uuid-1', text: 'Unir el pedido 100 con el 101' });
    });

    it('rechaza con 404 si la observación no pertenece al pedido y no borra nada', async () => {
      prismaMock.orderObservation.findFirst.mockResolvedValueOnce(null);

      await expect(
        service.remove('order-uuid-1', 'obs-ajena', author),
      ).rejects.toThrow(NotFoundException);

      expect(prismaMock.orderObservation.delete).not.toHaveBeenCalled();
      expect(auditMock.write).not.toHaveBeenCalled();
    });

    it('rechaza con 404 si el pedido no existe', async () => {
      prismaMock.orderJournal.findUnique.mockResolvedValueOnce(null);

      await expect(
        service.remove('order-uuid-404', 'obs-uuid-1', author),
      ).rejects.toThrow(NotFoundException);

      expect(prismaMock.orderObservation.delete).not.toHaveBeenCalled();
    });
  });
});

/**
 * HU-009 CA-1 — Dirección de LECTURA (hoy solo escribíamos el espejo):
 * importar las notas/comentarios escritos en BSale y mostrarlos en el
 * historial marcados como «Nota en BSale», con auditoría de quién y cuándo.
 *
 * Reglas de honestidad:
 *  · Error de BSale → estado de hueco (502 «No se pudo leer BSale ahora»)
 *    y CERO filas nuevas: jamás se copia algo viejo como si fuera nuevo.
 *  · Nunca se importa el eco de lo que FUSE ya escribió (prefijo [FUSE …],
 *    comentario «OBSERVACIONES: …» o texto idéntico a una observación local).
 *  · Todo lo importado queda auditado (OBSERVATION_IMPORTED_FROM_BSALE).
 */
describe('HU-009 CA-1 — Lectura de observaciones DESDE BSale', () => {
  let prisma: any;
  let audit: any;
  let erp: any;
  let service: OrderObservationsService;

  const author = {
    id: 'user-uuid-9',
    email: 'samir@fuseapprl.com',
    fullName: 'Samir (Dirección FUSE)',
    role: 'Ow' as any,
  };

  const orderRow = (overrides: Record<string, unknown> = {}) => ({
    id: 'order-uuid-1',
    orderNumber: '#1727',
    customerDniRuc: '72188944',
    bsaleDocumentId: 65930 as number | null,
    createdAt: new Date('2026-11-10T10:00:00.000Z'),
    ...overrides,
  });

  beforeEach(() => {
    prisma = {
      orderJournal: { findUnique: jest.fn().mockResolvedValue(orderRow()) },
      orderObservation: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockImplementation(async (args: any) => ({
          id: 'obs-new',
          createdAt: new Date('2026-11-24T12:00:00.000Z'),
          ...args.data,
        })),
      },
      auditLog: { findMany: jest.fn().mockResolvedValue([]) },
    };
    audit = { write: jest.fn().mockResolvedValue({ id: 'audit-1' }) };
    erp = {
      readDocumentObservations: jest.fn().mockResolvedValue({ comment: null, attributes: [] }),
      readClientNote: jest.fn().mockResolvedValue({ clientId: 9012, note: null }),
    };
    service = new OrderObservationsService(
      prisma,
      audit,
      { listShipments: jest.fn().mockResolvedValue({ total: 0, items: [] }) } as any,
      erp as any,
    );
  });

  it('importa una nota NUEVA del cliente BSale como «Nota en BSale» y la audita', async () => {
    erp.readClientNote.mockResolvedValue({
      clientId: 9012,
      note: '[FUSE 23/11/2026] Texto que FUSE ya escribió\nCliente pide cambiar la dirección de entrega',
    });

    const result = await service.importFromBsale('order-uuid-1', author, '127.0.0.1');

    expect(erp.readDocumentObservations).toHaveBeenCalledWith(65930);
    expect(erp.readClientNote).toHaveBeenCalledWith('72188944');
    expect(prisma.orderObservation.create).toHaveBeenCalledTimes(1);
    expect(prisma.orderObservation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orderId: 'order-uuid-1',
        authorName: 'Nota en BSale',
        authorRole: 'BSale',
        kind: 'NOTA_BSALE',
        text: 'Cliente pide cambiar la dirección de entrega',
      }),
    });
    expect(result.imported).toHaveLength(1);
    expect(result.imported[0]).toEqual(
      expect.objectContaining({ text: 'Cliente pide cambiar la dirección de entrega' }),
    );
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-uuid-9',
        actorRole: 'Ow',
        actionCode: 'OBSERVATION_IMPORTED_FROM_BSALE',
        targetRef: 'order-uuid-1',
        ipAddress: '127.0.0.1',
      }),
    );
  });

  it('NO reimporta el eco de FUSE ni duplica notas ya importadas', async () => {
    prisma.orderObservation.findMany.mockResolvedValue([
      {
        id: 'obs-1',
        orderId: 'order-uuid-1',
        text: 'Entregar en recepción',
        authorName: 'Samir (Dirección FUSE)',
        kind: 'OTRO',
        createdAt: new Date('2026-11-20T10:00:00.000Z'),
      },
      {
        id: 'obs-2',
        orderId: 'order-uuid-1',
        text: 'Cliente pide factura',
        authorName: 'Nota en BSale',
        kind: 'NOTA_BSALE',
        createdAt: new Date('2026-11-23T09:00:00.000Z'),
      },
    ]);
    erp.readDocumentObservations.mockResolvedValue({
      comment: 'OBSERVACIONES: Entregar en recepción — Samir 20/11/2026',
      attributes: [
        { name: 'OBSERVACIONES', value: 'OBSERVACIONES: Entregar en recepción — Samir 20/11/2026' },
        { name: 'CELULAR', value: '987654321' },
      ],
    });
    erp.readClientNote.mockResolvedValue({
      clientId: 9012,
      note: '[FUSE 23/11/2026] Entregar en recepción\nCliente pide factura',
    });

    const result = await service.importFromBsale('order-uuid-1', author);

    expect(prisma.orderObservation.create).not.toHaveBeenCalled();
    expect(result.imported).toHaveLength(0);
    expect(audit.write).not.toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: 'OBSERVATION_IMPORTED_FROM_BSALE' }),
    );
  });

  describe('S5 — observaciones del documento BSale (web boleta)', () => {
    const DOC_OBSERVATION = 'Entregar con boleta, cliente recoge el sábado';
    const documentWithObservation = {
      comment: null,
      attributes: [
        { name: 'Observaciones del Documento web boleta - t nº 6235', value: DOC_OBSERVATION },
        { name: 'CELULAR', value: '987654321' },
      ],
    };

    it('importa la observación del documento BSale y NO los demás atributos', async () => {
      erp.readDocumentObservations.mockResolvedValue(documentWithObservation);

      const result = await service.importFromBsale('order-uuid-1', author);

      expect(result.imported.map((i) => i.text)).toEqual([DOC_OBSERVATION]);
      expect(prisma.orderObservation.create).toHaveBeenCalledTimes(1);
    });

    it('re-importar (reabrir detalle / reintentar) no duplica la observación del documento', async () => {
      erp.readDocumentObservations.mockResolvedValue(documentWithObservation);
      const store: any[] = [];
      prisma.orderObservation.findMany.mockImplementation(async () => [...store]);
      prisma.orderObservation.create.mockImplementation(async (args: any) => {
        const row = { id: `obs-${store.length + 1}`, createdAt: new Date(), ...args.data };
        store.push(row);
        return row;
      });

      const first = await service.importFromBsale('order-uuid-1', author);
      const second = await service.importFromBsale('order-uuid-1', author);
      const third = await service.importFromBsale('order-uuid-1', author);

      expect(first.imported).toHaveLength(1);
      expect(second.imported).toHaveLength(0);
      expect(third.imported).toHaveLength(0);
      expect(store).toHaveLength(1);
    });
  });

  it('BSale no responde → 502 «No se pudo leer BSale ahora» y NO copia nada como nuevo', async () => {
    erp.readDocumentObservations.mockRejectedValue(
      new Error('BSALE_READ_FAILED: BSALE_HTTP_ERROR: 429 too many requests'),
    );

    await expect(service.importFromBsale('order-uuid-1', author)).rejects.toThrow(
      'No se pudo leer BSale ahora',
    );
    expect(prisma.orderObservation.create).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('pedido sin documento ni DNI en BSale → 400 honesto (nada que leer)', async () => {
    prisma.orderJournal.findUnique.mockResolvedValue(
      orderRow({ bsaleDocumentId: null, customerDniRuc: '' }),
    );

    await expect(service.importFromBsale('order-uuid-1', author)).rejects.toThrow(
      BadRequestException,
    );
    expect(erp.readDocumentObservations).not.toHaveBeenCalled();
    expect(erp.readClientNote).not.toHaveBeenCalled();
    expect(prisma.orderObservation.create).not.toHaveBeenCalled();
  });

  it('pedido sin documento (aún no emitido) lee SOLO la nota del cliente', async () => {
    prisma.orderJournal.findUnique.mockResolvedValue(orderRow({ bsaleDocumentId: null }));
    erp.readClientNote.mockResolvedValue({
      clientId: 9012,
      note: 'Cliente solicita cambio de horario',
    });

    const result = await service.importFromBsale('order-uuid-1', author);

    expect(erp.readDocumentObservations).not.toHaveBeenCalled();
    expect(erp.readClientNote).toHaveBeenCalledWith('72188944');
    expect(result.imported).toHaveLength(1);
  });

  it('CLIENT_NOT_FOUND no es fallo de lectura: responde sin importar (estado honesto)', async () => {
    erp.readClientNote.mockRejectedValue(
      new Error('CLIENT_NOT_FOUND: ningún cliente con código «72188944»'),
    );

    const result = await service.importFromBsale('order-uuid-1', author);

    expect(result.imported).toHaveLength(0);
    expect(prisma.orderObservation.create).not.toHaveBeenCalled();
  });

  it('el historial marca la nota importada como origen «BSale» y quién: «Nota en BSale»', async () => {
    prisma.orderObservation.findMany.mockResolvedValue([
      {
        id: 'obs-2',
        orderId: 'order-uuid-1',
        text: 'Cliente pide factura',
        authorName: 'Nota en BSale',
        kind: 'NOTA_BSALE',
        createdAt: new Date('2026-11-23T09:00:00.000Z'),
      },
    ]);

    const events = await service.history('order-uuid-1');

    const entry = events.find((e) => e.what === 'Cliente pide factura');
    expect(entry).toBeDefined();
    expect(entry?.source).toBe('BSale');
    expect(entry?.who).toBe('Nota en BSale');
  });
});

describe('S6 — createFromShopify (nota de Shopify como observación)', () => {
  let service: OrderObservationsService;
  let prisma: any;
  let audit: { write: jest.Mock };
  let erp: { addClientNote: jest.Mock; addDocumentComment: jest.Mock };

  beforeEach(() => {
    prisma = {
      orderJournal: { findUnique: jest.fn().mockResolvedValue({ id: 'order-1', customerDniRuc: '72188944' }) },
      orderObservation: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'obs-s1' }),
      },
    };
    audit = { write: jest.fn().mockResolvedValue({ id: 'a1' }) };
    erp = { addClientNote: jest.fn(), addDocumentComment: jest.fn() };
    service = new OrderObservationsService(prisma, audit as any, { listShipments: jest.fn() } as any, erp as any);
  });

  it('crea la observación con fuente Shopify, la audita y NO la espeja a BSale', async () => {
    const res = await service.createFromShopify('order-1', '  Entregar por la tarde ');

    expect(res).toEqual({ created: true, observationId: 'obs-s1' });
    expect(prisma.orderObservation.create).toHaveBeenCalledWith({
      data: {
        orderId: 'order-1',
        authorName: 'Shopify',
        authorRole: 'Shopify',
        text: 'Entregar por la tarde',
        kind: 'NOTA_SHOPIFY',
      },
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'OBSERVATION_ADDED',
        payloadDiff: expect.objectContaining({ source: 'SHOPIFY' }),
      }),
    );
    expect(erp.addClientNote).not.toHaveBeenCalled();
    expect(erp.addDocumentComment).not.toHaveBeenCalled();
  });

  it('una nota vacía no crea nada', async () => {
    expect(await service.createFromShopify('order-1', '   ')).toEqual({ created: false });
    expect(prisma.orderObservation.create).not.toHaveBeenCalled();
  });

  it('no duplica la misma nota de Shopify', async () => {
    prisma.orderObservation.findFirst.mockResolvedValueOnce({ id: 'obs-old' });

    const res = await service.createFromShopify('order-1', 'Entregar por la tarde');

    expect(res).toEqual({ created: false, observationId: 'obs-old' });
    expect(prisma.orderObservation.findFirst).toHaveBeenCalledWith({
      where: { orderId: 'order-1', kind: 'NOTA_SHOPIFY', text: 'Entregar por la tarde' },
    });
    expect(prisma.orderObservation.create).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('lanza NotFoundException si el pedido no existe', async () => {
    prisma.orderJournal.findUnique.mockResolvedValueOnce(null);
    await expect(service.createFromShopify('x', 'nota')).rejects.toBeInstanceOf(NotFoundException);
  });
});
