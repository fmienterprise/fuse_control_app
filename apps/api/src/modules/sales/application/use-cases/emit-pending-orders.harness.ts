/**
 * Harness compartido por los specs split de emit-pending-orders (G-06):
 * perfiles BSale de prueba, actor de sesión, fixture de orden emitible y
 * fábricas de mocks/repo en memoria — cero lógica de negocio, solo datos
 * y cableado de test. Los specs temáticos mantienen títulos y cuerpos verbatim.
 */
import { OrderState } from '@fuse/shared-types';
import { EmissionOrder, IEmissionJournalRepository } from './emit-pending-orders.use-case';
import { IErpPort } from '../../../../shared/ports/erp.port';
import { ISalesEmitConfigPort } from '../../../../shared/ports/sales-emit-config.port';
import {
  BsaleEmissionProfile,
  BsaleEmissionProfileResolver,
} from '../../../../shared/adapters/bsale/bsale-emission-profile';
import { IAuditLogPort } from '../ports/audit-log.port';

export interface EmissionHarnessMocks {
  mockRepo: jest.Mocked<IEmissionJournalRepository>;
  mockErp: jest.Mocked<IErpPort>;
  mockAudit: jest.Mocked<IAuditLogPort>;
  mockEmitConfig: jest.Mocked<ISalesEmitConfigPort>;
}
/** Perfil DEMO que el descubrimiento resuelve en el mundo de estas pruebas. */
export const DEMO_PROFILE: BsaleEmissionProfile = {
  docTypeRecojo: 88,
  docTypeEnvio: 88,
  officeId: 1,
  sellerId: undefined,
  priceListId: 22,
  paymentTypeId: 1,
  taxId: '[1]',
};

/** Perfil de la instancia en que los scripts de Samir YA emitieron. */
export const PRODUCTION_PROFILE: BsaleEmissionProfile = {
  docTypeRecojo: 49,
  docTypeEnvio: 50,
  officeId: 3,
  sellerId: 8,
  priceListId: 4,
  paymentTypeId: 14,
  taxId: '[1]',
};

export const resolverOf = (profile: BsaleEmissionProfile): BsaleEmissionProfileResolver => ({
  resolve: async () => profile,
});

export const actor = { userId: 'user-uuid-1', actorRole: 'Ow', ipAddress: '127.0.0.1' };

export const PROFILE_ENV_KEYS = [
  'BSALE_DOC_TYPE_RECOJO',
  'BSALE_DOC_TYPE_ENVIO',
  'BSALE_OFFICE_ID',
  'BSALE_SELLER_ID',
  'BSALE_PRICE_LIST_ID',
  'BSALE_PAYMENT_TYPE_ID',
  'BSALE_TAX_ID',
];

/** Orden emitible base de la suite TDD (HU-004). */
export const baseTddOrder = (): EmissionOrder => ({
  id: 'order-uuid-1',
  shopifyOrderId: '6190482190',
  orderNumber: '#1724',
  salesId: 'SHOPIFY-6190482190',
  state: OrderState.RECEIVED,
  documentTypeId: 50,
  shippingServiceVariantId: 453,
  bsaleDocumentId: null,
  customerDniRuc: '60749888',
  customerName: 'María Fernanda Ríos',
  grossTotalPen: '171.00',
  paidAt: new Date('2026-11-10T16:45:00.000Z'),
  lines: [
    {
      id: 'line-uuid-1',
      shopifyVariantId: '49085196468324',
      bsaleVariantId: 0, // El webhook siempre guarda 0: se cruza con variant_mappings
      quantity: 1,
      shopifyUnitPricePen: '159.00',
      allocatedDiscountPen: '0.00',
    },
  ],
});

/** Orden emitible base del guard antifraude (HU-007 CA-5). */
export const baseFraudHoldOrder = (): EmissionOrder => ({
  id: 'order-uuid-hold',
  shopifyOrderId: '6190482191',
  orderNumber: '#1750',
  salesId: 'SHOPIFY-6190482191',
  state: OrderState.RECEIVED,
  documentTypeId: 50,
  shippingServiceVariantId: 453,
  bsaleDocumentId: null,
  customerDniRuc: '60749888',
  customerName: 'María Fernanda Ríos',
  grossTotalPen: '171.00',
  paidAt: new Date('2026-11-10T16:45:00.000Z'),
  lines: [
    {
      id: 'line-uuid-hold',
      shopifyVariantId: '49085196468324',
      bsaleVariantId: 1563,
      quantity: 1,
      shopifyUnitPricePen: '159.00',
      allocatedDiscountPen: '0.00',
    },
  ],
});

