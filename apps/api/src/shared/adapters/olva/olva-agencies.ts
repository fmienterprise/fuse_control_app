/**
 * Agencias Olva de respaldo (G-06): catálogo fijo de oficinas reales que
 * se usa cuando el cliente HTTP no devuelve el listado. Solo datos.
 */
import { ShippingAgency } from '../../ports/shipping.port';

export function getDefaultAgencies(): ShippingAgency[] {
  return [
    {
      id: 948,
      name: 'AGENTE OLVA MIRAFLORES - BENAVIDES C18',
      code: '948',
      department: 'LIMA',
      province: 'LIMA',
      district: 'MIRAFLORES',
      address: 'AV ALFREDO BENAVIDES NRO 1851',
      ubigeo: '150122',
    },
    {
      id: 71,
      name: 'AGENTE OLVA LOS OLIVOS - MAYOLO',
      code: '71',
      department: 'LIMA',
      province: 'LIMA',
      district: 'LOS OLIVOS',
      address: 'AV CARLOS IZAGUIRRE 952',
      ubigeo: '150117',
    },
    {
      id: 102,
      name: 'OFICINA OLVA CHICLAYO',
      code: '102',
      department: 'LAMBAYEQUE',
      province: 'CHICLAYO',
      district: 'CHICLAYO',
      address: 'AV BOLOGNESI 456',
      ubigeo: '140101',
    },
    {
      id: 23,
      name: 'OFICINA OLVA TRUJILLO',
      code: '23',
      department: 'LA LIBERTAD',
      province: 'TRUJILLO',
      district: 'TRUJILLO',
      address: 'AV MANSICHE 320',
      ubigeo: '130101',
    },
    {
      id: 35,
      name: 'OFICINA OLVA AREQUIPA',
      code: '35',
      department: 'AREQUIPA',
      province: 'AREQUIPA',
      district: 'AREQUIPA',
      address: 'AV PARRA 210',
      ubigeo: '040101',
    },
  ];
}
