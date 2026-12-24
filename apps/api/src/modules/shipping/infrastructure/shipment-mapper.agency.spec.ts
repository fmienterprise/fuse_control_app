import {
  FUSE_ORIGIN_AGENCY_ID,
  SHALOM_ORIGIN_AGENCIES,
  resolveShalomOriginAgencyId,
  assignShalomAgencyId,
  countShalomDestinationAgencies,
  findNearestShalomAgencyByCoords,
  loadShalomAgencies,
} from './shipment-mapper.service';

/**
 * T20 — resolución de agencias Shalom con el CATÁLOGO REAL
 * (apps/web/src/lib/shipping/data/shalom-agencies.json, 556 agencias).
 *
 * Regla viva de la raíz del bug: el id 71 («Los Olivos Mayolo») NO existe en
 * el catálogo → POST /api/v1/envia_ya/tariff/calculate respondía 500
 * «Server Error»; el mismo payload con ids reales (origin 175) responde 200.
 * Y el destino NUNCA se resuelve por posición de lista: la lista vieja daba
 * «Chiclayo» a un pedido cuyo destino real era Chincha (id 23).
 */
describe('agencia de origen FUSE (Shalom)', () => {
  it('usa 532 (LIMA / LIMA / INDEPENDENCIA / MEGAPLAZA INDEPENDENCIA, isOrigin:true) por defecto y expone las 2 oficinas fijas', () => {
    expect(resolveShalomOriginAgencyId({})).toBe(532);
    expect(FUSE_ORIGIN_AGENCY_ID).toBe(532);

    expect(SHALOM_ORIGIN_AGENCIES.map((a) => a.id)).toEqual([532, 588]);

    const agency532 = loadShalomAgencies().find((a) => a.id === 532);
    expect(agency532).toBeDefined();
    expect(agency532!.isOrigin).toBe(true);
    expect(agency532!.district).toBe('INDEPENDENCIA');
    expect(agency532!.fullName).toBe('LIMA / LIMA / INDEPENDENCIA / MEGAPLAZA INDEPENDENCIA');

    const agency588 = loadShalomAgencies().find((a) => a.id === 588);
    expect(agency588).toBeDefined();
    expect(agency588!.isOrigin).toBe(true);
    expect(agency588!.district).toBe('INDEPENDENCIA');
  });

  it('se puede sobreescribir con SHALOM_ORIGIN_AGENCY_ID (y un valor inválido vuelve al default)', () => {
    expect(resolveShalomOriginAgencyId({ SHALOM_ORIGIN_AGENCY_ID: '2' })).toBe(2);
    expect(resolveShalomOriginAgencyId({ SHALOM_ORIGIN_AGENCY_ID: '588' })).toBe(588);
    // valores no numéricos / no positivos → default honesto, jamás NaN
    expect(resolveShalomOriginAgencyId({ SHALOM_ORIGIN_AGENCY_ID: 'abc' })).toBe(532);
    expect(resolveShalomOriginAgencyId({ SHALOM_ORIGIN_AGENCY_ID: '-3' })).toBe(532);
    expect(resolveShalomOriginAgencyId({ SHALOM_ORIGIN_AGENCY_ID: '17.5' })).toBe(532);
  });
});

