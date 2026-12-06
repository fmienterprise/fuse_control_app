import {
  containsPackage,
  selectShalomProduct,
  SHALOM_PACKAGE,
} from './shalom-shipping.adapter';
import {
  SHALOM_TIER_BOXES,
  SHALOM_TIER_LIMITS,
  normalizeShalomTierKey,
  resolveShalomPackageForTier,
  shalomCategoryLabel,
  shalomTierLabel,
} from './shalom-package-tiers';

/**
 * Bulto POR ENVÍO (criterio del equipo): la caja que se emite sale de la
 * categoría COTIZADA del pedido («Caja XS|S|M|L»), no de una constante global.
 *
 * Los límites de abajo son los REALES del catálogo /envia_ya/products
 * (medidas en metros, forma capturada del portal; ver
 * apps/api/docs/shalom-endpoints-catalogo.md §Regla real de selección):
 *   XS 15×20×20 / 0.5 · S 20×30×12 / 2 · M 24×30×20 / 5 · L 42×30×23 / 10
 *   (Sobre y XXS: 15×10×10 / 0.25)
 */
const realCatalog = () => [
  { id: 3, title: 'Sobre', content: 'Documentos simples en sobre manila', measurements: { width: 0.15, height: 0.1, length: 0.1, weight: 0.25 } },
  { id: 1096, title: 'Caja Paquete XXS', content: '15 x 10 x 10', measurements: { width: 0.15, height: 0.1, length: 0.1, weight: 0.25 } },
  { id: 1090, title: 'Caja Paquete XS', content: '15 x 20 x 20', measurements: { width: 0.15, height: 0.2, length: 0.2, weight: 0.5 } },
  { id: 5, title: 'Caja Paquete S', content: '20 x 30 x 12', measurements: { width: 0.2, height: 0.3, length: 0.12, weight: 2 } },
  { id: 1093, title: 'Caja Paquete M', content: '24 x 30 x 20', measurements: { width: 0.24, height: 0.3, length: 0.2, weight: 5 } },
  { id: 2, title: 'Caja Paquete L', content: '42 x 30 x 23', measurements: { width: 0.42, height: 0.3, length: 0.23, weight: 10 } },
  { id: 4, title: 'Otra medida', content: '', measurements: { width: 0, height: 0, length: 0, weight: 0 } },
];

const TIER_ORDER = ['xs', 's', 'm', 'l'] as const;
type TierKey = (typeof TIER_ORDER)[number];

