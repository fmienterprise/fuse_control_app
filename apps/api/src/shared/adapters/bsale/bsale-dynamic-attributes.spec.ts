import { OrderState } from '@fuse/shared-types';
import {
  EmitPendingOrdersUseCase,
  IEmissionJournalRepository,
  EmissionOrder,
} from '../../../modules/sales/application/use-cases/emit-pending-orders.use-case';
import { AuditLogWriter } from '../../infrastructure/audit-log.writer';
import { BsaleErpAdapter, BsaleHttpClient } from './bsale-erp.adapter';
import { BsaleEmissionProfile, BsaleEmissionProfileResolver } from './bsale-emission-profile';
import { OrderDestinationSource } from '../../../modules/shipping/flow-actions/emission-details.provider';
import { buildBsaleDynamicAttributes } from '../../../modules/sales/application/use-cases/emit-pending-orders.use-case';

/**
 * §7.8 — `dynamicAttributes` OBLIGATORIAS en los tipos de venta 49/50.
 *
 * Contrato: bsale-emission-contract.md §2/§7.8 + `web_sale_attributes.py`
 * (FIELDS: 49 → 106 NRO DE CELULAR · 107 DNI · 108 OBSERVACIONES;
 *          50 → 92 AGENCIA · 93 CANAL DE VENTA · 94 USUARIO DE REDES ·
 *               95 OBSERVACIONES · 96 CELULAR · 97 DIRECCION · 99 CIUDAD).
 *
 * Reglas verificadas aquí:
 *  1. El payload SOLO lleva atributos con valor REAL del pedido (teléfono /
 *     dirección / distrito de Shopify, DNI/RUC validado, observaciones
 *     locales). Atributo sin dato real → AUSENTE (jamás un valor inventado).
 *  2. Shape canónico: { dynamicAttributeId, description } en orden ASCENDENTE
 *     de id (igual que `configuration()` ordena por id en el script).
 *  3. Distrito genérico (LIMA / CALLAO / LIMA Y CALLAO…) NO determina
 *     distrito → atributo 99 omitido (misma regla del script).
 *  4. Sin NINGÚN atributo real → la clave `dynamicAttributes` no viaja, así
 *     que la paridad dorada (bsale-emission-parity) sigue intacta.
 */

const INSTANCE_PROFILE: BsaleEmissionProfile = {
  docTypeRecojo: 49,
  docTypeEnvio: 50,
  officeId: 3,
  sellerId: 8,
  priceListId: 4,
  paymentTypeId: 14,
  taxId: '[1]',
};

const profileResolver: BsaleEmissionProfileResolver = {
  resolve: async () => INSTANCE_PROFILE,
};

const PAID_AT = new Date('2026-11-10T16:45:00.000Z');
const OBSERVED_AT = new Date('2026-11-20T10:00:00.000Z');

interface FixtureOverrides extends Partial<EmissionOrder> {}

/** Envío (FUSE 50): mismas líneas comprobables que el test dorado + flete. */
function envioOrder(overrides: FixtureOverrides = {}): EmissionOrder {
  return {
    id: 'dynamic-attr-order-1',
    shopifyOrderId: '19007617106020',
    orderNumber: '#1735',
    salesId: 'SHOPIFY-19007617106020',
    state: OrderState.VALIDATED,
    documentTypeId: 50,
    shippingServiceVariantId: 454,
    bsaleDocumentId: null,
    customerDniRuc: '60749888',
    customerName: 'María Fernanda Ríos',
    grossTotalPen: '332.20',
    paidAt: PAID_AT,
    customerPhone: '987654321',
    customerAddress: 'Av. Los Rosales 123',
    customerDistrict: 'Los Olivos',
    lines: [
      {
        id: 'line-1',
        shopifyVariantId: '49085196468324',
        bsaleVariantId: 0,
        quantity: 2,
        shopifyUnitPricePen: '135.15',
        allocatedDiscountPen: '10.00',
      },
      {
        id: 'line-2',
        shopifyVariantId: '47890498420836',
        bsaleVariantId: 0,
        quantity: 1,
        shopifyUnitPricePen: '59.90',
        allocatedDiscountPen: '0.00',
      },
    ],
    ...overrides,
  };
}

