import {
  computeShalomRouteBoxFit,
  ShalomRouteBoxFitInput,
} from './shalom-package-fit.service';
import { SHALOM_PACKAGE } from '../../../shared/adapters/shalom/shalom-shipping.adapter';
import { SHALOM_TIER_BOXES } from '../../../shared/adapters/shalom/shalom-package-tiers';

/**
 * Advertencia AL EQUIPO antes de emitir (T26): el DTO que ve el equipo en la
 * cotización y en el listado de envíos expone (a) la categoría MÁXIMA que la
 * ruta admite y (b) el veredicto honesto cuando el bulto NO es enviabile.
 *
 * NUNCA propone ni aplica otra agencia/courier: esa decisión es del equipo.
 * La evidencia de ruta es la REAL documentada en
 * apps/api/docs/shalom-endpoints-catalogo.md (175 Los Olivos → 8 Ica):
 *   origen 175 envía [3,1096,1090,5,1093,2,1105,4,1,6]
 *   destino 8 recibe [3,1096,1090,5,1093]  (NO admite la L)
 */
const restrictionsIca = () => ({
  '175': {
    envia: { nombre: 'PAQUETES', desde: { kg: 0, m3: 0 }, hasta: { kg: 30, m3: 1 } },
    paquetes: { envia: [3, 1096, 1090, 5, 1093, 2, 1105, 4, 1, 6] },
    dimensiones: {},
  },
  '8': {
    recibe: { nombre: 'HASTA PAQUETE M', desde: { kg: 0, m3: 0 }, hasta: { kg: 5, m3: 0.15 } },
    paquetes: { recibe: [3, 1096, 1090, 5, 1093] },
    dimensiones: {},
  },
});

const catalog = () => [
  { id: 3, title: 'Sobre', content: 'Documentos', measurements: { width: 0.15, height: 0.1, length: 0.1, weight: 0.25 } },
  { id: 1096, title: 'Caja Paquete XXS', content: '15 x 10 x 10', measurements: { width: 0.15, height: 0.1, length: 0.1, weight: 0.25 } },
  { id: 1090, title: 'Caja Paquete XS', content: '15 x 20 x 20', measurements: { width: 0.15, height: 0.2, length: 0.2, weight: 0.5 } },
  { id: 5, title: 'Caja Paquete S', content: '20 x 30 x 12', measurements: { width: 0.2, height: 0.3, length: 0.12, weight: 2 } },
  { id: 1093, title: 'Caja Paquete M', content: '24 x 30 x 20', measurements: { width: 0.24, height: 0.3, length: 0.2, weight: 5 } },
  { id: 2, title: 'Caja Paquete L', content: '42 x 30 x 23', measurements: { width: 0.42, height: 0.3, length: 0.23, weight: 10 } },
  { id: 4, title: 'Otra medida', content: '', measurements: { width: 0, height: 0, length: 0, weight: 0 } },
];

const base = (overrides: Partial<ShalomRouteBoxFitInput> = {}): ShalomRouteBoxFitInput => ({
  products: catalog(),
  restrictions: restrictionsIca(),
  originAgencyId: 175,
  destinationAgencyId: 8,
  box: SHALOM_PACKAGE,
  boxSource: 'default_package',
  ...overrides,
});