describe('Bulto por envío: tier cotizado → caja (T26)', () => {
  describe('normalizeShalomTierKey / shalomTierLabel', () => {
    it('resuelve las formas reales del tier cotizado (id de la calculadora y etiqueta)', () => {
      expect(normalizeShalomTierKey('Caja XS')).toBe('xs');
      expect(normalizeShalomTierKey('caja_xs')).toBe('xs');
      expect(normalizeShalomTierKey('Caja S')).toBe('s');
      expect(normalizeShalomTierKey('Caja Paquete S')).toBe('s');
      expect(normalizeShalomTierKey('Caja M')).toBe('m');
      expect(normalizeShalomTierKey('caja_m')).toBe('m');
      expect(normalizeShalomTierKey('Caja L')).toBe('l');
      expect(normalizeShalomTierKey('  caja m  ')).toBe('m');
      expect(shalomTierLabel('caja_m')).toBe('Caja M');
    });

    it('NO inventa un tier para lo que no es una caja XS|S|M|L (sobre, recojo, xxs, vacío)', () => {
      expect(normalizeShalomTierKey('sobre')).toBeNull();
      expect(normalizeShalomTierKey('recojo')).toBeNull();
      expect(normalizeShalomTierKey('Caja Paquete XXS')).toBeNull();
      expect(normalizeShalomTierKey('Caja Paquete XL')).toBeNull();
      expect(normalizeShalomTierKey('')).toBeNull();
      expect(normalizeShalomTierKey(null)).toBeNull();
      expect(normalizeShalomTierKey(undefined)).toBeNull();
      expect(shalomTierLabel(null)).toBeNull();
      // Sin tier → el llamador cae en la constante actual (SHALOM_PACKAGE)
      expect(resolveShalomPackageForTier(null)).toBeNull();
      expect(resolveShalomPackageForTier('sobre')).toBeNull();
    });
  });

  describe('la caja de cada tier DENTRO de su categoría y NO más chica que ella', () => {
    it('la caja de cada tier está CONTENIDA por los límites reales de su categoría', () => {
      for (const key of TIER_ORDER) {
        const box = SHALOM_TIER_BOXES[key];
        expect({ key, contiene: containsPackage(SHALOM_TIER_LIMITS[key], box) }).toEqual({
          key,
          contiene: true,
        });
      }
    });

    it('ninguna caja de un tier superior cabe en una categoría MENOR (nunca se emite «más chico» de lo cotizado)', () => {
      const smaller: Record<Exclude<TierKey, 'xs'>, TierKey[]> = {
        s: ['xs'],
        m: ['xs', 's'],
        l: ['xs', 's', 'm'],
      };
      for (const key of Object.keys(smaller) as Array<keyof typeof smaller>) {
        for (const lower of smaller[key]) {
          expect({
            upper: key,
            lower,
            cabe: containsPackage(SHALOM_TIER_LIMITS[lower], SHALOM_TIER_BOXES[key]),
          }).toEqual({ upper: key, lower, cabe: false });
        }
      }
      // Sobre/XXS (15×10×10 / 0.25 kg) tampoco contienen la caja XS
      const sobre = { widthCm: 15, heightCm: 10, lengthCm: 10, weightKg: 0.25 };
      expect(containsPackage(sobre, SHALOM_TIER_BOXES.xs)).toBe(false);
    });

    it('selectShalomProduct clasifica la caja de cada tier en SU categoría (con el catálogo real), nunca en una menor', () => {
      const expected: Record<TierKey, string> = {
        xs: 'Caja Paquete XS',
        s: 'Caja Paquete S',
        m: 'Caja Paquete M',
        l: 'Caja Paquete L',
      };
      for (const key of TIER_ORDER) {
        const selection = selectShalomProduct(realCatalog(), SHALOM_TIER_BOXES[key]);
        expect('error' in selection).toBe(false);
        if ('error' in selection) continue;
        expect({ tier: key, titulo: selection.product.title }).toEqual({
          tier: key,
          titulo: expected[key],
        });
      }
    });

    it('la caja M (20 × 25 × 15 cm / 0.8 kg) cae en M y NO en S (verificación explícita del criterio)', () => {
      const selection = selectShalomProduct(realCatalog(), SHALOM_TIER_BOXES.m);
      expect('error' in selection).toBe(false);
      if ('error' in selection) return;
      expect(selection.product.title).toBe('Caja Paquete M');
      expect(selection.product.id).toBe(1093);
      expect(selection.limits).toEqual({ widthCm: 24, heightCm: 30, lengthCm: 20, weightKg: 5 });
      expect(selectShalomProduct(realCatalog(), SHALOM_TIER_BOXES.m)).not.toEqual(
        expect.objectContaining({ product: expect.objectContaining({ id: 5 }) }),
      );
    });
  });

  describe('resolveShalomPackageForTier', () => {
    it('devuelve los dims de la caja del tier (copia, no la referencia compartida)', () => {
      const box = resolveShalomPackageForTier('Caja M');
      expect(box).toEqual({ width: 20, height: 25, length: 15, weight: 0.8 });
      if (box) box.weight = 999;
      expect(SHALOM_TIER_BOXES.m.weight).toBe(0.8);
    });

    it('el bulto por defecto sigue siendo la constante actual cuando NO hay tier', () => {
      expect(SHALOM_PACKAGE).toEqual({ width: 25, height: 8, length: 30, weight: 0.8 });
      expect(resolveShalomPackageForTier(null)).toBeNull();
    });
  });

  describe('shalomCategoryLabel (etiqueta amable para el mensaje de ruta)', () => {
    it('«Caja Paquete M» → «Caja M» y las categorías sin caja conservan su nombre', () => {
      expect(shalomCategoryLabel('Caja Paquete M')).toBe('Caja M');
      expect(shalomCategoryLabel('Caja Paquete XS')).toBe('Caja XS');
      expect(shalomCategoryLabel('Caja Paquete XXS')).toBe('Caja XXS');
      expect(shalomCategoryLabel('Sobre')).toBe('Sobre');
      expect(shalomCategoryLabel('')).toBe('');
    });
  });
});
