import { computeShalomRouteBoxFit } from './shalom-route-boxfit';

/**
 * T26 — regla pura de advertencia de ruta: la categoría MÁXIMA que la ruta
 * admite + el veredicto honesto cuando el bulto NO es enviado por ESA ruta.
 * La decisión (otra sucursal / otra courier / registro manual) es del equipo.
 */
const catalog = [
  { id: 3, title: 'Sobre', content: 'Documentos', measurements: { width: 0.15, height: 0.1, length: 0.1, weight: 0.25 } },
  { id: 1096, title: 'Caja Paquete XXS', content: '15 x 10 x 10', measurements: { width: 0.15, height: 0.1, length: 0.1, weight: 0.25 } },
  { id: 1090, title: 'Caja Paquete XS', content: '15 x 20 x 20', measurements: { width: 0.15, height: 0.2, length: 0.2, weight: 0.5 } },
  { id: 5, title: 'Caja Paquete S', content: '20 x 30 x 12', measurements: { width: 0.2, height: 0.3, length: 0.12, weight: 2 } },
  { id: 1093, title: 'Caja Paquete M', content: '24 x 30 x 20', measurements: { width: 0.24, height: 0.3, length: 0.2, weight: 5 } },
  { id: 2, title: 'Caja Paquete L', content: '42 x 30 x 23', measurements: { width: 0.42, height: 0.3, length: 0.23, weight: 10 } },
  { id: 4, title: 'Otra medida', content: '', measurements: { width: 0, height: 0, length: 0, weight: 0 } },
];

// Ruta documentada 175 (Los Olivos) → 8 (Ica): el destino solo admite hasta Caja M.
const restrictions = {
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
};

const base = {
  products: catalog as unknown[],
  restrictions,
  originAgencyId: 175,
  destinationAgencyId: 8,
  boxSource: 'default_package' as const,
};

describe('domain/shalom-route-boxfit — veredicto de ruta (T26)', () => {
  it('bulto que NO cabe por la ruta → sendable:false con veredicto honesto (decisión del equipo)', () => {
    const fit = computeShalomRouteBoxFit({
      ...base,
      box: { width: 25, height: 8, length: 30, weight: 0.8 },
    });
    expect(fit.route.known).toBe(true);
    expect(fit.maxCategoryOnRoute?.id).toBe(1093); // la ruta admite hasta Caja M
    expect(fit.message).toContain('Caja M');
    expect(fit.sendable).toBe(false);
    expect(fit.verdict).toContain('decide con tu equipo');
  });

  it('bulto que SÍ cabe → sendable:true con la categoría elegida', () => {
    const fit = computeShalomRouteBoxFit({
      ...base,
      box: { width: 20, height: 25, length: 15, weight: 0.8 },
    });
    expect(fit.sendable).toBe(true);
    expect(fit.selectedCategory?.id).toBe(1093);
    expect(fit.verdict).toBeNull();
  });

  it('tier cotizada → la caja sale de la tier (boxSource quoted_tier)', () => {
    const fit = computeShalomRouteBoxFit({
      ...base,
      box: { width: 20, height: 25, length: 15, weight: 0.8 },
      boxSource: 'quoted_tier',
      tierKey: 'm',
    });
    expect(fit.box.source).toBe('quoted_tier');
    expect(fit.box.tier).toBe('Caja M');
  });

  it('sin catálogo / sin destino / sin datos de ruta → sendable:null, jamás un juicio sin datos', () => {
    expect(
      computeShalomRouteBoxFit({ ...base, products: [], box: { width: 1, height: 1, length: 1, weight: 1 } }).reason,
    ).toBe('sin_catalogo');
    expect(
      computeShalomRouteBoxFit({
        ...base,
        destinationAgencyId: null,
        box: { width: 1, height: 1, length: 1, weight: 1 },
      }).reason,
    ).toBe('sin_destino_resuelto');
    expect(
      computeShalomRouteBoxFit({
        ...base,
        restrictions: null,
        box: { width: 1, height: 1, length: 1, weight: 1 },
      }).reason,
    ).toBe('sin_datos_de_ruta');
  });
});
