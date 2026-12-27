import { HttpException } from '@nestjs/common';
import { AuthUser, CampaignStatus, UserRole } from '@fuse/shared-types';
import { STORE_SYNC_PAUSED_REASON } from './promotions.constants';
import { UploadCampaignBody, UploadCampaignUseCase } from './upload-campaign.use-case';
import { CampaignsRepositoryPort } from './promotions.ports';

const VALID_BODY: UploadCampaignBody = {
  name: 'CYBER 1',
  startAt: '2026-11-26T00:00:00.000Z',
  endAt: '2026-11-27T00:00:00.000Z',
  rows: [{ sku: '787879156301', salePrice: 119, originalPrice: 159 }],
};

const USER: AuthUser = {
  id: 'u-1',
  email: 'samir@fuse.pe',
  fullName: 'Samir FUSE',
  role: UserRole.OWNER,
};

async function expectHttpError(
  promise: Promise<unknown>,
  status: number,
  message: string,
): Promise<void> {
  const error = await promise.then(
    () => {
      throw new Error('Se esperaba un error HTTP y la promesa se resolvió.');
    },
    (e) => e,
  );

  expect(error).toBeInstanceOf(HttpException);
  expect((error as HttpException).getStatus()).toBe(status);
  expect((error as HttpException).message).toBe(message);
  expect((error as HttpException).getResponse()).toEqual({
    statusCode: status,
    message,
    error: status === 401 ? 'Unauthorized' : 'Bad Request',
  });
}

