import {
  DeliveryPointsCatalogPort,
  ListDeliveryPointsUseCase,
} from './list-delivery-points.use-case';
import { InvalidCourierParamError } from '../domain/courier-param';
import type { DeliveryPoint, DeliveryPointsCatalog } from '../delivery-points.catalog';

const SHALOM_POINT: DeliveryPoint = {
  courier: 'shalom',
  id: '175',
  name: 'PRO — Los Olivos',
  address: 'Av. Los Olivos 123',
  department: 'Lima',
  province: 'Lima',
  district: 'Los Olivos',
  lat: -11.9,
  lng: -77.0,
  schedule: 'Lun a Sáb 9:00-18:00',
  ubigeo: '150126',
};

const OLVA_POINT: DeliveryPoint = {
  courier: 'olva',
  id: 'AG-01',
  name: 'Olva Callao',
  address: 'Av. Néstor Gambetta 456',
  department: 'Lima',
  province: 'Callao',
  district: 'Callao',
  lat: -12.0,
  lng: -77.1,
  schedule: null,
  ubigeo: '070101',
};

const CATALOG: DeliveryPointsCatalog = {
  catalogVersion: 'deadbeefdeadbeef',
  counts: { shalom: 1, olva: 1 },
  shalom: [SHALOM_POINT],
  olva: [OLVA_POINT],
};

describe('ListDeliveryPointsUseCase — catálogo público de puntos de entrega', () => {
  let port: jest.Mocked<DeliveryPointsCatalogPort>;
  let useCase: ListDeliveryPointsUseCase;

  beforeEach(() => {
    port = { load: jest.fn().mockReturnValue(CATALOG) } as jest.Mocked<DeliveryPointsCatalogPort>;
    useCase = new ListDeliveryPointsUseCase(port);
  });

  it('con courier válido devuelve solo ese courier con la forma exacta del payload', () => {
    const payload = useCase.execute('shalom');

    expect(Object.keys(payload)).toEqual([
      'catalog_version',
      'courier',
      'counts',
      'points',
    ]);
    expect(payload.catalog_version).toBe('deadbeefdeadbeef');
    expect(payload.courier).toBe('shalom');
    expect(payload.counts).toEqual({ shalom: 1, olva: 1 });
    expect(payload.points).toEqual([SHALOM_POINT]);
    expect(port.load).toHaveBeenCalledTimes(1);
  });

  it('normaliza el parámetro antes de filtrar (espacios y mayúsculas)', () => {
    expect(useCase.execute(' Olva ').courier).toBe('olva');
    expect(useCase.execute(' Olva ').points).toEqual([OLVA_POINT]);
  });

  it('sin courier devuelve ambos couriers etiquetados por punto (shalom primero)', () => {
    const payload = useCase.execute(undefined);

    expect(payload.courier).toBeNull();
    expect(payload.points).toEqual([SHALOM_POINT, OLVA_POINT]);
    expect(payload.points.map((p) => p.courier)).toEqual(['shalom', 'olva']);
    expect(payload.counts).toEqual(CATALOG.counts);
  });

  it('un courier inválido lanza el error de dominio SIN cargar el catálogo', () => {
    expect(() => useCase.execute('dhl')).toThrow(InvalidCourierParamError);
    expect(() => useCase.execute('dhl')).toThrow(
      'Parámetro courier inválido: "dhl". Valores aceptados: shalom, olva.',
    );
    expect(port.load).not.toHaveBeenCalled();
  });

  it('propaga el error del puerto de catálogo sin ocultarlo', () => {
    port.load.mockImplementation(() => {
      throw new Error('DELIVERY_POINTS_NOT_FOUND: catálogo ausente');
    });

    expect(() => useCase.execute('shalom')).toThrow('DELIVERY_POINTS_NOT_FOUND');
  });
});