/** Recojo (FUSE 49): mismas líneas SIN flete → total de Shopify 320.20. */
function recojoOrder(overrides: FixtureOverrides = {}): EmissionOrder {
  return envioOrder({
    documentTypeId: 49,
    shippingServiceVariantId: null,
    grossTotalPen: '320.20',
    ...overrides,
  });
}

const OBSERVATION = {
  id: 'obs-1',
  text: 'Entregar en recepción y avisar por WhatsApp',
  authorName: 'Samir',
  createdAt: OBSERVED_AT,
};

describe('§7.8 dynamicAttributes — payload de emisión con datos REALES', () => {
  let posted: any;
  let http: jest.Mocked<BsaleHttpClient>;
  let repo: jest.Mocked<IEmissionJournalRepository>;
  let audit: any;
  let contactSource: jest.Mocked<OrderDestinationSource>;

  const buildUseCase = (
    order: EmissionOrder,
    observations: Array<{ id: string; text: string; authorName: string; createdAt: Date }> = [],
    withContactSource = false,
  ) => {
    repo = {
      findPendingEmission: jest.fn(async () => [order]),
      findReviewRequired: jest.fn(async () => []),
      resolveBsaleVariantIds: jest.fn(async () => ({
        '49085196468324': 1519,
        '47890498420836': 1140,
      })),
      persistComputedLines: jest.fn(async () => undefined),
      saveState: jest.fn(async () => undefined),
      listObservations: jest.fn(async () => observations),
      saveContactFields: jest.fn(async () => undefined),
    } as any;
    audit = { write: jest.fn(async () => ({ id: 'audit-1' })) } as any;
    const adapter = new BsaleErpAdapter(http, profileResolver);
    return new EmitPendingOrdersUseCase(
      adapter,
      repo,
      audit,
      profileResolver,
      undefined,
      withContactSource ? contactSource : undefined,
    );
  };

  beforeEach(() => {
    posted = undefined;
    http = {
      get: jest.fn(async (path: string) => {
        if (path.startsWith('/clients.json')) {
          return { items: [{ id: 9012, code: '60749888', state: 0, commerciallyBlocked: 0 }] };
        }
        throw new Error(`UNEXPECTED_GET ${path}`);
      }),
      post: jest.fn(async (path: string, body: any) => {
        if (path === '/documents.json') {
          posted = body;
          return { id: 71001, number: 331 };
        }
        throw new Error(`UNEXPECTED_POST ${path}`);
      }),
    } as any;
    contactSource = {
      getDestinations: jest.fn(async (_orderNumbers: string[]) => ({})),
    };
  });

  it('tipo 50 (ENVÍO): viajan 95/96/97/99 con el valor REAL de cada campo', async () => {
    const useCase = buildUseCase(envioOrder(), [OBSERVATION]);

    const result = await useCase.execute({ actorRole: 'Ow' });

    expect(result.emitted).toBe(1);
    expect(Object.keys(posted)).toContain('dynamicAttributes');
    expect(posted.dynamicAttributes).toEqual([
      { dynamicAttributeId: 95, description: expect.stringContaining(OBSERVATION.text) },
      { dynamicAttributeId: 96, description: '987654321' },
      { dynamicAttributeId: 97, description: 'Av. Los Rosales 123' },
      { dynamicAttributeId: 99, description: 'Los Olivos' },
    ]);
    // Orden ASCENDENTE de id (misma regla que `configuration()` del script)
    const ids = posted.dynamicAttributes.map((a: any) => a.dynamicAttributeId);
    expect(ids).toEqual([...ids].sort((a: number, b: number) => a - b));
    // Cero datos fabricados: ninguna descripción vacía ni derivada del DNI
    expect(posted.dynamicAttributes.every((a: any) => String(a.description).trim())).toBe(true);
    expect(posted.dynamicAttributes.map((a: any) => a.description)).not.toContain(
      '60749888',
    );
  });

  it('tipo 49 (RECOJO): viajan 106 celular + 107 DNI + 108 observaciones', async () => {
    const useCase = buildUseCase(recojoOrder(), [OBSERVATION]);

    const result = await useCase.execute({ actorRole: 'Ow' });

    expect(result.emitted).toBe(1);
    expect(posted.documentTypeId).toBe(49);
    expect(posted.dynamicAttributes).toEqual([
      { dynamicAttributeId: 106, description: '987654321' },
      { dynamicAttributeId: 107, description: '60749888' },
      { dynamicAttributeId: 108, description: expect.stringContaining(OBSERVATION.text) },
    ]);
  });

  it('SIN datos reales: la clave dynamicAttributes no viaja (paridad dorada intacta)', async () => {
    const useCase = buildUseCase(
      envioOrder({
        customerPhone: null,
        customerAddress: null,
        customerDistrict: null,
      }),
      [],
    );

    const result = await useCase.execute({ actorRole: 'Ow' });

    expect(result.emitted).toBe(1);
    expect(Object.keys(posted).sort()).toEqual(
      [
        'clientId',
        'declareSii',
        'details',
        'dispatch',
        'documentTypeId',
        'emissionDate',
        'officeId',
        'payments',
        'priceListId',
        'salesId',
        'sellerId',
      ].sort(),
    );
  });

  it('campo vacío → atributo AUSENTE: sin teléfono no hay 96/106; distrito genérico no hay 99', async () => {
    const useCase = buildUseCase(
      envioOrder({
        customerPhone: null,
        customerDistrict: 'LIMA', // no determina distrito (regla del script)
        customerDniRuc: '60749888',
      }),
      [], // sin observaciones locales → sin 95
    );

    await useCase.execute({ actorRole: 'Ow' });

    expect(posted.dynamicAttributes).toEqual([
      { dynamicAttributeId: 97, description: 'Av. Los Rosales 123' },
    ]);

    // Recojo sin teléfono → solo viajan 107 (DNI) y 108 (si hay observaciones)
    const recojo = buildUseCase(recojoOrder({ customerPhone: null }), []);
    await recojo.execute({ actorRole: 'Ow' });
    expect(posted.dynamicAttributes).toEqual([
      { dynamicAttributeId: 107, description: '60749888' },
    ]);
  });

  it('rellena el contacto desde la fuente REAL de Shopify y lo persiste en el journal', async () => {
    const order = envioOrder({
      customerPhone: null,
      customerAddress: null,
      customerDistrict: null,
    });
    contactSource.getDestinations.mockResolvedValue({
      '#1735': {
        city: 'Los Olivos',
        province: 'Lima',
        phone: '987654321',
        address: 'Av. Los Rosales 123',
      },
    });
    const useCase = buildUseCase(order, [], true);

    await useCase.execute({ actorRole: 'Ow' });

    // Misma fuente batch que usa el listado (emission-details.provider)
    expect(contactSource.getDestinations).toHaveBeenCalledWith(['#1735']);
    expect(repo.saveContactFields).toHaveBeenCalledWith(order.id, {
      customerPhone: '987654321',
      customerAddress: 'Av. Los Rosales 123',
      customerDistrict: 'Los Olivos',
    });
    expect(posted.dynamicAttributes).toEqual([
      { dynamicAttributeId: 96, description: '987654321' },
      { dynamicAttributeId: 97, description: 'Av. Los Rosales 123' },
      { dynamicAttributeId: 99, description: 'Los Olivos' },
    ]);
  });

  it('fuente sin datos → no persiste ni inventa: el atributo queda ausente', async () => {
    const order = envioOrder({
      customerPhone: null,
      customerAddress: null,
      customerDistrict: null,
    });
    contactSource.getDestinations.mockResolvedValue({ '#1735': {} });
    const useCase = buildUseCase(order, [], true);

    const result = await useCase.execute({ actorRole: 'Ow' });

    expect(result.emitted).toBe(1);
    expect(repo.saveContactFields).not.toHaveBeenCalled();
    expect(posted.dynamicAttributes).toBeUndefined();
  });

  it('una fuente caída no tumba la emisión: se emite SIN atributos y sin persistir', async () => {
    const order = envioOrder({
      customerPhone: null,
      customerAddress: null,
      customerDistrict: null,
    });
    contactSource.getDestinations.mockRejectedValue(new Error('SHOPIFY_HTTP_503'));
    const useCase = buildUseCase(order, [], true);

    const result = await useCase.execute({ actorRole: 'Ow' });

    expect(result.emitted).toBe(1);
    expect(repo.saveContactFields).not.toHaveBeenCalled();
    expect(posted.dynamicAttributes).toBeUndefined();
  });
});

