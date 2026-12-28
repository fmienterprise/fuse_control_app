import {
  findOseIdForGuide,
  normalizeShalomRastreaEstados,
  normalizeShalomTracking,
} from './shalom-portal-normalize';

describe('domain/shalom-portal-normalize — respuestas reales del portal Shalom', () => {
  const portalList = {
    success: true,
    data: {
      success: true,
      data: {
        items: [
          {
            guia: '#105008301',
            estado: 'EN_TRÁNSITO',
            origen: 'LOS OLIVOS',
            destino: 'MOQUEGUA',
            eventos: [
              { fecha: '2026-11-23 09:45', evento: 'Carga despachada hacia el destino', sede: 'LOS OLIVOS' },
            ],
          },
          { guia: '#999999999', estado: 'ENTREGADO', eventos: [] },
        ],
        meta: { current_page: 1, total: 2 },
      },
    },
  };

  it('encuentra la guía en la lista y extrae sus eventos reales', () => {
    const result = normalizeShalomTracking(portalList, '105008301');
    expect(result.found).toBe(true);
    expect(result.status).toBe('EN_TRÁNSITO');
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      description: 'Carga despachada hacia el destino',
      location: 'LOS OLIVOS',
    });
    expect(typeof result.shape).toBe('object'); // solo forma, jamás valores personales
  });

  it('guía ausente → found:false honesto (nunca eventos de otra guía)', () => {
    expect(normalizeShalomTracking(portalList, '555555555').found).toBe(false);
    expect(normalizeShalomTracking(null, '105008301').found).toBe(false);
    expect(normalizeShalomTracking({ success: false }, '105008301').found).toBe(false);
  });

  it('rastrea/estados: etapas reales → eventos cronológicos con etiquetas', () => {
    const result = normalizeShalomRastreaEstados({
      success: true,
      message: 'En tránsito',
      data: {
        origen: { fecha: '2026-12-01 09:00:00', sede: 'LOS OLIVOS' },
        transito: { fecha: '2026-12-02 14:20:00', sede: 'TRUJILLO' },
      },
    });
    expect(result.found).toBe(true);
    expect(result.status).toBe('En tránsito');
    expect(result.events).toHaveLength(2);
    expect(result.events[0]).toMatchObject({ at: '2026-12-01 09:00:00', location: 'LOS OLIVOS' });
    expect(result.events[1].status).toBe('En tránsito');
  });

  it('rastrea/estados fallido o vacío → found:false', () => {
    expect(normalizeShalomRastreaEstados(null).found).toBe(false);
    expect(normalizeShalomRastreaEstados({ success: false, message: 'No autorizado' }).found).toBe(false);
    expect(normalizeShalomRastreaEstados({ success: true, data: {} }).found).toBe(false);
  });

  it('busca el OSE id real de la guía dentro del árbol de la respuesta', () => {
    expect(
      findOseIdForGuide(
        { data: { items: [{ guia: '106612405', ose_id: '108614515' }] } },
        '106612405',
      ),
    ).toBe(108614515);
    expect(findOseIdForGuide({ data: { items: [{ guia: '1' }] } }, '2')).toBeNull();
  });
});
