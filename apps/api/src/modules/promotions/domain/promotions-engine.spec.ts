import {
  ExcelCampaignParser,
  PromotionCampaignEngine,
  RawPromotionRow,
  matchCampaignItems,
} from './promotions-engine';
import { PromotionScheduler } from '../infrastructure/promotion-scheduler';
import { PromotionsController } from '../infrastructure/promotions.controller';
import { PrismaCampaignsRepository } from '../infrastructure/prisma-campaigns.repository';
import { UploadCampaignUseCase } from '../application/upload-campaign.use-case';
import { CampaignStatus, UserRole } from '@fuse/shared-types';

describe('PromotionsEngine (TDD Suite — Ofertas Cyber 00:00 & Rollback 23:59 / RES-002)', () => {
  let parser: ExcelCampaignParser;
  let engine: PromotionCampaignEngine;

  beforeEach(() => {
    parser = new ExcelCampaignParser();
    engine = new PromotionCampaignEngine();
  });

  describe('1. Validación de Filas de Campaña (ExcelCampaignParser)', () => {
    it('debe validar exitosamente filas con precio de oferta menor al original', () => {
      const rows: RawPromotionRow[] = [
        { sku: '787879156301', salePrice: 119.0, originalPrice: 159.0 },
        { sku: '787879155601', salePrice: 99.0, originalPrice: 129.0 },
      ];

      const result = parser.parseRows(rows);

      expect(result.valid).toHaveLength(2);
      expect(result.rejected).toHaveLength(0);
      expect(result.valid[0].discountPercent).toBeCloseTo(25.16, 1);
    });

    it('debe rechazar filas donde el precio de oferta sea mayor o igual al original (RN-301)', () => {
      const rows: RawPromotionRow[] = [
        { sku: 'SKU-EQUAL', salePrice: 159.0, originalPrice: 159.0 },
        { sku: 'SKU-HIGHER', salePrice: 200.0, originalPrice: 159.0 },
      ];

      const result = parser.parseRows(rows);

      expect(result.valid).toHaveLength(0);
      expect(result.rejected).toHaveLength(2);
      expect(result.rejected[0].reason).toBe('SALE_PRICE_NOT_LOWER_THAN_ORIGINAL');
    });

    it('debe rechazar filas con precio de oferta <= 0 o sin SKU', () => {
      const rows: RawPromotionRow[] = [
        { sku: 'SKU-ZERO', salePrice: 0, originalPrice: 100.0 },
        { sku: '', salePrice: 50.0, originalPrice: 100.0 },
      ];

      const result = parser.parseRows(rows);

      expect(result.valid).toHaveLength(0);
      expect(result.rejected).toHaveLength(2);
    });
  });

  describe('2. Ensamblado de Mutaciones GraphQL (Activation 00:00 vs Rollback 23:59)', () => {
    const validItems = [
      {
        shopifyVariantId: 'gid://shopify/ProductVariant/67917189087332',
        sku: '787879156301',
        originalPrice: 159.0,
        salePrice: 119.0,
      },
    ];

    it('debe generar el payload de activación a las 00:00 con price=oferta y compareAtPrice=original', () => {
      const payload = engine.buildActivationPayload(validItems);

      expect(payload).toHaveLength(1);
      expect(payload[0]).toEqual({
        id: 'gid://shopify/ProductVariant/67917189087332',
        price: '119.00',
        compareAtPrice: '159.00', // Activa etiqueta de oferta en tema Horizon FUSE
      });
    });

    it('debe generar el payload de rollback a las 23:59 restaurando price=original y compareAtPrice=null', () => {
      const payload = engine.buildRollbackPayload(validItems);

      expect(payload).toHaveLength(1);
      expect(payload[0]).toEqual({
        id: 'gid://shopify/ProductVariant/67917189087332',
        price: '159.00',
        compareAtPrice: null, // Desactiva etiqueta de oferta
      });
    });
  });

  describe('3. Honestidad de Scheduler y Controller (módulo en pausa sin tocar Shopify)', () => {
    it('activateCampaign y rollbackCampaign devuelven appliedInStore: false y motivo explícito', async () => {
      const prismaMock = {
        campaign: {
          update: jest.fn().mockResolvedValue({}),
        },
      };
      const scheduler = new PromotionScheduler(prismaMock as any);
      const campaign = {
        id: 'camp-1',
        name: 'CYBER HONEST',
        items: [
          {
            originalPricePen: '159.00',
            salePricePen: '119.00',
            variantMapping: {
              shopifyVariantId: '67917189087332',
              bsaleSku: '787879156301',
            },
          },
        ],
      };

      const actRes = await scheduler.activateCampaign(campaign);
      expect(actRes.appliedInStore).toBe(false);
      expect(actRes.status).toBe(CampaignStatus.ACTIVE);
      expect(actRes.reason).toContain('pausa');

      const rbRes = await scheduler.rollbackCampaign(campaign, 'MANUAL_EMERGENCY_ROLLBACK');
      expect(rbRes.appliedInStore).toBe(false);
      expect(rbRes.status).toBe(CampaignStatus.ROLLED_BACK);
      expect(rbRes.reason).toContain('pausa');
    });

    it('uploadCampaign usa el usuario autenticado en createdBy y rechaza sin usuario', async () => {
      const prismaMock = {
        variantMapping: {
          findMany: jest.fn().mockResolvedValue([{ id: 'vm-1', bsaleSku: '787879156301', shopifySku: null }]),
        },
        campaign: {
          create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'camp-1', ...data })),
        },
      };
      const controller = new PromotionsController(
        {} as any,
        new UploadCampaignUseCase(
          new PrismaCampaignsRepository(prismaMock as any),
        ),
        {} as any,
        {} as any,
      );

      const res = await controller.uploadCampaign(
        {
          name: 'CYBER 1',
          startAt: '2026-11-26T00:00:00.000Z',
          endAt: '2026-11-27T00:00:00.000Z',
          rows: [{ sku: '787879156301', salePrice: 119, originalPrice: 159 }],
        },
        { id: 'u-1', email: 'samir@fuse.pe', fullName: 'Samir FUSE', role: UserRole.OWNER },
      );

      expect(prismaMock.campaign.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ createdBy: 'Samir FUSE' }),
        }),
      );
      expect(res.appliedInStore).toBe(false);
      expect(res.createdBy).toBe('Samir FUSE');
    });
  });

  describe('4. Homologación de SKUs con el catálogo (matchCampaignItems)', () => {
    const valid = [
      { sku: '787879156301', originalPrice: 159, salePrice: 119, discountPercent: 25.16 },
      { sku: 'SKU-SIN-MAPPING', originalPrice: 129, salePrice: 99, discountPercent: 23.26 },
    ];

    it('empareja por bsaleSku y por shopifySku y descarta los SKUs sin homologar', () => {
      const items = matchCampaignItems(valid, [
        { id: 'vm-1', bsaleSku: '787879156301', shopifySku: null },
        { id: 'vm-2', bsaleSku: 'OTRO-BSALE', shopifySku: 'SKU-ALIAS' },
      ]);

      expect(items).toEqual([
        {
          variantMappingId: 'vm-1',
          originalPricePen: 159,
          salePricePen: 119,
          originalCompareAtPen: 159,
        },
      ]);

      const alias = matchCampaignItems(
        [{ sku: 'SKU-ALIAS', originalPrice: 129, salePrice: 99, discountPercent: 23.26 }],
        [{ id: 'vm-2', bsaleSku: 'OTRO-BSALE', shopifySku: 'SKU-ALIAS' }],
      );
      expect(alias).toHaveLength(1);
      expect(alias[0].variantMappingId).toBe('vm-2');
    });

    it('conserva el orden de las filas válidas aunque el catálogo venga en otro orden', () => {
      const items = matchCampaignItems(valid, [
        { id: 'vm-b', bsaleSku: 'SKU-SIN-MAPPING', shopifySku: null },
        { id: 'vm-a', bsaleSku: '787879156301', shopifySku: null },
      ]);

      expect(items.map((i) => i.variantMappingId)).toEqual(['vm-a', 'vm-b']);
    });

    it('devuelve una lista vacía cuando ninguna fila tiene mapping homologado', () => {
      expect(matchCampaignItems(valid, [])).toEqual([]);
    });
  });
});