describe('assignShalomAgencyId — destino desde el catálogo real (nunca índice)', () => {
  it('«Chiclayo» → la agencia real de Chiclayo con isDestination:true', () => {
    const id = assignShalomAgencyId('Chiclayo');

    // Id tomado DEL catálogo (no inventado): LAMBAYEQUE / CHICLAYO / CHICLAYO
    expect(id).toBe(158);
    const agency = loadShalomAgencies().find((a) => a.id === id);
    expect(agency).toBeDefined();
    expect(agency!.isDestination).toBe(true);
    expect(agency!.department).toBe('LAMBAYEQUE');
    expect(agency!.province).toBe('CHICLAYO');
    expect(agency!.district).toBe('CHICLAYO');
  });

  it('normaliza mayúsculas, espacios y acentos, y es estable (misma entrada → misma agencia)', () => {
    expect(assignShalomAgencyId('  chiclayo ')).toBe(158);
    expect(assignShalomAgencyId('CHICLAYO')).toBe(158);
    expect(assignShalomAgencyId('Chiclayo')).toBe(assignShalomAgencyId('Chiclayo'));
    // jamás depende de la posición del pedido en la ventana
    expect(assignShalomAgencyId('Chiclayo')).not.toBeNull();
  });

  it('resuelve distrito único sin ambigüedad y devuelve null cuando hay múltiples sedes sin desambiguador', () => {
    // Distrito con una sola agencia destino → directo, sin desempate.
    expect(assignShalomAgencyId('Ayacucho')).toBe(21);
    // «Los Olivos» tiene múltiples agencias y «PRO» (Urb. Puertas de Pro, #175)
    // no es sucursal principal → null (nunca auto-elige #175).
    expect(assignShalomAgencyId('Los Olivos')).toBeNull();
    // «Lima» jamás debe resolver a PRO (#175).
    expect(assignShalomAgencyId('Lima')).toBeNull();
    // «Huaraz» es ambigua entre #125 (AV 27 DE NOVIEMBRE CO, distrito HUARAZ)
    // y #732 (HUARAZ INDEPENDENCIA, distrito INDEPENDENCIA) → null.
    expect(assignShalomAgencyId('Huaraz')).toBeNull();
    expect(countShalomDestinationAgencies('Huaraz')).toBe(2);
    expect(countShalomDestinationAgencies('Lima')).toBeGreaterThan(1);
  });

  it('destino desconocido / ausente → null (nunca adivina)', () => {
    expect(assignShalomAgencyId('Atlántida')).toBeNull();
    expect(assignShalomAgencyId('Ciudad de Narnia')).toBeNull();
    expect(assignShalomAgencyId('')).toBeNull();
    expect(assignShalomAgencyId('   ')).toBeNull();
    expect(assignShalomAgencyId(null)).toBeNull();
    expect(assignShalomAgencyId(undefined)).toBeNull();
  });

  it('el contrato viejo (orden, índice) ya no resuelve nada', () => {
    // Antes: assignShalomAgencyId({documentTypeId, shippingServiceVariantId}, idx)
    expect(
      assignShalomAgencyId({ documentTypeId: 50, shippingServiceVariantId: 454 } as any),
    ).toBeNull();
    expect(assignShalomAgencyId(0 as any)).toBeNull();
    expect(assignShalomAgencyId(1 as any)).toBeNull();
  });

  it('nunca devuelve una agencia que no esté marcada como destino', () => {
    const destinations = ['Chiclayo', 'Los Olivos', 'Ayacucho', 'Cusco', 'Trujillo'];
    for (const text of destinations) {
      const id = assignShalomAgencyId(text);
      if (id === null) continue;
      const agency = loadShalomAgencies().find((a) => a.id === id);
      expect(agency?.isDestination).toBe(true);
    }
  });
});

describe('coordenadas reales y agencia Shalom más cercana', () => {
  it('assignShalomAgencyId resuelve direcciones compuestas como "Ate Santa Clara" a SANTA CLARA (ATE-VITARTE)', () => {
    const id = assignShalomAgencyId('Ate Santa Clara');
    expect(id).not.toBeNull();
    const agency = loadShalomAgencies().find((a) => a.id === id);
    expect(agency?.name).toBe('SANTA CLARA');
    expect(agency?.district).toBe('ATE-VITARTE');
  });

  it('findNearestShalomAgencyByCoords encuentra la agencia Shalom más cercana en Ate Santa Clara y rechaza coordenadas lejanas', () => {
    const near = findNearestShalomAgencyByCoords(-12.0192052, -76.8887893);
    expect(near).not.toBeNull();
    expect(near?.district).toBe('ATE-VITARTE');

    // Coordenadas fuera de Perú (> 25 km de cualquier agencia) → null
    expect(findNearestShalomAgencyByCoords(40.7128, -74.006)).toBeNull();
  });
});
