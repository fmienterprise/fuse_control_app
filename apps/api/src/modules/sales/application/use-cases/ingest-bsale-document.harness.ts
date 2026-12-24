/**
 * Harness compartido por los specs split de ingest-bsale-document (G-06):
 * mocks frescos por test (repo/ERP/auditoría) vía `createIngestBsaleHarness`
 * y el fixture `buildRawBsaleDoc` — cero lógica de negocio. Los specs
 * temáticos mantienen títulos y cuerpos verbatim.
 */
import { IngestBsaleDocumentUseCase } from './ingest-bsale-document.use-case';
import { IOrderJournalRepository } from '../../domain/order-journal.repository';
import { BsaleErpAdapter } from '../../../../shared/adapters/bsale/bsale-erp.adapter';
import { IAuditLogPort } from '../ports/audit-log.port';

export interface IngestBsaleHarness {
  useCase: IngestBsaleDocumentUseCase;
  mockRepo: jest.Mocked<IOrderJournalRepository>;
  mockBsaleErp: { readDocumentWithAttributes: jest.Mock };
  mockAudit: { write: jest.Mock };
}
export function createIngestBsaleHarness(): IngestBsaleHarness {
  const mockRepo: jest.Mocked<IOrderJournalRepository> = {
    findByShopifyOrderId: jest.fn(),
    findByBsaleDocumentId: jest.fn().mockResolvedValue(null),
    findBySalesId: jest.fn().mockResolvedValue(null),
    createOrderWithLines: jest.fn(),
    saveState: jest.fn().mockResolvedValue(undefined),
    transitionToBsaleVoided: jest.fn().mockResolvedValue(true),
  };
  const mockBsaleErp: { readDocumentWithAttributes: jest.Mock } = {
    readDocumentWithAttributes: jest.fn(),
  };
  const mockAudit: { write: jest.Mock } = {
    write: jest.fn().mockResolvedValue({ id: 'audit-1' }),
  };

  const useCase = new IngestBsaleDocumentUseCase(
    mockRepo,
    mockBsaleErp as unknown as BsaleErpAdapter,
    mockAudit as unknown as IAuditLogPort,
  );
  return { useCase, mockRepo, mockBsaleErp, mockAudit };
}

export const buildRawBsaleDoc = (overrides: Record<string, any> = {}) => ({
  id: 95001,
  number: 6235,
  serialNumber: 'B001-0006235',
  emissionDate: 1764604800, // 2025-12-01T16:00:00Z
  state: 0,
  totalAmount: 159.0,
  documentType: { id: 50 },
  seller: { id: 8 },
  office: { id: 3 },
  client: {
    id: 401,
    code: '72849102',
    firstName: 'María',
    lastName: 'Ríos',
  },
  details: {
    items: [
      {
        id: 1001,
        quantity: 1,
        totalUnitValue: 159.0,
        netUnitValue: 134.745762711864,
        discount: 0,
        totalDiscount: 0,
        variant: { id: 1534 },
      },
      {
        id: 1002,
        quantity: 1,
        totalUnitValue: 12.0,
        netUnitValue: 10.169491525424,
        discount: 0,
        totalDiscount: 0,
        variant: { id: 453 },
      },
    ],
  },
  payments: {
    items: [
      {
        id: 501,
        amount: 171.0,
        recordDate: 1764605000,
        paymentType: { id: 9 },
      },
    ],
  },
  ...overrides,
});