describe('UploadCampaignUseCase — POST promotions/campaigns/upload', () => {
  let repository: jest.Mocked<CampaignsRepositoryPort>;
  let useCase: UploadCampaignUseCase;

  beforeEach(() => {
    repository = {
      findManyWithItems: jest.fn(),
      findByIdWithItems: jest.fn(),
      findVariantMappingsBySkus: jest.fn().mockResolvedValue([
        {
          id: 'vm-1',
          bsaleSku: '787879156301',
          shopifySku: null,
          shopifyVariantId: '67917189087332',
        },
      ]),
      createCampaignWithItems: jest.fn().mockResolvedValue({
        id: 'camp-1',
        name: 'CYBER 1',
        createdBy: 'Samir FUSE',
      }),
    };
    useCase = new UploadCampaignUseCase(repository);
  });

  it('crea la campaña SCHEDULED con el usuario autenticado y responde el JSON exacto', async () => {
    const response = await useCase.execute(VALID_BODY, USER);

    expect(repository.findVariantMappingsBySkus).toHaveBeenCalledWith([
      '787879156301',
    ]);
    expect(repository.createCampaignWithItems).toHaveBeenCalledWith({
      name: 'CYBER 1',
      startAt: new Date('2026-11-26T00:00:00.000Z'),
      endAt: new Date('2026-11-27T00:00:00.000Z'),
      status: CampaignStatus.SCHEDULED,
      createdBy: 'Samir FUSE',
      items: [
        {
          variantMappingId: 'vm-1',
          originalPricePen: 159,
          salePricePen: 119,
          originalCompareAtPen: 159,
        },
      ],
    });
    expect(Object.keys(response)).toEqual([
      'campaignId',
      'name',
      'createdBy',
      'validItemsCount',
      'rejectedCount',
      'appliedInStore',
      'storeSyncStatus',
      'reason',
      'message',
    ]);
    expect(response).toEqual({
      campaignId: 'camp-1',
      name: 'CYBER 1',
      createdBy: 'Samir FUSE',
      validItemsCount: 1,
      rejectedCount: 0,
      appliedInStore: false,
      storeSyncStatus: 'PAUSED_NOT_APPLIED',
      reason: STORE_SYNC_PAUSED_REASON,
      message:
        'Campaña "CYBER 1" registrada en PostgreSQL (módulo en pausa: no se aplican cambios en Shopify).',
    });
  });

  it('deriva createdBy de fullName y, si está vacío, de email y luego de id', async () => {
    const sinFullName = { ...USER, fullName: '   ' };
    await useCase.execute(VALID_BODY, sinFullName);
    expect(repository.createCampaignWithItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ createdBy: 'samir@fuse.pe' }),
    );

    const sinFullNameNiEmail = { ...USER, fullName: '', email: '  ' };
    await useCase.execute(VALID_BODY, sinFullNameNiEmail);
    expect(repository.createCampaignWithItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ createdBy: 'u-1' }),
    );
  });

  it('responde 401 con el mensaje exacto cuando no hay usuario autenticado', async () => {
    await expectHttpError(
      useCase.execute(VALID_BODY, undefined),
      401,
      'Usuario autenticado requerido para registrar una campaña.',
    );
    await expectHttpError(
      useCase.execute(VALID_BODY, {
        ...USER,
        fullName: '',
        email: '',
        id: '',
      }),
      401,
      'Usuario autenticado requerido para registrar una campaña.',
    );
    expect(repository.findVariantMappingsBySkus).not.toHaveBeenCalled();
    expect(repository.createCampaignWithItems).not.toHaveBeenCalled();
  });

  it.each([
    ['sin name', { ...VALID_BODY, name: '' }],
    ['sin startAt', { ...VALID_BODY, startAt: '' }],
    ['sin endAt', { ...VALID_BODY, endAt: '' }],
    ['sin rows', { ...VALID_BODY, rows: undefined as never }],
    ['rows vacías', { ...VALID_BODY, rows: [] }],
  ])('responde 400 con el mensaje exacto cuando la campaña está incompleta (%s)', async (_label, body) => {
    await expectHttpError(
      useCase.execute(body, USER),
      400,
      'Datos incompletos de campaña o filas de Excel vacías.',
    );
    expect(repository.findVariantMappingsBySkus).not.toHaveBeenCalled();
    expect(repository.createCampaignWithItems).not.toHaveBeenCalled();
  });

  it('responde 400 cuando ninguna fila tiene precios de oferta válidos, sin consultar el catálogo', async () => {
    const body: UploadCampaignBody = {
      ...VALID_BODY,
      rows: [{ sku: 'SKU-EQUAL', salePrice: 159, originalPrice: 159 }],
    };

    await expectHttpError(
      useCase.execute(body, USER),
      400,
      'Ninguna fila del archivo contiene precios de oferta válidos.',
    );
    expect(repository.findVariantMappingsBySkus).not.toHaveBeenCalled();
    expect(repository.createCampaignWithItems).not.toHaveBeenCalled();
  });

  it('responde 400 cuando ningún SKU coincide con una prenda homologada y no crea nada', async () => {
    repository.findVariantMappingsBySkus.mockResolvedValue([]);

    await expectHttpError(
      useCase.execute(VALID_BODY, USER),
      400,
      'Los SKUs del archivo no coinciden con ninguna prenda homologada en el catálogo.',
    );
    expect(repository.createCampaignWithItems).not.toHaveBeenCalled();
  });

  it('cuenta items válidos homologados y filas rechazadas por el parser', async () => {
    const body: UploadCampaignBody = {
      ...VALID_BODY,
      rows: [
        { sku: '787879156301', salePrice: 119, originalPrice: 159 }, // homologada
        { sku: 'SKU-SIN-MAPPING', salePrice: 119, originalPrice: 159 }, // sin homologar
        { sku: 'SKU-EQUAL', salePrice: 159, originalPrice: 159 }, // rechazada por RN-301
      ],
    };

    const response = await useCase.execute(body, USER);

    expect(response.validItemsCount).toBe(1);
    expect(response.rejectedCount).toBe(1);
    expect(repository.createCampaignWithItems).toHaveBeenCalledWith(
      expect.objectContaining({
        items: [
          {
            variantMappingId: 'vm-1',
            originalPricePen: 159,
            salePricePen: 119,
            originalCompareAtPen: 159,
          },
        ],
      }),
    );
  });

  it('propaga el error del puerto de creación sin ocultarlo', async () => {
    repository.createCampaignWithItems.mockRejectedValue(
      new Error('Constraint violada'),
    );

    await expect(useCase.execute(VALID_BODY, USER)).rejects.toThrow(
      'Constraint violada',
    );
  });

  it('A6: responde 400 FECHAS_INVALIDAS cuando startAt/endAt no son fechas válidas, sin crear nada', async () => {
    for (const bad of [
      { startAt: 'no-es-fecha', endAt: VALID_BODY.endAt },
      { startAt: VALID_BODY.startAt, endAt: 'tampoco-es-fecha' },
      { startAt: '2026-13-45T99:99:99.000Z', endAt: VALID_BODY.endAt },
    ]) {
      await expectHttpError(
        useCase.execute({ ...VALID_BODY, ...bad }, USER),
        400,
        'FECHAS_INVALIDAS: startAt y endAt deben ser fechas ISO 8601 válidas.',
      );
    }

    expect(repository.findVariantMappingsBySkus).not.toHaveBeenCalled();
    expect(repository.createCampaignWithItems).not.toHaveBeenCalled();
  });

  it('A6: responde 400 RANGO_INVALIDAS cuando startAt no es estrictamente anterior a endAt', async () => {
    // invertido
    await expectHttpError(
      useCase.execute(
        { ...VALID_BODY, startAt: VALID_BODY.endAt, endAt: VALID_BODY.startAt },
        USER,
      ),
      400,
      'RANGO_INVALIDAS: startAt debe ser anterior a endAt.',
    );
    // mismo instante (startAt === endAt)
    await expectHttpError(
      useCase.execute({ ...VALID_BODY, endAt: VALID_BODY.startAt }, USER),
      400,
      'RANGO_INVALIDAS: startAt debe ser anterior a endAt.',
    );

    expect(repository.createCampaignWithItems).not.toHaveBeenCalled();
  });

  it.each([CampaignStatus.ACTIVE, CampaignStatus.SCHEDULED])(
    'A6: responde 400 OVERLAP_CAMPAIGN si una campaña %s cubre el mismo rango, sin crear nada',
    async (status) => {
      repository.findManyWithItems.mockResolvedValue([
        {
          id: 'camp-live',
          name: 'CYBER VIVO',
          startAt: new Date('2026-11-26T12:00:00.000Z'),
          endAt: new Date('2026-11-28T00:00:00.000Z'),
          status,
          createdBy: 'Samir FUSE',
          createdAt: new Date('2026-11-20T10:00:00.000Z'),
          items: [],
        },
      ]);

      await expectHttpError(
        useCase.execute(VALID_BODY, USER),
        400,
        'OVERLAP_CAMPAIGN: ya existe la campaña "CYBER VIVO" que se solapa con el rango de fechas solicitado.',
      );
      expect(repository.createCampaignWithItems).not.toHaveBeenCalled();
    },
  );

  it('A6: una campaña muerta (ROLLED_BACK) con el MISMO rango no bloquea la nueva', async () => {
    repository.findManyWithItems.mockResolvedValue([
      {
        id: 'camp-dead',
        name: 'CYBER VIEJA',
        startAt: new Date('2026-11-26T00:00:00.000Z'),
        endAt: new Date('2026-11-27T00:00:00.000Z'),
        status: CampaignStatus.ROLLED_BACK,
        createdBy: 'Samir FUSE',
        createdAt: new Date('2026-11-20T10:00:00.000Z'),
        items: [],
      },
    ]);

    const response = await useCase.execute(VALID_BODY, USER);

    expect(response.campaignId).toBe('camp-1');
    expect(repository.createCampaignWithItems).toHaveBeenCalledTimes(1);
  });
});
