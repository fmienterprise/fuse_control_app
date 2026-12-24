import { agencyEntryEvidence } from './shalom-agency-evidence';

describe('domain/shalom-agency-evidence — evidencia de agencias del catálogo', () => {
  const restrictions = {
    '175': {
      envia: { nombre: 'PAQUETES' },
      recibe: { nombre: 'PAQUETES' },
      paquetes: { envia: [3, 1093], recibe: [5] },
      dimensiones: { alto: 1.6 },
    },
  };

  it('sin restricciones → null; agencia ausente → present:false', () => {
    expect(agencyEntryEvidence(null, 175)).toBeNull();
    expect(agencyEntryEvidence(restrictions, 999)).toEqual({ present: false });
  });

  it('agencia presente → nombres, paquetes y forma (sin datos personales)', () => {
    const entry = agencyEntryEvidence(restrictions, 175) as any;
    expect(entry.present).toBe(true);
    expect(entry.enviaNombre).toBe('PAQUETES');
    expect(entry.paquetesEnvia).toEqual([3, 1093]);
    expect(entry.desdeHasta.envia.nombre).toBe('PAQUETES');
    expect(typeof entry.shape).toBe('object');
  });
});
