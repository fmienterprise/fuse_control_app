import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ShippingController } from './shipping.controller';

const BASE_ORDER = {
  id: '11111111-1111-4111-8111-111111111111',
  orderNumber: '#1750',
  salesId: 'SHOPIFY-99001750',
  customerName: 'Ana Maria Perez Gomez',
  customerDniRuc: '71234567',
  grossTotalPen: '149.90',
  shippingGuideNumber: null as string | null,
};

function makeController(opts?: {
  orders?: any[];
  queryRawRows?: any[];
  emissionDetailsProvider?: { getDetails: jest.Mock } | undefined;
  audit?: { write: jest.Mock } | undefined;
}) {
  const orders = opts?.orders ?? [BASE_ORDER];
  const prisma = {
    orderJournal: {
      findMany: jest.fn().mockResolvedValue(orders),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn().mockResolvedValue(opts?.queryRawRows ?? []),
  };
  const audit = opts?.audit ?? { write: jest.fn().mockResolvedValue(null) };

  const controller = new ShippingController(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    prisma as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    audit as any,
    undefined,
    opts?.emissionDetailsProvider as any,
  );

  return { controller, prisma, audit };
}

describe('ShippingController — Olva Chrome extension endpoints (S8 / T8a)', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  describe('GET /shipping/shipments/:orderNumber/olva-prefill', () => {
    it('returns sanitized prefill data using env sender and Shopify delivery details', async () => {
      process.env.FUSE_SENDER_NAME = 'FUSE APPAREL S.A.C.';
      process.env.FUSE_SENDER_DOCUMENT = '20611213388';
      process.env.FUSE_SENDER_PHONE = '997556605';

      const emissionDetailsProvider = {
        getDetails: jest.fn().mockResolvedValue({
          street: 'Av. Los Próceres 450',
          reference: 'Frente al parque',
          city: 'Puente Piedra',
          province: 'Lima',
          receiverPhone: '987654321',
          deliveryType: 'D',
        }),
      };

      const { controller } = makeController({
        queryRawRows: [
          {
            shipping_guide_number: null,
            customer_address: null,
            customer_district: null,
            customer_province: null,
            customer_phone: null,
            quote_bulto: 'Caja S',
          },
        ],
        emissionDetailsProvider,
      });

      const res = await controller.getOlvaPrefill('#1750');

      expect(res).toEqual({
        success: true,
        orderId: BASE_ORDER.id,
        orderNumber: '#1750',
        salesId: 'SHOPIFY-99001750',
        senderFromEnv: true,
        sender: {
          documentType: 'RUC',
          documentNumber: '20611213388',
          firstNames: 'FUSE APPAREL S.A.C.',
          phone: '997556605',
        },
        origin: {
          headquarterId: '43',
          headquarterName: 'SEDE LIMA',
          ubigeoCode: '150112',
          ubigeoId: '1403',
          label: 'OLVA LIMA (Independencia)',
        },
        receiver: {
          documentType: 'DNI',
          documentNumber: '71234567',
          firstNames: 'Ana Maria',
          lastName: 'Perez Gomez',
          phone: '987654321',
        },
        destination: {
          address: 'Av. Los Próceres 450',
          reference: 'Frente al parque',
          district: 'Puente Piedra',
          province: 'Lima',
          deliveryType: 'D',
        },
        package: {
          bulto: 'Caja S',
          declaredValuePen: 149.9,
          articleId: 227,
        },
        alreadyEmitted: false,
        existingGuideNumber: null,
      });
      expect(emissionDetailsProvider.getDetails).toHaveBeenCalledTimes(1);
    });

    it('prioritizes edited FUSE Control customer_address/district/province/phone over stale Shopify delivery details', async () => {
      process.env.FUSE_SENDER_NAME = 'FUSE APPAREL S.A.C.';
      process.env.FUSE_SENDER_DOCUMENT = '20611213388';
      process.env.FUSE_SENDER_PHONE = '997556605';

      const emissionDetailsProvider = {
        getDetails: jest.fn().mockResolvedValue({
          street: 'Ate, santa clara, av santa rosa, mz c lt 5',
          reference: 'Ref vieja',
          city: 'Lima',
          province: 'Lima (departamento)',
          receiverPhone: '900000000',
          deliveryType: 'D',
        }),
      };

      const { controller } = makeController({
        queryRawRows: [
          {
            shipping_guide_number: null,
            customer_address: 'Real Plaza Santa Clara olva oficina',
            customer_district: 'Ate',
            customer_province: 'Lima',
            customer_phone: '+51949167087',
            quote_bulto: 'caja_xs',
          },
        ],
        emissionDetailsProvider,
      });

      const res = await controller.getOlvaPrefill('#1750');
      expect(res.destination.address).toBe('Real Plaza Santa Clara olva oficina');
      expect(res.destination.district).toBe('Ate');
      expect(res.destination.province).toBe('Lima');
      expect(res.receiver.phone).toBe('949167087');
    });

    it('falls back to FUSE public RUC when env is missing and survives Shopify provider errors', async () => {
      delete process.env.FUSE_SENDER_NAME;
      delete process.env.FUSE_SENDER_DOCUMENT;
      delete process.env.FUSE_SENDER_PHONE;

      const emissionDetailsProvider = {
        getDetails: jest.fn().mockRejectedValue(new Error('SHOPIFY_NOT_CONFIGURED')),
      };

      const { controller } = makeController({
        orders: [{ ...BASE_ORDER, shippingGuideNumber: '46009999-26' }],
        queryRawRows: [
          {
            shipping_guide_number: '46009999-26',
            customer_address: 'Jr. Las Flores 123',
            customer_district: 'Los Olivos',
            customer_phone: '911222333',
            quote_bulto: null,
          },
        ],
        emissionDetailsProvider,
      });

      const res = await controller.getOlvaPrefill('#1750');

      expect(res.senderFromEnv).toBe(false);
      expect(res.sender).toEqual({
        documentType: 'RUC',
        documentNumber: '20611213388',
        firstNames: 'FUSE APPAREL S.A.C.',
        phone: '997556605',
      });
      expect(res.destination).toEqual({
        address: 'Jr. Las Flores 123',
        reference: '',
        district: 'Los Olivos',
        province: '',
        deliveryType: 'D',
      });
      expect(res.receiver.phone).toBe('911222333');
      expect(res.alreadyEmitted).toBe(true);
      expect(res.existingGuideNumber).toBe('46009999-26');
    });

    it('throws NotFoundException when order does not exist in window', async () => {
      const { controller } = makeController({ orders: [] });

      await expect(controller.getOlvaPrefill('#9999')).rejects.toThrow(NotFoundException);
    });
  });

  describe('POST /shipping/shipments/:orderNumber/attach-olva-guide', () => {
    it('normalizes PDF base64, persists guide, updates tariff when costPen > 0, and writes audit log', async () => {
      const { controller, prisma, audit } = makeController();
      const user = { id: 'user-1', role: 'OPERATOR' } as any;

      const res = await controller.attachOlvaGuideFromExtension(
        '#1750',
        {
          guideNumber: '  46001234-26  ',
          costPen: 7.5,
          pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK',
          filename: 'rotulo-46001234.pdf',
          presaleId: 12345,
          originLabel: 'OLVA LIMA (Independencia)',
        },
        user,
      );

      expect(res).toEqual({
        success: true,
        carrier: 'olva',
        orderId: BASE_ORDER.id,
        orderNumber: '#1750',
        guideNumber: '46001234-26',
        hasPdf: true,
      });

      // 1st $executeRaw: persistGuideRecord UPDATE; 2nd $executeRaw: quote_tariff_pen UPDATE
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);
      const firstCallArgs = prisma.$executeRaw.mock.calls[0];
      expect(firstCallArgs).toContain('olva');
      expect(firstCallArgs).toContain('46001234-26');
      expect(firstCallArgs).toContain('data:application/pdf;base64,JVBERi0xLjQK');
      expect(firstCallArgs).toContain('olva_extension');

      const secondCallArgs = prisma.$executeRaw.mock.calls[1];
      expect(secondCallArgs).toContain('7.50');

      expect(audit.write).toHaveBeenCalledWith({
        userId: 'user-1',
        actorRole: 'OPERATOR',
        actionCode: 'OLVA_GUIDE_ATTACHED_FROM_EXTENSION',
        targetRef: BASE_ORDER.id,
        payloadDiff: {
          orderNumber: '#1750',
          guideNumber: '46001234-26',
          costPen: 7.5,
          hasPdf: true,
          originLabel: 'OLVA LIMA (Independencia)',
        },
      });
    });

    it('adds data:application/pdf;base64, prefix when raw base64 is provided', async () => {
      const { controller, prisma } = makeController();

      const res = await controller.attachOlvaGuideFromExtension('#1750', {
        guideNumber: '46005555-26',
        pdfBase64: 'JVBERi0xLjQK',
      });

      expect(res.hasPdf).toBe(true);
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
      expect(prisma.$executeRaw.mock.calls[0]).toContain(
        'data:application/pdf;base64,JVBERi0xLjQK',
      );
    });

    it('throws BadRequestException when guideNumber is missing or empty', async () => {
      const { controller, prisma, audit } = makeController();

      await expect(
        controller.attachOlvaGuideFromExtension('#1750', { guideNumber: '   ' }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(audit.write).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when order is unknown', async () => {
      const { controller, prisma, audit } = makeController({ orders: [] });

      await expect(
        controller.attachOlvaGuideFromExtension('#9999', { guideNumber: '46001234-26' }),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(audit.write).not.toHaveBeenCalled();
    });

    // --- Validación de destinatario (incidente 21/12: rótulo sobre #1772) ---

    const ACTIVE_WITH_PHONE = { ...BASE_ORDER, customer_phone: '+51949167087' };

    it('adjunta al pedido activo cuando el destinatario del carrito coincide', async () => {
      const { controller, prisma } = makeController({ orders: [ACTIVE_WITH_PHONE] });

      const res = await controller.attachOlvaGuideFromExtension('#1750', {
        guideNumber: '46007777-26',
        pdfBase64: 'JVBERi0xLjQK',
        receiverPhone: '949167087',
        receiverDocument: '71234567',
      });

      expect(res.redirected).toBeUndefined();
      expect(res.staged).toBeUndefined();
      expect(res.orderNumber).toBe('#1750');
      expect(prisma.$executeRaw.mock.calls[0]).toContain(BASE_ORDER.id);
    });

    it('rutea el rótulo al pedido que corresponde cuando el destinatario no coincide', async () => {
      const other = { id: '22222222-2222-4222-8222-222222222222', orderNumber: 'TK09-1095' };
      const { controller, prisma, audit } = makeController({
        orders: [ACTIVE_WITH_PHONE],
        queryRawRows: [other],
      });

      const res = await controller.attachOlvaGuideFromExtension('#1750', {
        guideNumber: '46008888-26',
        pdfBase64: 'JVBERi0xLjQK',
        receiverPhone: '960967892',
        receiverDocument: '72995895',
        receiverName: 'Patrick Mc Gregor',
      });

      expect(res.redirected).toBe(true);
      expect(res.redirectedFrom).toBe('#1750');
      expect(res.orderNumber).toBe('TK09-1095');
      expect(res.hasPdf).toBe(true);
      // El UPDATE de persistGuideRecord apunta al pedido correcto
      expect(prisma.$executeRaw.mock.calls[0]).toContain(other.id);
      expect(audit.write).toHaveBeenCalledWith(
        expect.objectContaining({ targetRef: other.id, actionCode: 'OLVA_GUIDE_ATTACHED_FROM_EXTENSION' }),
      );
    });

    it('guarda el PDF en la bandeja de rótulos sin asignar cuando no hay coincidencia', async () => {
      const { controller, prisma, audit } = makeController({
        orders: [ACTIVE_WITH_PHONE],
        queryRawRows: [],
      });

      const res = await controller.attachOlvaGuideFromExtension('#1750', {
        guideNumber: '46009999-26',
        pdfBase64: 'JVBERi0xLjQK',
        receiverPhone: '960967892',
        receiverDocument: '72995895',
        receiverName: 'Patrick Mc Gregor',
      });

      expect(res.staged).toBe(true);
      expect(res.orderNumber).toBeNull();
      expect(res.hasPdf).toBe(true);

      const calls = prisma.$executeRaw.mock.calls.map((c) => c.join('|'));
      const staging = calls.find((s) => s.includes('olva_label_staging'));
      expect(staging).toBeTruthy();
      expect(staging).toContain('46009999-26');
      expect(staging).toContain('data:application/pdf;base64,JVBERi0xLjQK');
      // Jamás se escribe la guía en un pedido abierto
      expect(calls.find((s) => s.includes('shipping_carrier'))).toBeUndefined();

      expect(audit.write).toHaveBeenCalledWith(
        expect.objectContaining({ actionCode: 'OLVA_LABEL_STAGED' }),
      );
    });

    it('rechaza sin PDF cuando el destinatario no coincide (todavía no hay nada que perder)', async () => {
      const { controller, prisma, audit } = makeController({
        orders: [ACTIVE_WITH_PHONE],
        queryRawRows: [],
      });

      await expect(
        controller.attachOlvaGuideFromExtension('#1750', {
          guideNumber: '46001111-26',
          receiverPhone: '960967892',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(audit.write).not.toHaveBeenCalled();
    });
  });
});
