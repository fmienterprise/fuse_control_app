import { parsePersistedOlvaSnapshot } from './olva-snapshot';

describe('domain/olva-snapshot — snapshot persistido de seguimiento Olva', () => {
  const valid = {
    trackingNumber: '3287402-26',
    status: 'Recepcionado',
    statusLabel: 'Recepcionado',
    estimatedDelivery: null,
    events: [{ at: '2026-12-04T19:55:36+00:00', description: 'Recepcionado', location: 'LIMA' }],
    source: 'fuse_x_olva_extension',
    syncedAt: '2026-12-06T00:10:00.000Z',
  };

  it('acepta JSON serializado y objeto, saneando eventos y estados vacíos', () => {
    const fromString = parsePersistedOlvaSnapshot(JSON.stringify(valid));
    expect(fromString).toMatchObject({ trackingNumber: '3287402-26', status: 'Recepcionado' });
    expect(fromString?.events).toEqual(valid.events);

    const fromObject = parsePersistedOlvaSnapshot(valid);
    expect(fromObject?.source).toBe('fuse_x_olva_extension');
    expect(fromObject?.syncedAt).toBe('2026-12-06T00:10:00.000Z');
  });

  it('eventos sin descripción real se descartan (nunca eventos inventados)', () => {
    const parsed = parsePersistedOlvaSnapshot({
      ...valid,
      status: null,
      statusLabel: null,
      events: [{ at: 'x', description: '   ', location: 'LIMA' }],
    });
    expect(parsed).toBeNull();
  });

  it('datos basura o vacíos → null (la tarjeta no se pinta)', () => {
    expect(parsePersistedOlvaSnapshot(null)).toBeNull();
    expect(parsePersistedOlvaSnapshot('')).toBeNull();
    expect(parsePersistedOlvaSnapshot('{no json')).toBeNull();
    expect(parsePersistedOlvaSnapshot([1, 2])).toBeNull();
    expect(parsePersistedOlvaSnapshot({ trackingNumber: 'x' })).toBeNull();
  });

  it('sin source propio usa el de la extensión FUSE × Olva', () => {
    const parsed = parsePersistedOlvaSnapshot({ status: 'EN RUTA' });
    expect(parsed?.source).toBe('fuse_x_olva_extension');
    expect(parsed?.statusLabel).toBe('EN RUTA');
  });
});
