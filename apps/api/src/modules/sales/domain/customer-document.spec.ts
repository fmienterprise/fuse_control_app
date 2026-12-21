import {
  inferCustomerDocumentType,
  resolveBsaleClientFlags,
  resolveCustomerDocumentFromShopify,
  validateCustomerDocument,
} from '@fuse/shared-types';

describe('Customer document domain rules (DNI / CE / RUC / PASAPORTE)', () => {
  it('reads explicit customer_document_type and customer_document_number from Shopify note_attributes', () => {
    expect(
      resolveCustomerDocumentFromShopify({
        noteAttributes: [
          { name: 'customer_document_type', value: 'CE' },
          { name: 'customer_document_number', value: '007860485' },
        ],
        company: '007860485',
      }),
    ).toEqual({ documentType: 'CE', documentNumber: '007860485' });

    expect(
      resolveCustomerDocumentFromShopify({
        noteAttributes: [
          { name: 'customer_document_type', value: 'PASAPORTE' },
          { name: 'customer_document_number', value: '120987654' },
        ],
        company: '120987654',
      }),
    ).toEqual({ documentType: 'PASAPORTE', documentNumber: '120987654' });
  });

  it('infers document type strictly by pattern when note_attributes are absent (legacy orders)', () => {
    expect(inferCustomerDocumentType('72979909')).toBe('DNI');
    expect(inferCustomerDocumentType('007860485')).toBe('CE');
    expect(inferCustomerDocumentType('20611213388')).toBe('RUC');
    expect(inferCustomerDocumentType('10456789012')).toBe('RUC');
    expect(inferCustomerDocumentType('15123456789')).toBe('RUC');
    expect(inferCustomerDocumentType('PE123456')).toBe('PASAPORTE');
    expect(inferCustomerDocumentType('00000000')).toBeNull();
    expect(inferCustomerDocumentType('000000000')).toBeNull();
    expect(inferCustomerDocumentType('99123456789')).toBeNull(); // invalid RUC prefix
  });

  it('returns null without throwing when both note_attributes and company are empty', () => {
    expect(resolveCustomerDocumentFromShopify({ noteAttributes: [], company: '' })).toEqual({
      documentType: null,
      documentNumber: null,
    });
  });

  it('maps BSale flags (companyOrPerson, isForeigner) accurately per document type', () => {
    expect(resolveBsaleClientFlags('DNI')).toEqual({ companyOrPerson: 0, isForeigner: 0 });
    expect(resolveBsaleClientFlags('CE')).toEqual({ companyOrPerson: 0, isForeigner: 1 });
    expect(resolveBsaleClientFlags('RUC')).toEqual({ companyOrPerson: 1, isForeigner: 0 });
    expect(resolveBsaleClientFlags('PASAPORTE')).toEqual({ companyOrPerson: 0, isForeigner: 1 });
  });

  it('rejects mismatched explicit type and number', () => {
    expect(validateCustomerDocument('72979909', 'CE').valid).toBe(false);
    expect(validateCustomerDocument('007860485', 'DNI').valid).toBe(false);
    expect(validateCustomerDocument('007860485', 'CE')).toEqual({
      valid: true,
      documentType: 'CE',
      documentNumber: '007860485',
    });
  });
});
