import { CampaignStatus } from '@fuse/shared-types';
import {
  CampaignsRepositoryPort,
  CreateCampaignInput,
} from '../application/promotions.ports';
import { PrismaCampaignsRepository } from './prisma-campaigns.repository';

function prismaMock() {
  return {
    campaign: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
    },
    variantMapping: {
      findMany: jest.fn(),
    },
  };
}

describe('PrismaCampaignsRepository — adaptador de las consultas que antes vivían en el controlador', () => {
  it('findManyWithItems conserva el include de items/variantMapping y el orden por fecha', async () => {
    const rows = [{ id: 'camp-1' }];
    const prisma = prismaMock();
    prisma.campaign.findMany.mockResolvedValue(rows);
    const repository = new PrismaCampaignsRepository(prisma as any);

    const result = await repository.findManyWithItems();

    expect(prisma.campaign.findMany).toHaveBeenCalledWith({
      include: {
        items: {
          include: { variantMapping: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(result).toBe(rows);
  });

  it('findByIdWithItems consulta por id con el mismo include', async () => {
    const campaign = { id: 'camp-1' };
    const prisma = prismaMock();
    prisma.campaign.findUnique.mockResolvedValue(campaign);
    const repository = new PrismaCampaignsRepository(prisma as any);

    const result = await repository.findByIdWithItems('camp-1');

    expect(prisma.campaign.findUnique).toHaveBeenCalledWith({
      where: { id: 'camp-1' },
      include: {
        items: {
          include: { variantMapping: true },
        },
      },
    });
    expect(result).toBe(campaign);

    prisma.campaign.findUnique.mockResolvedValue(null);
    await expect(repository.findByIdWithItems('otra')).resolves.toBeNull();
  });

  it('findVariantMappingsBySkus consulta por bsaleSku o shopifySku', async () => {
    const rows = [{ id: 'vm-1' }];
    const prisma = prismaMock();
    prisma.variantMapping.findMany.mockResolvedValue(rows);
    const repository = new PrismaCampaignsRepository(prisma as any);

    const result = await repository.findVariantMappingsBySkus([
      'SKU-A',
      'SKU-B',
    ]);

    expect(prisma.variantMapping.findMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { bsaleSku: { in: ['SKU-A', 'SKU-B'] } },
          { shopifySku: { in: ['SKU-A', 'SKU-B'] } },
        ],
      },
    });
    expect(result).toBe(rows);
  });

  it('createCampaignWithItems crea la campaña con snapshot de items e include de items', async () => {
    const created = { id: 'camp-1', name: 'CYBER 1', createdBy: 'Samir FUSE' };
    const prisma = prismaMock();
    prisma.campaign.create.mockResolvedValue(created);
    const repository = new PrismaCampaignsRepository(prisma as any);

    const input: CreateCampaignInput = {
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
    };

    const result = await repository.createCampaignWithItems(input);

    expect(prisma.campaign.create).toHaveBeenCalledWith({
      data: {
        name: 'CYBER 1',
        startAt: new Date('2026-11-26T00:00:00.000Z'),
        endAt: new Date('2026-11-27T00:00:00.000Z'),
        status: CampaignStatus.SCHEDULED,
        createdBy: 'Samir FUSE',
        items: {
          create: [
            {
              variantMappingId: 'vm-1',
              originalPricePen: 159,
              salePricePen: 119,
              originalCompareAtPen: 159,
            },
          ],
        },
      },
      include: { items: true },
    });
    expect(result).toBe(created);
  });

  it('implementa la interfaz del puerto que consumen los casos de uso', () => {
    const repository = new PrismaCampaignsRepository({} as any);
    const port: CampaignsRepositoryPort = repository;

    expect(typeof port.findManyWithItems).toBe('function');
    expect(typeof port.findByIdWithItems).toBe('function');
    expect(typeof port.findVariantMappingsBySkus).toBe('function');
    expect(typeof port.createCampaignWithItems).toBe('function');
  });
});
