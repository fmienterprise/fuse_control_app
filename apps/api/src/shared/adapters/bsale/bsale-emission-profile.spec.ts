import {
  loadBsaleEmissionProfile,
  requireCompleteProfile,
  EnvFallbackProfileResolver,
  BsaleConfigError,
} from './bsale-emission-profile';

/**
 * El loader es SOLO el fallback final por variables de entorno (directiva:
 * los ids los decide la instancia configurada — BsaleInstanceMetadataService —
 * y el entorno interviene como último recurso). Sin ids hardcodeados.
 */
describe('loadBsaleEmissionProfile (fallback final por entorno)', () => {
  it('sin entorno devuelve un perfil vacío: nada se inventa', () => {
    expect(loadBsaleEmissionProfile({})).toEqual({});
  });

  it('lee los overrides numéricos y de tax del entorno', () => {
    const profile = loadBsaleEmissionProfile({
      BSALE_DOC_TYPE_RECOJO: '49',
      BSALE_DOC_TYPE_ENVIO: '50',
      BSALE_OFFICE_ID: '3',
      BSALE_SELLER_ID: '8',
      BSALE_PRICE_LIST_ID: '4',
      BSALE_PAYMENT_TYPE_ID: '14',
      BSALE_TAX_ID: '[1]',
    } as NodeJS.ProcessEnv);

    expect(profile).toEqual({
      docTypeRecojo: 49,
      docTypeEnvio: 50,
      officeId: 3,
      sellerId: 8,
      priceListId: 4,
      paymentTypeId: 14,
      taxId: '[1]',
    });
  });

  it('ignora valores inválidos en lugar de emitir basura', () => {
    const profile = loadBsaleEmissionProfile({
      BSALE_DOC_TYPE_RECOJO: 'no-numero',
      BSALE_OFFICE_ID: '',
      BSALE_PRICE_LIST_ID: '3.5',
      BSALE_PAYMENT_TYPE_ID: '-2',
      BSALE_SELLER_ID: 'abc',
    } as NodeJS.ProcessEnv);

    expect(profile).toEqual({});
  });

  it('requireCompleteProfile falla con BsaleConfigError si falta algo (nunca adivina)', () => {
    expect(() => requireCompleteProfile({ officeId: 3 }, 'entorno')).toThrow(BsaleConfigError);
    expect(() => requireCompleteProfile({ officeId: 3 }, 'entorno')).toThrow(
      'BSALE_CONFIG_UNRESOLVED',
    );

    const complete = requireCompleteProfile(
      {
        docTypeRecojo: 49,
        docTypeEnvio: 50,
        officeId: 3,
        priceListId: 4,
        paymentTypeId: 14,
        taxId: '[1]',
      },
      'entorno',
    );
    expect(complete.paymentTypeId).toBe(14);
  });

  it('EnvFallbackProfileResolver expone el mismo contrato async', async () => {
    const resolver = new EnvFallbackProfileResolver({
      BSALE_DOC_TYPE_RECOJO: '49',
      BSALE_DOC_TYPE_ENVIO: '50',
      BSALE_OFFICE_ID: '3',
      BSALE_PRICE_LIST_ID: '4',
      BSALE_PAYMENT_TYPE_ID: '14',
      BSALE_TAX_ID: '[1]',
    } as NodeJS.ProcessEnv);

    await expect(resolver.resolve()).resolves.toEqual({
      docTypeRecojo: 49,
      docTypeEnvio: 50,
      officeId: 3,
      sellerId: undefined,
      priceListId: 4,
      paymentTypeId: 14,
      taxId: '[1]',
    });
  });
});
