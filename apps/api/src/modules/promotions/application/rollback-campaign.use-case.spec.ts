import { CampaignStatus } from '@fuse/shared-types';
import { RollbackCampaignUseCase } from './rollback-campaign.use-case';
import {
  CampaignRecord,
  CampaignsRepositoryPort,
  CampaignTransitionPort,
  CampaignTransitionResult,
} from './promotions.ports';

const TRANSITION: CampaignTransitionResult = {
  campaignId: 'camp-1',
  status: CampaignStatus.ROLLED_BACK,
  variantsCount: 2,
  appliedInStore: false,
  storeSyncStatus: 'PAUSED_NOT_APPLIED',
  reason:
    'Módulo de promociones en pausa (MANUAL_EMERGENCY_ROLLBACK): estado registrado en PostgreSQL sin restaurar precios en Shopify.',
};

function campaignFixture(): CampaignRecord {
  return {
    id: 'camp-1',
    name: 'CYBER 1',
    startAt: new Date('2026-11-26T00:00:00.000Z'),
    endAt: new Date('2026-11-27T00:00:00.000Z'),
    status: 'ACTIVE',
    createdBy: 'Samir FUSE',
    createdAt: new Date('2026-11-20T10:00:00.000Z'),
    items: [],
  };
}

describe('RollbackCampaignUseCase — POST promotions/campaigns/:id/rollback', () => {
  let repository: jest.Mocked<CampaignsRepositoryPort>;
  let transitions: jest.Mocked<CampaignTransitionPort>;
  let useCase: RollbackCampaignUseCase;

  beforeEach(() => {
    repository = {
      findManyWithItems: jest.fn(),
      findByIdWithItems: jest.fn().mockResolvedValue(campaignFixture()),
      findVariantMappingsBySkus: jest.fn(),
      createCampaignWithItems: jest.fn(),
    };
    transitions = {
      activateCampaign: jest.fn(),
      rollbackCampaign: jest.fn().mockResolvedValue(TRANSITION),
    };
    useCase = new RollbackCampaignUseCase(repository, transitions);
  });

  it('carga la campaña, aplica el rollback de emergencia y responde la transición con su mensaje', async () => {
    const response = await useCase.execute('camp-1');

    expect(repository.findByIdWithItems).toHaveBeenCalledWith('camp-1');
    expect(transitions.rollbackCampaign).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'camp-1' }),
      'MANUAL_EMERGENCY_ROLLBACK',
    );
    expect(Object.keys(response)).toEqual([
      'campaignId',
      'status',
      'variantsCount',
      'appliedInStore',
      'storeSyncStatus',
      'reason',
      'message',
    ]);
    expect(response).toEqual({
      ...TRANSITION,
      message:
        'Rollback de "CYBER 1" registrado en PostgreSQL (módulo en pausa: no se modificaron precios en Shopify).',
    });
  });

  it('responde 400 con el mensaje exacto cuando la campaña no existe y no aplica transición', async () => {
    repository.findByIdWithItems.mockResolvedValue(null);

    const error = await useCase.execute('no-existe').catch((e) => e);

    expect(error.message).toBe('Campaña no encontrada.');
    expect(error.getStatus()).toBe(400);
    expect(transitions.rollbackCampaign).not.toHaveBeenCalled();
  });

  it('propaga el error del puerto de transición sin ocultarlo', async () => {
    transitions.rollbackCampaign.mockRejectedValue(new Error('DB caída'));

    await expect(useCase.execute('camp-1')).rejects.toThrow('DB caída');
  });
});
