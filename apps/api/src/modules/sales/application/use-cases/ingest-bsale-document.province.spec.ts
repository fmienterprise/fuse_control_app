import { OrderState } from '@fuse/shared-types';
import {
  extractClientInfo,
  IngestBsaleDocumentUseCase,
} from './ingest-bsale-document.use-case';
import { IOrderJournalRepository } from '../../domain/order-journal.repository';
import {
  buildRawBsaleDoc,
  createIngestBsaleHarness,
} from './ingest-bsale-document.harness';

describe('IngestBsaleDocumentUseCase (T9b — S5 multi-canal)', () => {
  let useCase: IngestBsaleDocumentUseCase;
  let mockRepo: jest.Mocked<IOrderJournalRepository>;
  let mockBsaleErp: { readDocumentWithAttributes: jest.Mock };
  let mockAudit: { write: jest.Mock };

  beforeEach(() => {
    ({ useCase, mockRepo, mockBsaleErp, mockAudit } = createIngestBsaleHarness());
  });

  describe('BSale customerProvince extraction and persistence', () => {
    it('extractClientInfo derives customerProvince from resolved location, with doc.province and client.province fallbacks', () => {
      expect(
        extractClientInfo({}, [
          { name: 'DIRECCION', value: 'Jr. Lima 123' },
          { name: 'CIUDAD', value: 'Abancay, Apurímac' },
        ]),
      ).toMatchObject({
        customerAddress: 'Jr. Lima 123',
        customerDistrict: 'Abancay, Apurímac',
        customerProvince: 'Apurímac',
      });

      expect(
        extractClientInfo({}, [
          { name: 'DIRECCION', value: 'Av. Grau 50' },
          { name: 'CIUDAD', value: 'Barranca, Lima' },
        ]),
      ).toMatchObject({
        customerDistrict: 'Barranca, Lima',
        customerProvince: 'Lima Provincias',
      });

      expect(
        extractClientInfo(
          { province: '  Arequipa  ', client: { city: 'Cayma', province: 'Cusco' } },
          [],
        ),
      ).toMatchObject({
        customerDistrict: 'Cayma',
        customerProvince: 'Arequipa',
      });

      expect(
        extractClientInfo({ client: { city: 'Wanchaq', province: '  Cusco  ' } }, []),
      ).toMatchObject({
        customerDistrict: 'Wanchaq',
        customerProvince: 'Cusco',
      });

      expect(extractClientInfo({ client: { city: 'Los Olivos' } }, [])).toMatchObject({
        customerDistrict: 'Los Olivos',
        customerProvince: null,
      });
    });

    it('persists customerProvince via createOrderWithLines for BSale REDES orders while keeping saveContactFields intact', async () => {
      const attrs = [
        { name: 'DNI', value: '72872591' },
        { name: 'CELULAR', value: '912523375' },
        { name: 'DIRECCION', value: 'Jr. Lima 123' },
        { name: 'CIUDAD', value: 'Abancay, Apurímac' },
        { name: 'AGENCIA', value: 'SHALOM' },
      ];
      const rawDoc = buildRawBsaleDoc({
        id: 95101,
        serialNumber: 'TK05-2101',
        documentType: { id: 45 },
        seller: { id: 10 },
        attributes: attrs,
      });
      mockBsaleErp.readDocumentWithAttributes.mockResolvedValueOnce({
        document: rawDoc,
        rawAttributes: attrs,
      });
      mockRepo.saveContactFields = jest.fn().mockResolvedValueOnce(undefined);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({
        id: 'journal-redes-apurimac',
        salesId: 'BSALE-95101',
        channel: 'REDES',
        state: OrderState.COMPLETED,
      });

      await useCase.execute({ bsaleDocumentId: 95101 });

      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'BSALE',
          channel: 'REDES',
          customerProvince: 'Apurímac',
        }),
      );
      expect(mockRepo.saveContactFields).toHaveBeenCalledWith('journal-redes-apurimac', {
        customerPhone: '912523375',
        customerAddress: 'Jr. Lima 123',
        customerDistrict: 'Abancay, Apurímac',
        customerCarrierHint: 'SHALOM',
      });
    });

    it('persists Lima Provincias for Lima region provinces like Huaura and Barranca', async () => {
      const attrs = [
        { name: 'DIRECCION', value: 'Calle Real 45' },
        { name: 'CIUDAD', value: 'Lima / Huaura / Huaura / Huaura' },
      ];
      const rawDoc = buildRawBsaleDoc({
        id: 95102,
        serialNumber: 'TK05-2102',
        documentType: { id: 45 },
        seller: { id: 10 },
        attributes: attrs,
      });
      mockBsaleErp.readDocumentWithAttributes.mockResolvedValueOnce({
        document: rawDoc,
        rawAttributes: attrs,
      });
      mockRepo.saveContactFields = jest.fn().mockResolvedValueOnce(undefined);
      mockRepo.createOrderWithLines.mockResolvedValueOnce({
        id: 'journal-redes-huaura',
        salesId: 'BSALE-95102',
        channel: 'REDES',
        state: OrderState.COMPLETED,
      });

      await useCase.execute({ bsaleDocumentId: 95102 });

      expect(mockRepo.createOrderWithLines).toHaveBeenCalledWith(
        expect.objectContaining({
          customerProvince: 'Lima Provincias',
        }),
      );
      expect(mockRepo.saveContactFields).toHaveBeenCalledWith('journal-redes-huaura', {
        customerPhone: null,
        customerAddress: 'Calle Real 45',
        customerDistrict: 'Lima / Huaura / Huaura / Huaura',
        customerCarrierHint: null,
      });
    });

    it('omits customerProvince from createOrderWithLines when no province can be resolved', async () => {
      const rawDoc = buildRawBsaleDoc({
        id: 95103,
        serialNumber: 'NV01-2103',
        documentType: { id: 51 },
        seller: { id: 7 },
      });
      mockBsaleErp.readDocumentWithAttributes.mockResolvedValueOnce({
        document: rawDoc,
        rawAttributes: [],
      });
      mockRepo.createOrderWithLines.mockResolvedValueOnce({
        id: 'journal-tienda-no-prov',
        salesId: 'BSALE-95103',
        channel: 'TIENDA',
        state: OrderState.COMPLETED,
      });

      await useCase.execute({ bsaleDocumentId: 95103 });

      const createPayload = mockRepo.createOrderWithLines.mock.calls[0][0];
      expect(createPayload).not.toHaveProperty('customerProvince');
    });
  });
});
