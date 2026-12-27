import { CampaignStatus } from '@fuse/shared-types';
import { ActivateCampaignUseCase } from './activate-campaign.use-case';
import {
  CampaignRecord,
  CampaignsRepositoryPort,
  CampaignTransitionPort,
  CampaignTransitionResult,
} from './promotions.ports';

const TRANSITION: CampaignTransitionResult = {
  campaignId: 'camp-1',
  status: CampaignStatus.ACTIVE,
  variantsCount: 2,
  appliedInStore: false,
  storeSyncStatus: 'PAUSED_NOT_APPLIED',
  reason:
    'Módulo de promociones en pausa: estado registrado en PostgreSQL sin ejecutar mutación de precios en Shopify.',
};

function campaignFixture(): CampaignRecord {
  // A6: la campaña de éxito debe estar VIVA (endAt futuro) — la regla nueva
  // rechaza activar campañas vencidas.
  return {
    id: 'camp-1',
    name: 'CYBER 1',
    startAt: new Date(Date.now() + 24 * 3600 * 1000),
    endAt: new Date(Date.now() + 48 * 3600 * 1000),
    status: 'SCHEDULED',
    createdBy: 'Samir FUSE',
    createdAt: new Date('2026-11-20T10:00:00.000Z'),
    items: [],
  };
}

describe('ActivateCampaignUseCase — POST promotions/campaigns/:id/activate', () => {
  let repository: jest.Mocked<CampaignsRepositoryPort>;
  let transitions: jest.Mocked<CampaignTransitionPort>;
  let useCase: ActivateCampaignUseCase;

  beforeEach(() => {
    repository = {
      findManyWithItems: jest.fn(),
      findByIdWithItems: jest.fn().mockResolvedValue(campaignFixture()),
      findVariantMappingsBySkus: jest.fn(),
      createCampaignWithItems: jest.fn(),
    };
    transitions = {
      activateCampaign: jest.fn().mockResolvedValue(TRANSITION),
      rollbackCampaign: jest.fn(),
    };
    useCase = new ActivateCampaignUseCase(repository, transitions);
  });

  it('carga la campaña, la activa y responde la transición con su mensaje', async () => {
    const response = await useCase.execute('camp-1');

    expect(repository.findByIdWithItems).toHaveBeenCalledWith('camp-1');
    // Un solo argumento: el disparo manual no lleva motivo extra.
    expect(transitions.activateCampaign).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'camp-1' }),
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
        'Activación de "CYBER 1" registrada en PostgreSQL (módulo en pausa: no se modificaron precios en Shopify).',
    });
  });

  it('responde 400 con el mensaje exacto cuando la campaña no existe y no aplica transición', async () => {
    repository.findByIdWithItems.mockResolvedValue(null);

    const error = await useCase.execute('no-existe').catch((e) => e);

    expect(error.message).toBe('Campaña no encontrada.');
    expect(error.getStatus()).toBe(400);
    expect(transitions.activateCampaign).not.toHaveBeenCalled();
  });

  it('propaga el error del puerto de transición sin ocultarlo', async () => {
    transitions.activateCampaign.mockRejectedValue(new Error('DB caída'));

    await expect(useCase.execute('camp-1')).rejects.toThrow('DB caída');
  });

  it('A6: rechaza activar una campaña ya vencida (endAt en el pasado) sin invocar la transición', async () => {
    repository.findByIdWithItems.mockResolvedValue({
      ...campaignFixture(),
      startAt: new Date(Date.now() - 48 * 3600 * 1000),
      endAt: new Date(Date.now() - 24 * 3600 * 1000),
    });

    const error = await useCase.execute('camp-1').catch((e) => e);

    expect(error.message).toContain('CAMPAIGN_EXPIRED');
    expect(error.message).toContain('CYBER 1');
    expect(error.getStatus()).toBe(400);
    expect(transitions.activateCampaign).not.toHaveBeenCalled();
  });
});
