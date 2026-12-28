import {
  isLimaCallaoMetroUbigeo,
  isLimaCallaoMetroUbigeoCode,
  isProvinciaDestination,
  olvaDestinationInScope,
  olvaScopeFor,
  olvaScopeRejectMessage,
  normalizeUbigeoToken,
  resolvePreselectedCarrier,
  resolvePreselectedZona,
  shouldRestrictOlvaToLimaCallao,
} from './olva-destination-scope';

/**
 * Auditoría L17 hallazgo HIGH #1 — el alcance Lima/Callao de Olva vivía SOLO
 * en `apps/web …/sales/view/page.tsx` (`shouldRestrictOlvaToLimaCallao`,
 * líneas 500-521): el navegador filtraba el dropdown de ubigeos pero
 * `POST /shipping/quote` y `confirm-quote` aceptaban cualquier destino.
 *
 * Este spec pinnea VERBATIM la lógica portada (los literales del front son la
 * fuente de verdad): qué bultos, qué métodos de Shopify (453/454), qué zonas
 * restringen, qué distritos entran en la cobertura y cómo se clasifica un
 * destino de provincia.
 */
describe('olva-destination-scope — regla de alcance Lima/Callao (port verbatim del front)', () => {
  describe('normalizeUbigeoToken (page.tsx:485-491)', () => {
    it('recorta, pasa a mayúsculas y elimina acentos', () => {
      expect(normalizeUbigeoToken('  lima  ')).toBe('LIMA');
      expect(normalizeUbigeoToken('Callao')).toBe('CALLAO');
      expect(normalizeUbigeoToken('Lurigáncho')).toBe('LURIGANCHO');
    });

    it('valores no string se convierten a texto vacío', () => {
      expect(normalizeUbigeoToken(null)).toBe('');
      expect(normalizeUbigeoToken(undefined)).toBe('');
      expect(normalizeUbigeoToken(0)).toBe('0');
    });
  });

  describe('isLimaCallaoMetroUbigeo (page.tsx:492-499)', () => {
    it('LIMA/LIMA y LIMA/CALLAO y CALLAO/CALLAO están en cobertura', () => {
      expect(isLimaCallaoMetroUbigeo({ department: 'LIMA', province: 'LIMA' })).toBe(true);
      expect(isLimaCallaoMetroUbigeo({ department: 'LIMA', province: 'CALLAO' })).toBe(true);
      expect(isLimaCallaoMetroUbigeo({ department: 'CALLAO', province: 'CALLAO' })).toBe(true);
    });

    it('normaliza mayúsculas/minúsculas y acentos', () => {
      expect(isLimaCallaoMetroUbigeo({ department: 'lima', province: 'lima' })).toBe(true);
      expect(isLimaCallaoMetroUbigeo({ department: 'Lima', province: 'Callao' })).toBe(true);
    });

    it('provincias de Lima (no metropolitanas) y otros departamentos quedan FUERA', () => {
      expect(isLimaCallaoMetroUbigeo({ department: 'LIMA', province: 'HUARAL' })).toBe(false);
      expect(isLimaCallaoMetroUbigeo({ department: 'LIMA', province: 'CAÑETE' })).toBe(false);
      expect(isLimaCallaoMetroUbigeo({ department: 'CALLAO', province: 'LIMA' })).toBe(false);
      expect(isLimaCallaoMetroUbigeo({ department: 'CUSCO', province: 'CUSCO' })).toBe(false);
      expect(isLimaCallaoMetroUbigeo({ department: '', province: '' })).toBe(false);
    });
  });

  describe('isLimaCallaoMetroUbigeoCode — código UBIGEO (provincia 1501 / 0701)', () => {
    it('distritos de la provincia Lima (1501xx) y de la provincia Callao (0701xx) están en cobertura', () => {
      expect(isLimaCallaoMetroUbigeoCode('150101')).toBe(true); // LIMA
      expect(isLimaCallaoMetroUbigeoCode('150112')).toBe(true); // INDEPENDENCIA (origen FUSE)
      expect(isLimaCallaoMetroUbigeoCode('150125')).toBe(true); // PUENTE PIEDRA
      expect(isLimaCallaoMetroUbigeoCode('070101')).toBe(true); // CALLAO
      expect(isLimaCallaoMetroUbigeoCode('070106')).toBe(true); // VENTANILLA
    });

    it('provincias de Lima (1502xx Huaral …) y otros departamentos quedan FUERA', () => {
      expect(isLimaCallaoMetroUbigeoCode('150201')).toBe(false); // HUARAL
      expect(isLimaCallaoMetroUbigeoCode('150301')).toBe(false); // CAÑETE
      expect(isLimaCallaoMetroUbigeoCode('180101')).toBe(false); // MOQUEGUA
      expect(isLimaCallaoMetroUbigeoCode('060101')).toBe(false);
    });

    it('códigos malformados o vacíos quedan FUERA (nunca se asume cobertura)', () => {
      expect(isLimaCallaoMetroUbigeoCode('')).toBe(false);
      expect(isLimaCallaoMetroUbigeoCode('1501')).toBe(false);
      expect(isLimaCallaoMetroUbigeoCode('1501011')).toBe(false);
      expect(isLimaCallaoMetroUbigeoCode(null)).toBe(false);
      expect(isLimaCallaoMetroUbigeoCode('narnia')).toBe(false);
    });
  });

  describe('shouldRestrictOlvaToLimaCallao (page.tsx:500-521, verbatim)', () => {
    const base = {
      envioCarrier: 'olva' as const,
      effectiveBulto: 'caja_xs' as const,
      shippingServiceVariantId: null as number | null,
      fichaZona: 'lima' as const,
    };

    it('carrier distinto de olva → nunca restringe (aunque la zona sea lima)', () => {
      expect(
        shouldRestrictOlvaToLimaCallao({ ...base, envioCarrier: 'shalom' as any }),
      ).toBe(false);
      expect(
        shouldRestrictOlvaToLimaCallao({ ...base, envioCarrier: 'recojo' as any }),
      ).toBe(false);
    });

    it('bulto fuera de la lista válida (sobre/caja_xs/caja_s/caja_m) → nunca restringe', () => {
      expect(shouldRestrictOlvaToLimaCallao({ ...base, effectiveBulto: 'recojo' as any })).toBe(
        false,
      );
      expect(shouldRestrictOlvaToLimaCallao({ ...base, effectiveBulto: '' as any })).toBe(false);
    });

    it('método 454 (Envío Provincia) → nunca restringe: cobertura nacional', () => {
      expect(
        shouldRestrictOlvaToLimaCallao({ ...base, shippingServiceVariantId: 454 }),
      ).toBe(false);
      expect(
        shouldRestrictOlvaToLimaCallao({
          ...base,
          shippingServiceVariantId: 454,
          fichaZona: 'provincia' as const,
        }),
      ).toBe(false);
    });

    it('método 453 (Envío Lima/Callao) → restringe salvo que la ficha diga provincia', () => {
      expect(
        shouldRestrictOlvaToLimaCallao({ ...base, shippingServiceVariantId: 453 }),
      ).toBe(true);
      expect(
        shouldRestrictOlvaToLimaCallao({
          ...base,
          shippingServiceVariantId: 453,
          fichaZona: 'provincia' as const,
        }),
      ).toBe(false);
    });

    it('sin método (variante ausente) → restringe SOLO cuando la ficha es lima', () => {
      expect(shouldRestrictOlvaToLimaCallao({ ...base, shippingServiceVariantId: null })).toBe(
        true,
      );
      expect(
        shouldRestrictOlvaToLimaCallao({
          ...base,
          shippingServiceVariantId: undefined as any,
          fichaZona: 'provincia' as const,
        }),
      ).toBe(false);
      expect(
        shouldRestrictOlvaToLimaCallao({ ...base, fichaZona: 'provincia' as const }),
      ).toBe(false);
    });

    it('caja_m es bulto VÁLIDO para la regla (la lista del front la incluye)', () => {
      expect(
        shouldRestrictOlvaToLimaCallao({ ...base, effectiveBulto: 'caja_m' as any }),
      ).toBe(true);
    });
  });

  describe('olvaScopeFor — traduce la regla al contrato del DTO', () => {
    const params = {
      envioCarrier: 'olva',
      effectiveBulto: 'caja_xs',
      shippingServiceVariantId: null as number | null,
      fichaZona: 'lima',
    };

    it('restricción activa → lima_callao; inactiva → national', () => {
      expect(olvaScopeFor(params)).toBe('lima_callao');
      expect(olvaScopeFor({ ...params, fichaZona: 'provincia' })).toBe('national');
      expect(olvaScopeFor({ ...params, shippingServiceVariantId: 454 })).toBe('national');
      expect(olvaScopeFor({ ...params, envioCarrier: 'shalom' })).toBe('national');
    });
  });

  describe('olvaDestinationInScope — destino resuelto contra la cobertura', () => {
    it('catálogo Olva (departamento+provincia) manda sobre el código', () => {
      expect(
        olvaDestinationInScope({ department: 'LIMA', province: 'LIMA', ubigeoCode: '150101' }),
      ).toBe(true);
      expect(
        olvaDestinationInScope({
          department: 'MOQUEGUA',
          province: 'MARISCAL NIETO',
          ubigeoCode: '150101',
        }),
      ).toBe(false);
    });

    it('sin texto de catálogo se usa el código UBIGEO', () => {
      expect(olvaDestinationInScope({ ubigeoCode: '150112' })).toBe(true);
      expect(olvaDestinationInScope({ ubigeoCode: '180101' })).toBe(false);
    });

    it('sin evidencia de destino → null (indeterminado: el flujo decide)', () => {
      expect(olvaDestinationInScope({})).toBeNull();
      expect(olvaDestinationInScope({ ubigeoCode: '' })).toBeNull();
      expect(olvaDestinationInScope({ department: 'LIMA' })).toBeNull();
    });
  });

  describe('olvaScopeRejectMessage — 400 honesto con el destino fuera de cobertura', () => {
    it('nombra el destino y la cobertura Lima/Callao con el prefijo de error', () => {
      const msg = olvaScopeRejectMessage('MOQUEGUA · MARISCAL NIETO (180101)');
      expect(msg).toContain('OLVA_SCOPE_LIMA_CALLAO');
      expect(msg).toContain('MOQUEGUA · MARISCAL NIETO (180101)');
      expect(msg).toContain('Lima/Callao');
    });
  });

  describe('isProvinciaDestination (sales-view-helpers.ts:911-945, verbatim)', () => {
    it('método 454 siempre es provincia', () => {
      expect(isProvinciaDestination({ shippingServiceVariantId: 454 })).toBe(true);
    });

    it('provincia de destino fuera de Lima/Callao → provincia', () => {
      expect(isProvinciaDestination({ customerProvince: 'HUARAL' })).toBe(true);
      expect(isProvinciaDestination({ customerProvince: 'CUSCO' })).toBe(true);
      expect(isProvinciaDestination({}, 'MOQUEGUA')).toBe(true);
    });

    it('«lima provincias» y departamentos escritos en el distrito → provincia', () => {
      expect(isProvinciaDestination({ customerProvince: 'Lima Provincias' })).toBe(true);
      expect(isProvinciaDestination({ customerDistrict: 'Chancay' })).toBe(true);
      expect(isProvinciaDestination({ customerDistrict: 'Huacho, Huaura' })).toBe(true);
      expect(isProvinciaDestination({ customerDistrict: 'Cusco' })).toBe(true);
    });

    it('Lima Metropolitana y Callao (con calificativos de Shopify) → NO provincia', () => {
      expect(isProvinciaDestination({ customerProvince: 'Lima' })).toBe(false);
      expect(isProvinciaDestination({ customerProvince: 'Lima (provincia)' })).toBe(false);
      expect(isProvinciaDestination({ customerProvince: 'Lima metropolitana' })).toBe(false);
      expect(isProvinciaDestination({ customerProvince: 'Callao' })).toBe(false);
      expect(
        isProvinciaDestination({ customerProvince: 'Provincia Constitucional del Callao' }),
      ).toBe(false);
      expect(isProvinciaDestination({ customerDistrict: 'San Juan de Lurigancho' })).toBe(false);
    });

    it('«lima metropolitana» explícita neutraliza los tokens de provincia en el distrito', () => {
      expect(
        isProvinciaDestination({
          customerProvince: 'Lima metropolitana',
          customerDistrict: 'Chancay',
        }),
      ).toBe(false);
    });

    it('sin datos de destino → false (no hay evidencia de provincia)', () => {
      expect(isProvinciaDestination({})).toBe(false);
      expect(isProvinciaDestination({ customerProvince: null, customerDistrict: null })).toBe(
        false,
      );
    });
  });

  describe('resolvePreselectedZona (sales-view-helpers.ts:976-981)', () => {
    it('454 → provincia; Lima/Callao → lima; resto → provincia', () => {
      expect(resolvePreselectedZona({ shippingServiceVariantId: 454 }, 'Lima')).toBe('provincia');
      expect(resolvePreselectedZona({}, 'Lima')).toBe('lima');
      expect(resolvePreselectedZona({}, 'Callao')).toBe('lima');
      expect(resolvePreselectedZona({}, 'Huancayo')).toBe('provincia');
      expect(resolvePreselectedZona({}, null)).toBe('lima');
    });
  });

  describe('resolvePreselectedCarrier (sales-view-helpers.ts:953-974)', () => {
    it('preferencia del satélite > courier persistido > hint > método 454', () => {
      expect(resolvePreselectedCarrier({ shippingCarrier: 'olva' }, 'shalom')).toBe('shalom');
      expect(resolvePreselectedCarrier({ shippingCarrier: 'olva' })).toBe('olva');
      expect(
        resolvePreselectedCarrier({
          shippingCarrier: null,
          customerCarrierHint: 'Envío con shalom',
          shippingServiceVariantId: 453,
        }),
      ).toBe('shalom');
      expect(
        resolvePreselectedCarrier({
          shippingCarrier: null,
          customerCarrierHint: 'Olva Courier',
        }),
      ).toBe('olva');
    });

    it('método 454 → Shalom; sin método ni hint → Olva (por defecto)', () => {
      expect(resolvePreselectedCarrier({ shippingServiceVariantId: 454 })).toBe('shalom');
      expect(resolvePreselectedCarrier({ shippingServiceVariantId: 453 })).toBe('olva');
      expect(resolvePreselectedCarrier({ shippingServiceVariantId: null })).toBe('olva');
      expect(resolvePreselectedCarrier({})).toBe('olva');
    });
  });
});
