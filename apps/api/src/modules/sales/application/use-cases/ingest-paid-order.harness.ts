import { IngestPaidOrderUseCase, ShopifyOrderPayload } from './ingest-paid-order.use-case';
import { IOrderJournalRepository } from '../../domain/order-journal.repository';

export interface IngestHarness {
  useCase: IngestPaidOrderUseCase;
  mockRepo: jest.Mocked<IOrderJournalRepository>;
  mockObservations: { createFromShopify: jest.Mock };
}

// Harness compartido por los specs split de ingest-paid-order (G-06):
// mocks frescos por test + fixture de orden pagada de Shopify.
export function createIngestHarness(): IngestHarness {
  const mockRepo: jest.Mocked<IOrderJournalRepository> = {
    findByShopifyOrderId: jest.fn(),
    findByBsaleDocumentId: jest.fn(),
    createOrderWithLines: jest.fn(),
    reclassifyDeliveryModality: jest.fn(),
  };
  const mockObservations = {
    createFromShopify: jest.fn().mockResolvedValue({ created: true, observationId: 'obs-1' }),
  };
  const useCase = new IngestPaidOrderUseCase(mockRepo, mockObservations as any);

  return { useCase, mockRepo, mockObservations };
}

export const samplePaidOrder: ShopifyOrderPayload = {
  shopifyOrderId: '6190482190',
  orderNumber: '#1842',
  financialStatus: 'paid',
  cancelledAt: null,
  totalPricePen: '171.00',
  customerDniRuc: '72849102',
  customerName: 'María Fernanda Ríos',
  shippingTitle: 'ENVIO LIMA',
  shippingPricePen: '12.00',
  lineItems: [
    {
      shopifyVariantId: '49085196468324',
      bsaleVariantId: 1534,
      quantity: 1,
      unitPricePen: '159.00',
      discountPen: '0.00',
    },
  ],
};