describe('buildBsaleDynamicAttributes — casos límite del §7.8', () => {
  it('DNI/RUC que no es de 8 ni 11 dígitos → 107 ausente (nunca un código inventado)', () => {
    expect(
      buildBsaleDynamicAttributes({ documentTypeId: 49, customerDniRuc: '12345' }),
    ).toEqual([]);
    expect(
      buildBsaleDynamicAttributes({ documentTypeId: 49, customerDniRuc: '60749888' }),
    ).toEqual([{ dynamicAttributeId: 107, description: '60749888' }]);
  });

  it('distritos genéricos con acentos/mayúsculas se reconocen y se omiten', () => {
    for (const generic of ['Lima', 'LIMA Y CALLAO', 'Callao', 'LIMA (PROVINCIA)']) {
      expect(
        buildBsaleDynamicAttributes({ documentTypeId: 50, customerDistrict: generic }),
      ).toEqual([]);
    }
    expect(
      buildBsaleDynamicAttributes({ documentTypeId: 50, customerDistrict: 'San Martín de Porres' }),
    ).toEqual([{ dynamicAttributeId: 99, description: 'San Martín de Porres' }]);
  });

  it('P5.2 — agencia elegida por el cliente viaja como 92 AGENCIA (doc 50)', () => {
    expect(
      buildBsaleDynamicAttributes({
        documentTypeId: 50,
        deliveryMode: 'courier_branch',
        deliveryCourier: 'shalom',
        deliveryBranchId: '175',
        deliveryBranchName: 'LOS OLIVOS (PRO)',
      }),
    ).toEqual([{ dynamicAttributeId: 92, description: 'SHALOM - AGENCIA 175 - LOS OLIVOS (PRO)' }]);
    expect(
      buildBsaleDynamicAttributes({
        documentTypeId: 50,
        deliveryMode: 'home_delivery',
        deliveryCourier: 'olva',
      }),
    ).toEqual([{ dynamicAttributeId: 92, description: 'OLVA - DOMICILIO' }]);
  });

  it('P5.2 — sin elección real del cliente el 92 queda AUSENTE (nunca derivado)', () => {
    expect(buildBsaleDynamicAttributes({ documentTypeId: 50, customerPhone: '999888777' })).toEqual([
      { dynamicAttributeId: 96, description: '999888777' },
    ]);
    // Recojo (49) jamás lleva AGENCIA, aunque viniera una elección de envío.
    expect(
      buildBsaleDynamicAttributes({
        documentTypeId: 49,
        deliveryMode: 'courier_branch',
        deliveryCourier: 'shalom',
        deliveryBranchId: '175',
      }),
    ).toEqual([]);
  });

  it('campos en blanco ("   ") no producen atributos', () => {
    expect(
      buildBsaleDynamicAttributes({
        documentTypeId: 50,
        customerPhone: '   ',
        customerAddress: '',
        customerDistrict: null,
        observationComment: undefined,
      }),
    ).toEqual([]);
  });
});
