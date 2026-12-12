import * as fs from 'fs';
import * as path from 'path';
import {
  loadDeliveryPointsCatalog,
  findDeliveryPoint,
  DELIVERY_POINTS_RELATIVE_DIR,
} from './delivery-points.catalog';

const repoFile = (rel: string) =>
  JSON.parse(
    fs.readFileSync(
      path.join(process.cwd(), '..', '..', rel),
      'utf8',
    ),
  );

describe('P1/P4 — catálogo público de puntos de entrega', () => {
  const catalog = loadDeliveryPointsCatalog();

  it('los conteos coinciden con los catálogos fuente del repo (solo puntos con coordenadas válidas)', () => {
    // La fuente web de Shalom trae entradas con lat/lng 0,0 (sin coordenadas
    // reales): esas NO se publican — el criterio P1 exige coordenadas válidas
    // en cada registro. El conteo publicado = fuente con coordenadas válidas.
    const shalomSource = repoFile(
      'apps/web/src/lib/shipping/data/shalom-agencies.json',
    );
    const olvaSource = repoFile(
      'apps/web/src/lib/shipping/data/olva-agencies.json',
    );
    const validCoords = (rows: any[]) =>
      rows.filter(
        (r) =>
          typeof r.lat === 'number' &&
          typeof r.lng === 'number' &&
          Number.isFinite(r.lat) &&
          Number.isFinite(r.lng) &&
          !(r.lat === 0 && r.lng === 0),
      ).length;
    expect(catalog.shalom).toHaveLength(validCoords(shalomSource));
    expect(catalog.olva).toHaveLength(validCoords(olvaSource));
    expect(catalog.counts).toEqual({
      shalom: validCoords(shalomSource),
      olva: validCoords(olvaSource),
    });
  });

  it('cada punto trae el contrato mínimo y coordenadas válidas no cero', () => {
    for (const point of [...catalog.shalom, ...catalog.olva]) {
      expect(point.courier).toMatch(/^(shalom|olva)$/);
      expect(String(point.id)).toBeTruthy();
      expect(point.name).toBeTruthy();
      expect(point.department).toBeTruthy();
      expect(typeof point.lat).toBe('number');
      expect(typeof point.lng).toBe('number');
      expect(Number.isFinite(point.lat)).toBe(true);
      expect(Number.isFinite(point.lng)).toBe(true);
      expect(point.lat).not.toBe(0);
      expect(point.lng).not.toBe(0);
      expect(Math.abs(point.lat)).toBeLessThanOrEqual(90);
      expect(Math.abs(point.lng)).toBeLessThanOrEqual(180);
    }
  });

  it('los ids son únicos por courier (estabilidad P4: ter_id / id Olva)', () => {
    for (const courier of ['shalom', 'olva'] as const) {
      const ids = catalog[courier].map((p) => String(p.id));
      expect(new Set(ids).size).toBe(ids.length);
    }
    // El id Shalom publicado ES el ter_id oficial (175 = PRO, Los Olivos).
    const pro = findDeliveryPoint('shalom', '175');
    expect(pro?.name).toBeTruthy();
    expect(String(pro?.district ?? '').toUpperCase()).toContain('OLIVOS');
  });

  it('expone catalog_version estable (hash de los archivos fuente)', () => {
    expect(catalog.catalogVersion).toMatch(/^[0-9a-f]{16}$/);
    expect(loadDeliveryPointsCatalog().catalogVersion).toBe(
      catalog.catalogVersion,
    );
    expect(DELIVERY_POINTS_RELATIVE_DIR).toContain('apps');
  });

  it('sin credenciales ni campos internos de courier en el payload', () => {
    const serialized = JSON.stringify(catalog.shalom[0]).toLowerCase();
    expect(serialized).not.toContain('password');
    expect(serialized).not.toContain('token');
    expect(serialized).not.toContain('headquarter');
    expect(serialized).not.toContain('kindraw');
  });

  it('findDeliveryPoint devuelve null para un branch_id inexistente (P4.3)', () => {
    expect(findDeliveryPoint('shalom', '999999')).toBeNull();
    expect(findDeliveryPoint('olva', 'no-existe')).toBeNull();
    expect(findDeliveryPoint('shalom', '')).toBeNull();
  });
});
