import {
  filterOlvaOffices,
  normalizeSearchText,
  olvaUbigeoLabel,
  sortOlvaCatalogItems,
  toOlvaOfficeItems,
  toOlvaUbigeoItems,
} from './olva-catalog';

describe('domain/olva-catalog — catálogos oficiales de Olva', () => {
  const ubigeos = [
    { ubigeo_id: '1648', ubigeo_code: '180101', department: 'MOQUEGUA', province: 'MARISCAL NIETO', district: 'MOQUEGUA' },
    { ubigeo_id: '1410', ubigeo_code: '150119', department: 'LIMA', province: 'LIMA', district: 'LURIN' },
    { ubigeo_code: '150117', department: 'LIMA', province: 'LIMA', district: null },
  ];

  it('ubigeos saneados, ordenados por etiqueta en español y sin entradas incompletas', () => {
    const items = toOlvaUbigeoItems(ubigeos);
    expect(items).toHaveLength(2);
    expect(items.map((i) => i.ubigeoId)).toEqual(['1410', '1648']); // LURIN < MOQUEGUA
    expect(items[0].label).toBe('LURIN · LIMA · LIMA (150119)');
    expect(olvaUbigeoLabel(ubigeos[0])).toBe('MOQUEGUA · MARISCAL NIETO · MOQUEGUA (180101)');
  });

  it('normaliza búsqueda sin acentos ni mayúsculas', () => {
    expect(normalizeSearchText('  Trujillo  ')).toBe('trujillo');
    expect(normalizeSearchText('LURÍN')).toBe('lurin');
    expect(normalizeSearchText(undefined)).toBe('');
  });

  it('oficinas: solo las de pickup con id, con clave de búsqueda y etiqueta', () => {
    const items = toOlvaOfficeItems([
      {
        office_id: '100',
        office_code: 'LIM01',
        office_name: 'Olva Los Olivos',
        office_address: 'Av. Separadora 123',
        ubigeo_id: '1408',
        ubigeo_code: '150117',
        department: 'LIMA',
        province: 'LIMA',
        district: 'LOS OLIVOS',
        office_type: 'AGENCIA',
        pickup_shipment: true,
      },
      { office_id: '', office_name: 'Sin id' },
      { office_id: '101', office_name: 'No pickup', pickup_shipment: false },
    ]);
    expect(items).toHaveLength(1);
    expect(items[0].label).toBe('Olva Los Olivos · LOS OLIVOS, LIMA');
    expect(items[0].searchKey).toContain('olva los olivos');
    expect(items[0].searchKey).toContain('150117');
  });

  it('filtro AND por tokens + ubigeo exacto', () => {
    const items = toOlvaOfficeItems([
      { office_id: '1', office_name: 'Olva Trujillo Centro', ubigeo_code: '120101', department: 'LA LIBERTAD', province: 'TRUJILLO', district: 'TRUJILLO', office_address: 'Jr. Bolognesi', pickup_shipment: true },
      { office_id: '2', office_name: 'Olva Lima Centro', ubigeo_code: '150101', department: 'LIMA', province: 'LIMA', district: 'LIMA', office_address: 'Av. Argentina', pickup_shipment: true },
    ]);
    expect(filterOlvaOffices(items, { query: 'olva trujillo' })).toHaveLength(1);
    expect(filterOlvaOffices(items, { ubigeoCode: '150101' })).toHaveLength(1);
    expect(filterOlvaOffices(items, { ubigeoCode: '150101', query: 'trujillo' })).toHaveLength(0);
    expect(filterOlvaOffices(items, {})).toHaveLength(2);
  });

  it('orden estable por etiqueta en español', () => {
    const sorted = sortOlvaCatalogItems([{ label: 'LIMA' }, { label: 'AREQUIPA' }, { label: 'CUSCO' }]);
    expect(sorted.map((i) => i.label)).toEqual(['AREQUIPA', 'CUSCO', 'LIMA']);
    expect(sortOlvaCatalogItems([{ label: 'B' }, { label: 'A' }]).map((i) => i.label)).toEqual([
      'A',
      'B',
    ]);
  });
});