export function createTddMocks(): EmissionHarnessMocks {
  const mockRepo: jest.Mocked<IEmissionJournalRepository> = {
    findPendingEmission: jest.fn(),
    findReviewRequired: jest.fn().mockResolvedValue([]),
    resolveBsaleVariantIds: jest.fn().mockResolvedValue({ '49085196468324': 1563 }),
    persistComputedLines: jest.fn().mockResolvedValue(undefined),
    saveState: jest.fn().mockResolvedValue(undefined),
    listObservations: jest.fn().mockResolvedValue([]),
    saveContactFields: jest.fn().mockResolvedValue(undefined),
    isFraudHeld: jest.fn().mockResolvedValue(false),
  };
  const mockErp: jest.Mocked<IErpPort> = {
    fetchOfficeStocks: jest.fn().mockResolvedValue([]),
    fetchVariantPrices: jest.fn().mockResolvedValue([]),
    fetchStockHistory: jest.fn().mockResolvedValue([]),
    emitSalesDocument: jest.fn().mockResolvedValue({
      documentId: 89412,
      salesId: 'SHOPIFY-6190482190',
      serialNumber: 'TK08-1066',
    }),
    resolveOrCreateClient: jest.fn().mockResolvedValue(9012),
    addDocumentComment: jest.fn().mockResolvedValue(undefined),
    addClientNote: jest.fn().mockResolvedValue({ clientId: 9012, note: '' }),
    readDocumentObservations: jest.fn(),
    readClientNote: jest.fn(),
  };
  const mockAudit: jest.Mocked<IAuditLogPort> = {
    write: jest.fn().mockResolvedValue({ id: 'audit-1' }),
  };
  // Puerto de configuración (G-07): doble con el default histórico (apagado).
  const mockEmitConfig: jest.Mocked<ISalesEmitConfigPort> = {
    isAutoRetryEnabled: jest.fn(() => false),
  };
  return { mockRepo, mockErp, mockAudit, mockEmitConfig };
}

export function createFraudHoldMocks(): EmissionHarnessMocks {
  const mockRepo: jest.Mocked<IEmissionJournalRepository> = {
    findPendingEmission: jest.fn(),
    findReviewRequired: jest.fn().mockResolvedValue([]),
    resolveBsaleVariantIds: jest.fn().mockResolvedValue({ '49085196468324': 1563 }),
    persistComputedLines: jest.fn().mockResolvedValue(undefined),
    saveState: jest.fn().mockResolvedValue(undefined),
    listObservations: jest.fn().mockResolvedValue([]),
    saveContactFields: jest.fn().mockResolvedValue(undefined),
    isFraudHeld: jest.fn().mockResolvedValue(false),
  };
  const mockErp: jest.Mocked<IErpPort> = {
    fetchOfficeStocks: jest.fn().mockResolvedValue([]),
    fetchVariantPrices: jest.fn().mockResolvedValue([]),
    fetchStockHistory: jest.fn().mockResolvedValue([]),
    emitSalesDocument: jest.fn().mockResolvedValue({
      documentId: 89413,
      salesId: 'SHOPIFY-6190482191',
    }),
    resolveOrCreateClient: jest.fn().mockResolvedValue(9012),
    addDocumentComment: jest.fn().mockResolvedValue(undefined),
    addClientNote: jest.fn().mockResolvedValue({ clientId: 9012, note: '' }),
    readDocumentObservations: jest.fn(),
    readClientNote: jest.fn(),
  };
  const mockAudit: jest.Mocked<IAuditLogPort> = { write: jest.fn().mockResolvedValue({ id: 'audit-1' }) };
  // Puerto de configuración (G-07): doble con el default histórico (apagado).
  const mockEmitConfig: jest.Mocked<ISalesEmitConfigPort> = {
    isAutoRetryEnabled: jest.fn(() => false),
  };
  return { mockRepo, mockErp, mockAudit, mockEmitConfig };
}

export function wireTddRepo(
  orders: () => EmissionOrder[],
  mockRepo: jest.Mocked<IEmissionJournalRepository>,
): void {
  mockRepo.findPendingEmission.mockImplementation(async () =>
    orders().filter(
      (o) =>
        [OrderState.RECEIVED, OrderState.VALIDATED, OrderState.MAY_WRITE].includes(o.state) &&
        !o.bsaleDocumentId,
    ),
  );
  mockRepo.saveState.mockImplementation(async (orderId, state, patch) => {
    const o = orders().find((x) => x.id === orderId);
    if (!o) return;
    o.state = state;
    if (patch?.bsaleDocumentId) o.bsaleDocumentId = patch.bsaleDocumentId;
    if (patch?.errorCode !== undefined) o.errorCode = patch.errorCode;
    if (patch?.reviewContext !== undefined) o.reviewContext = patch.reviewContext;
  });
}

export function wireFraudHoldRepo(
  orders: () => EmissionOrder[],
  mockRepo: jest.Mocked<IEmissionJournalRepository>,
): void {
  mockRepo.findPendingEmission.mockImplementation(async () => [...orders()]);
  mockRepo.saveState.mockImplementation(async (orderId, state, patch) => {
    const order = orders().find((o) => o.id === orderId);
    if (!order) return;
    order.state = state;
    if (patch?.bsaleDocumentId) order.bsaleDocumentId = patch.bsaleDocumentId;
  });
}
