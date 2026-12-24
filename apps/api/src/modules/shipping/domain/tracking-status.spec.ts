import {
  SHALOM_STATUS_LABELS,
  TRACKING_STATUS_LABELS,
  normalizeTrackingEvents,
  olvaStatusLabel,
  shalomStatusLabel,
} from './tracking-status';

describe('domain/tracking-status — etiquetas de negocio (es-PE)', () => {
  it('estados de la courier → etiqueta de negocio', () => {
    expect(TRACKING_STATUS_LABELS.in_transit).toBe('En camino al destino');
    expect(TRACKING_STATUS_LABELS.delivered).toBe('Entregado');
    expect(olvaStatusLabel('in_transit')).toBe('En camino al destino');
    expect(olvaStatusLabel(null, 'EN RUTA')).toBe('EN RUTA');
    expect(olvaStatusLabel(null, null)).toBeNull();
  });

  it('texto REAL del portal Shalom → etiqueta de negocio (jamás un estado inventado)', () => {
    expect(shalomStatusLabel('LLEGO A AGENCIA DESTINO', [])).toBe('Llegó a la agencia de destino');
    expect(shalomStatusLabel('EN TRÁNSITO', [])).toBe('En camino al destino');
    expect(shalomStatusLabel('ENTREGADO', [])).toBe('Entregado');
  });

  it('sin coincidencia devuelve el texto crudo; sin texto, la última descripción real', () => {
    expect(shalomStatusLabel('TEXTO RARO', [])).toBe('TEXTO RARO');
    expect(shalomStatusLabel(null, [{ description: 'Último evento' }])).toBe('Último evento');
    expect(shalomStatusLabel(null, [])).toBeNull();
    expect(SHALOM_STATUS_LABELS.length).toBeGreaterThan(0);
  });

  it('normaliza eventos crudos: solo descripciones reales, sin ubicaciones vacías', () => {
    expect(
      normalizeTrackingEvents([
        { timestamp: '2026-11-22T09:45:00-05:00', description: ' Carga despachada ', location: 'LIMA' },
        { timestamp: null, description: '   ', location: 'X' },
        { description: 'Sin fecha', location: '' },
      ]),
    ).toEqual([
      { at: '2026-11-22T09:45:00-05:00', description: 'Carga despachada', location: 'LIMA' },
      { at: null, description: 'Sin fecha', location: null },
    ]);
    expect(normalizeTrackingEvents(undefined)).toEqual([]);
  });
});
