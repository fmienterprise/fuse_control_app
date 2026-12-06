import { EffectiveStockPolicy, StockCalculationInput } from './effective-stock-policy';

describe('EffectiveStockPolicy (TDD Suite — HU-001 / RES-003)', () => {
  let policy: EffectiveStockPolicy;

  beforeEach(() => {
    policy = new EffectiveStockPolicy();
  });

  describe('1. Cota Comercial de 3 Unidades (Variantes Individuales)', () => {
    it('debe topar a 3 unidades si BSale tiene 10 disponibles y 0 órdenes pendientes', () => {
      const input: StockCalculationInput = {
        shopifyVariantId: 'sh-var-1',
        bsaleVariantId: 1563,
        bsaleOfficeAvailable: 10,
        unfulfilledPaidOrdersQty: 0,
      };

      const result = policy.calculate(input);

      expect(result.targetShopifyStock).toBe(3);
      expect(result.effectiveAvailable).toBe(10);
      expect(result.reason).toBe('CAPPED_AT_3');
    });

    it('debe mantener exactamente 2 unidades si BSale tiene 2 disponibles', () => {
      const input: StockCalculationInput = {
        shopifyVariantId: 'sh-var-2',
        bsaleVariantId: 1519,
        bsaleOfficeAvailable: 2,
        unfulfilledPaidOrdersQty: 0,
      };

      const result = policy.calculate(input);

      expect(result.targetShopifyStock).toBe(2);
      expect(result.effectiveAvailable).toBe(2);
      expect(result.reason).toBe('EXACT_STOCK');
    });

    it('debe mantener exactamente 1 unidad si BSale tiene 1 disponible', () => {
      const input: StockCalculationInput = {
        shopifyVariantId: 'sh-var-3',
        bsaleVariantId: 1140,
        bsaleOfficeAvailable: 1,
        unfulfilledPaidOrdersQty: 0,
      };

      const result = policy.calculate(input);

      expect(result.targetShopifyStock).toBe(1);
      expect(result.effectiveAvailable).toBe(1);
      expect(result.reason).toBe('EXACT_STOCK');
    });

    it('debe retornar 0 si BSale tiene 0 disponibles', () => {
      const input: StockCalculationInput = {
        shopifyVariantId: 'sh-var-4',
        bsaleVariantId: 1534,
        bsaleOfficeAvailable: 0,
        unfulfilledPaidOrdersQty: 0,
      };

      const result = policy.calculate(input);

      expect(result.targetShopifyStock).toBe(0);
      expect(result.effectiveAvailable).toBe(0);
      expect(result.reason).toBe('OUT_OF_STOCK');
    });

    it('debe normalizar a 0 si BSale tiene inventario negativo (descuadre o reserva excesiva)', () => {
      const input: StockCalculationInput = {
        shopifyVariantId: 'sh-var-5',
        bsaleVariantId: 9999,
        bsaleOfficeAvailable: -3,
        unfulfilledPaidOrdersQty: 0,
      };

      const result = policy.calculate(input);

      expect(result.targetShopifyStock).toBe(0);
      expect(result.effectiveAvailable).toBe(0);
      expect(result.reason).toBe('OUT_OF_STOCK');
    });
  });

  describe('2. Guardia de Órdenes PAID en tránsito (dispatch = 0)', () => {
    it('debe restar órdenes pagadas no despachadas antes de calcular el tope', () => {
      // Caso real ASUS: BSale tiene 3 en almacén Lima Norte, pero entró 1 venta web en Shopify
      // Como dispatch=0, BSale aún muestra 3. Si no restáramos, publicaríamos 3 y provocaríamos sobreventa.
      const input: StockCalculationInput = {
        shopifyVariantId: 'sh-var-6',
        bsaleVariantId: 1563,
        bsaleOfficeAvailable: 3,
        unfulfilledPaidOrdersQty: 1, // 1 orden pagada no despachada
      };

      const result = policy.calculate(input);

      expect(result.effectiveAvailable).toBe(2); // 3 - 1 = 2
      expect(result.targetShopifyStock).toBe(2); // publica 2
      expect(result.reason).toBe('PAID_ORDERS_DEDUCTED');
    });

    it('debe proteger contra sobreventa cuando las ventas pagadas igualan el stock de almacén', () => {
      const input: StockCalculationInput = {
        shopifyVariantId: 'sh-var-7',
        bsaleVariantId: 1563,
        bsaleOfficeAvailable: 2,
        unfulfilledPaidOrdersQty: 2,
      };

      const result = policy.calculate(input);

      expect(result.effectiveAvailable).toBe(0); // 2 - 2 = 0
      expect(result.targetShopifyStock).toBe(0); // publica 0 de inmediato
      expect(result.reason).toBe('OUT_OF_STOCK');
    });

    it('debe recortar a 0 si las órdenes pagadas superan transitoriamente el stock de almacén', () => {
      const input: StockCalculationInput = {
        shopifyVariantId: 'sh-var-8',
        bsaleVariantId: 1563,
        bsaleOfficeAvailable: 2,
        unfulfilledPaidOrdersQty: 3,
      };

      const result = policy.calculate(input);

      expect(result.effectiveAvailable).toBe(0);
      expect(result.targetShopifyStock).toBe(0);
    });
  });

  describe('3. Protección de los 45 Grupos Compartidos (Packs / Múltiples fichas Shopify)', () => {
    it('debe distribuir el stock físico real sin sobreprometer entre fichas compartidas', () => {
      // Ejemplo: BSale tiene 2 unidades físicas para la variante 1140.
      // Esta variante está vinculada a 2 fichas de Shopify (Ficha Prenda Individual y Ficha Pack).
      // Si cada una publicara min(2, 3) = 2, Shopify ofrecería 4 unidades (sobreventa potencial de 2).
      const fichaA: StockCalculationInput = {
        shopifyVariantId: 'sh-ficha-individual',
        bsaleVariantId: 1140,
        bsaleOfficeAvailable: 2,
        unfulfilledPaidOrdersQty: 0,
        sharedGroup: {
          groupId: 'grp-12',
          totalPhysicalAvailable: 2,
          totalSharedMembers: 2,
          allocatedCap: 1, // Estrategia conservadora: 1 para cada ficha
        },
      };

      const resultA = policy.calculate(fichaA);

      expect(resultA.targetShopifyStock).toBe(1);
      expect(resultA.reason).toBe('SHARED_GROUP_ALLOCATED');
    });

    it('debe asegurar que la suma de stocks publicados en el grupo nunca exceda el físico disponible', () => {
      const groupMembers: StockCalculationInput[] = [
        {
          shopifyVariantId: 'sh-var-pack-1',
          bsaleVariantId: 1140,
          bsaleOfficeAvailable: 3,
          unfulfilledPaidOrdersQty: 0,
          sharedGroup: {
            groupId: 'grp-12',
            totalPhysicalAvailable: 3,
            totalSharedMembers: 2,
            allocatedCap: 2, // Ficha primaria recibe 2
          },
        },
        {
          shopifyVariantId: 'sh-var-pack-2',
          bsaleVariantId: 1140,
          bsaleOfficeAvailable: 3,
          unfulfilledPaidOrdersQty: 0,
          sharedGroup: {
            groupId: 'grp-12',
            totalPhysicalAvailable: 3,
            totalSharedMembers: 2,
            allocatedCap: 1, // Ficha secundaria recibe 1 (2 + 1 = 3 == total físico)
          },
        },
      ];

      const results = groupMembers.map((m) => policy.calculate(m));
      const totalPublished = results.reduce((acc, r) => acc + r.targetShopifyStock, 0);

      expect(totalPublished).toBe(3); // Total publicado == Físico disponible en BSale
    });
  });

  describe('4. Exclusión de Variantes No Comerciales (Fletes)', () => {
    it('debe rechazar variantes de flete (453 y 454) de la sincronización de inventario', () => {
      expect(() => {
        policy.calculate({
          shopifyVariantId: 'sh-shipping',
          bsaleVariantId: 453, // Variante de servicio ENVIO LIMA
          bsaleOfficeAvailable: 999,
          unfulfilledPaidOrdersQty: 0,
        });
      }).toThrow('NON_COMMERCIAL_VARIANT_EXCLUDED');
    });
  });
});
