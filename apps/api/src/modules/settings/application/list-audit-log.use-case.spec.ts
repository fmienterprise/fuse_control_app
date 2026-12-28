import {
  AuditLogReadPort,
  AuditLogRow,
  ListAuditLogUseCase,
} from './list-audit-log.use-case';

const ROW_WITH_USER: AuditLogRow = {
  id: 'a1',
  createdAt: new Date('2026-01-05T10:00:00.000Z'),
  actorRole: 'Sa',
  actionCode: 'ORDER_CONFIRMED',
  targetRef: 'order-1',
  payloadDiff: { total: 12 },
  user: { fullName: 'Ada Lovelace', email: 'ada@example.com' },
};

const ROW_WITHOUT_USER: AuditLogRow = {
  id: 'a2',
  createdAt: new Date('2026-01-04T09:00:00.000Z'),
  actorRole: 'Ow',
  actionCode: 'STOCK_ADJUSTED',
  targetRef: 'sku-9',
  payloadDiff: null,
  user: null,
};

describe('ListAuditLogUseCase — registro de auditoría paginado', () => {
  let port: jest.Mocked<AuditLogReadPort>;
  let useCase: ListAuditLogUseCase;

  beforeEach(() => {
    port = {
      findPage: jest.fn().mockResolvedValue([ROW_WITH_USER, ROW_WITHOUT_USER]),
      count: jest.fn().mockResolvedValue(2),
    };
    useCase = new ListAuditLogUseCase(port);
  });

  it('sin parámetros consulta la página 1 con el tamaño por defecto y arma la respuesta completa', async () => {
    const response = await useCase.execute();

    expect(port.findPage).toHaveBeenCalledTimes(1);
    expect(port.findPage).toHaveBeenCalledWith({ skip: 0, take: 25 });
    expect(port.count).toHaveBeenCalledTimes(1);
    expect(response).toEqual({
      items: [
        {
          id: 'a1',
          createdAt: ROW_WITH_USER.createdAt,
          actorRole: 'Sa',
          actionCode: 'ORDER_CONFIRMED',
          targetRef: 'order-1',
          payloadDiff: { total: 12 },
          actorName: 'Ada Lovelace',
          actorEmail: 'ada@example.com',
        },
        {
          id: 'a2',
          createdAt: ROW_WITHOUT_USER.createdAt,
          actorRole: 'Ow',
          actionCode: 'STOCK_ADJUSTED',
          targetRef: 'sku-9',
          payloadDiff: null,
          actorName: null,
          actorEmail: null,
        },
      ],
      total: 2,
      page: 1,
      pageSize: 25,
      totalPages: 1,
    });
    expect(Object.keys(response)).toEqual([
      'items',
      'total',
      'page',
      'pageSize',
      'totalPages',
    ]);
  });

  it('traduce page/pageSize a skip/take con la paginación del dominio', async () => {
    await useCase.execute('3', '100');
    expect(port.findPage).toHaveBeenCalledWith({ skip: 200, take: 100 });

    await useCase.execute('2', '10');
    expect(port.findPage).toHaveBeenLastCalledWith({ skip: 10, take: 10 });
  });

  it('acota pageSize a 100 y pagina desde la página 1 pedida', async () => {
    const response = await useCase.execute('1', '5000');

    expect(port.findPage).toHaveBeenCalledWith({ skip: 0, take: 100 });
    expect(response.page).toBe(1);
    expect(response.pageSize).toBe(100);
  });

  it('totalPages es ceil(total/pageSize) y nunca baja de 1', async () => {
    port.count.mockResolvedValue(251);
    port.findPage.mockResolvedValue([]);

    const response = await useCase.execute('1', '100');
    expect(response.total).toBe(251);
    expect(response.totalPages).toBe(3);

    port.count.mockResolvedValue(0);
    const empty = await useCase.execute();
    expect(empty.total).toBe(0);
    expect(empty.totalPages).toBe(1);
  });

  it('cada item conserva las claves exactas del contrato HTTP', async () => {
    const response = await useCase.execute();
    for (const item of response.items) {
      expect(Object.keys(item)).toEqual([
        'id',
        'createdAt',
        'actorRole',
        'actionCode',
        'targetRef',
        'payloadDiff',
        'actorName',
        'actorEmail',
      ]);
    }
  });

  it('propaga el error del puerto de lectura sin ocultarlo', async () => {
    port.findPage.mockRejectedValue(new Error('DB_DOWN: audit_logs'));

    await expect(useCase.execute()).rejects.toThrow('DB_DOWN: audit_logs');

    port.findPage.mockResolvedValue([]);
    port.count.mockRejectedValue(new Error('DB_DOWN: count'));
    await expect(useCase.execute()).rejects.toThrow('DB_DOWN: count');
  });
});
