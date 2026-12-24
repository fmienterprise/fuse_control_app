import { STORE_SYNC_PAUSED_REASON } from './promotions.constants';
import { ListCampaignsUseCase } from './list-campaigns.use-case';
import {
  CampaignRecord,
  CampaignsRepositoryPort,
} from './promotions.ports';

function campaignFixture(): CampaignRecord {
  return {
    id: 'camp-1',
    name: 'CYBER 1',
    startAt: new Date('2026-11-26T00:00:00.000Z'),
    endAt: new Date('2026-11-27T00:00:00.000Z'),
    status: 'SCHEDULED',
    createdBy: 'Samir FUSE',
    createdAt: new Date('2026-11-20T10:00:00.000Z'),
    items: [
      {
        id: 'item-1',
        campaignId: 'camp-1',
        variantMappingId: 'vm-1',
        originalPricePen: '159.00',
        salePricePen: '119.00',
        originalCompareAtPen: '159.00',
        appliedAt: null,
        restoredAt: null,
        variantMapping: {
          id: 'vm-1',
          bsaleSku: '787879156301',
          shopifySku: null,
          shopifyVariantId: '67917189087332',
        },
      },
    ],
  };
}

describe('ListCampaignsUseCase — GET promotions/campaigns', () => {
  let repository: jest.Mocked<CampaignsRepositoryPort>;
  let useCase: ListCampaignsUseCase;

  beforeEach(() => {
    repository = {
      findManyWithItems: jest.fn().mockResolvedValue([campaignFixture()]),
      findByIdWithItems: jest.fn(),
      findVariantMappingsBySkus: jest.fn(),
      createCampaignWithItems: jest.fn(),
    };
    useCase = new ListCampaignsUseCase(repository);
  });

  it('agrega appliedInStore, storeSyncStatus y storeSyncReason a cada campaña sin tocar el resto', async () => {
    const response = await useCase.execute();

    expect(Object.keys(response[0])).toEqual([
      'id',
      'name',
      'startAt',
      'endAt',
      'status',
      'createdBy',
      'createdAt',
      'items',
      'appliedInStore',
      'storeSyncStatus',
      'storeSyncReason',
    ]);
    expect(response[0].appliedInStore).toBe(false);
    expect(response[0].storeSyncStatus).toBe('PAUSED_NOT_APPLIED');
    expect(response[0].storeSyncReason).toBe(STORE_SYNC_PAUSED_REASON);
    // Los campos crudos de Prisma se reflejan sin recalcular ni omitir.
    expect(response[0].id).toBe('camp-1');
    expect(response[0].status).toBe('SCHEDULED');
    expect(response[0].items[0].variantMapping.bsaleSku).toBe('787879156301');
  });

  it('consulta el puerto de campañas una sola vez y sin argumentos', async () => {
    await useCase.execute();

    expect(repository.findManyWithItems).toHaveBeenCalledTimes(1);
    expect(repository.findManyWithItems).toHaveBeenCalledWith();
  });

  it('devuelve una lista vacía cuando no hay campañas', async () => {
    repository.findManyWithItems.mockResolvedValue([]);

    await expect(useCase.execute()).resolves.toEqual([]);
  });

  it('propaga el error del puerto sin ocultarlo', async () => {
    repository.findManyWithItems.mockRejectedValue(
      new Error('DB caída'),
    );

    await expect(useCase.execute()).rejects.toThrow('DB caída');
  });
});
