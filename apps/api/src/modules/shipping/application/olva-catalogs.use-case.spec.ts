import { OlvaCatalogsUseCase } from './olva-catalogs.use-case';

/**
 * Auditoría L17 hallazgo #6 — el catálogo de distritos de Olva que consume
 * el navegador (`GET /shipping/couriers/olva-ubigeos`) publica también los
 * BULTOS y los PAQUETES oficiales de Olva, para que el Frontend V2 pinte las
 * opciones que devuelve la API y jamás hardcodee las restricciones de
 * paquetes de Olva («Olva no sirve Caja M»).
 */
describe('OlvaCatalogsUseCase — catálogo con bultos y paquetes server-owned (L17 #6)', () => {
  const RAW = [
    {
      ubigeo_id: '1392',
      ubigeo_code: '150101',
      department: 'LIMA',
      province: 'LIMA',
      district: 'LIMA',
    },
    {
      ubigeo_id: '1648',
      ubigeo_code: '180101',
      department: 'MOQUEGUA',
      province: 'MARISCAL NIETO',
      district: 'MOQUEGUA',
    },
  ];

  const build = () =>
    new OlvaCatalogsUseCase({
      ubigeos: jest.fn().mockResolvedValue({ data: RAW }),
      stores: jest.fn().mockResolvedValue({ data: [] }),
    } as any);

  it('getUbigeos conserva su contrato (total/sugerencia/items) y agrega bultos + packages', async () => {
    const res = await build().getUbigeos();

    expect(res.total).toBe(2);
    expect(res.suggestedUbigeoId).toBeNull();
    expect(res.suggestedLabel).toBeNull();
    expect(res.items).toHaveLength(2);

    expect(res.bultos).toEqual([
      { id: 'sobre', label: 'Sobre / Prenda ligera', note: '~1 kg' },
      { id: 'caja_xs', label: 'Caja XS', note: '1 prenda · hasta 2 kg' },
      { id: 'caja_s', label: 'Caja S', note: 'pack · hasta 5 kg' },
    ]);
    expect(res.bultos.map((b: any) => b.id)).not.toContain('caja_m');
  });

  it('los 8 paquetes oficiales viajan completos (medidas, shipmentType y bultoFallback)', async () => {
    const res = await build().getUbigeos();

    expect(res.packages).toHaveLength(8);
    expect(res.packages[0]).toEqual({
      id: 'sobre',
      label: 'Sobre',
      note: 'Hasta 0.2 kg',
      shipmentType: '1',
      weightKg: 0.2,
      lengthCm: 0,
      widthCm: 0,
      heightCm: 0,
      bultoFallback: 'sobre',
    });
    expect(res.packages.map((p: any) => p.id)).toEqual([
      'sobre',
      'xxs',
      'xs',
      's',
      'm',
      'l',
      'xl',
      'custom',
    ]);
    expect(res.packages.every((p: any) => p.bultoFallback !== 'caja_m')).toBe(true);
  });

  it('la sugerencia de ubigeo sigue funcionando con el catálogo real', async () => {
    const res = await build().getUbigeos('Lima', 'Lima');

    expect(res.suggestedUbigeoId).toBe('1392');
    expect(res.suggestedLabel).toContain('LIMA');
    expect(res.items).toHaveLength(2);
  });

  it('getOffices mantiene su contrato {total, items} (sin campos de paquetes)', async () => {
    const res = await build().getOffices();

    expect(res).toEqual({ total: 0, items: [] });
  });
});