describe('Advertencia de ruta al equipo (DTO de bulto vs. ruta) — T26', () => {
  it('ruta 175 → 8 con el bulto por defecto (25 × 8 × 30 cm): NO cabe y el veredicto manda la decisión al equipo', () => {
    const fit = computeShalomRouteBoxFit(base());

    expect(fit.route).toEqual({ origin: 175, destiny: 8, known: true });
    expect(fit.sendable).toBe(false);
    // La categoría MÁXIMA que esta ruta admite es M (la L está fuera de F)
    expect(fit.maxCategoryOnRoute).toEqual({
      id: 1093,
      title: 'Caja Paquete M',
      label: 'Caja M',
      limitsCmKg: { widthCm: 24, heightCm: 30, lengthCm: 20, weightKg: 5 },
    });
    expect(fit.message).toBe('La ruta admite hasta Caja M (24×30×20 cm / 5 kg)');
    expect(fit.verdict).toBe(
      'Tu bulto de 25 × 8 × 30 cm no cabe en ninguna categoría que admita esta ruta: ' +
        'decide con tu equipo — otra sucursal, otra courier o registra la guía manualmente',
    );
    expect(fit.selectedCategory).toBeNull();
    expect(fit.reason).toBeNull();
  });

  it('la MISMA ruta con la caja de la tier cotizada Caja M (20 × 25 × 15 cm / 0.8 kg): SÍ cabe, sin veredicto', () => {
    const fit = computeShalomRouteBoxFit(
      base({ box: SHALOM_TIER_BOXES.m, boxSource: 'quoted_tier', tierKey: 'm' }),
    );

    expect(fit.sendable).toBe(true);
    expect(fit.verdict).toBeNull();
    expect(fit.box).toEqual({
      width: 20,
      height: 25,
      length: 15,
      weight: 0.8,
      source: 'quoted_tier',
      tier: 'Caja M',
    });
    expect(fit.selectedCategory).toEqual({
      id: 1093,
      title: 'Caja Paquete M',
      label: 'Caja M',
      limitsCmKg: { widthCm: 24, heightCm: 30, lengthCm: 20, weightKg: 5 },
    });
    expect(fit.message).toBe('La ruta admite hasta Caja M (24×30×20 cm / 5 kg)');
  });

  it('la caja de la tier L no cabe en esta ruta (el destino Ica solo admite hasta M) → veredicto honesto', () => {
    const fit = computeShalomRouteBoxFit(
      base({ box: SHALOM_TIER_BOXES.l, boxSource: 'quoted_tier', tierKey: 'l' }),
    );

    expect(fit.sendable).toBe(false);
    expect(fit.maxCategoryOnRoute?.label).toBe('Caja M');
    expect(fit.verdict).toContain('Tu bulto de 35 × 28 × 22 cm no cabe en ninguna categoría');
    expect(fit.verdict).toContain('decide con tu equipo');
    // JAMÁS propone/agrega una agencia o courier distinta por su cuenta
    expect(fit.verdict).not.toMatch(/cambi(o|a) (a |tu )?(courier|agencia)/i);
    expect(fit.verdict).not.toMatch(/te (sugiero|recomiendo)/i);
  });

  it('sin destino resuelto → sendable null con el motivo honesto (nunca un veredicto inventado)', () => {
    const fit = computeShalomRouteBoxFit(base({ destinationAgencyId: null }));

    expect(fit.route).toEqual({ origin: 175, destiny: null, known: false });
    expect(fit.sendable).toBeNull();
    expect(fit.maxCategoryOnRoute).toBeNull();
    expect(fit.message).toBeNull();
    expect(fit.verdict).toBeNull();
    expect(fit.reason).toBe('sin_destino_resuelto');
  });

  it('sin restricciones del portal (ruta desconocida) → sendable null con motivo, sin categorías de ruta', () => {
    const fit = computeShalomRouteBoxFit(base({ restrictions: null }));

    expect(fit.route.known).toBe(false);
    expect(fit.sendable).toBeNull();
    expect(fit.maxCategoryOnRoute).toBeNull();
    expect(fit.reason).toBe('sin_datos_de_ruta');
    expect(fit.verdict).toBeNull();
  });

  it('sin catálogo vivo → sendable null con motivo (cero datos inventados)', () => {
    const fit = computeShalomRouteBoxFit(base({ products: [] }));

    expect(fit.sendable).toBeNull();
    expect(fit.reason).toBe('sin_catalogo');
    expect(fit.maxCategoryOnRoute).toBeNull();
  });

  it('el DTO expone SIEMPRE la caja resuelta y su origen (tier cotizada vs. constante)', () => {
    const withTier = computeShalomRouteBoxFit(
      base({ box: SHALOM_TIER_BOXES.xs, boxSource: 'quoted_tier', tierKey: 'xs' }),
    );
    expect(withTier.box.tier).toBe('Caja XS');
    expect(withTier.box.source).toBe('quoted_tier');

    const fallback = computeShalomRouteBoxFit(base());
    expect(fallback.box.source).toBe('default_package');
    expect(fallback.box.tier).toBeNull();
    expect(fallback.box.width).toBe(25);
  });
});
