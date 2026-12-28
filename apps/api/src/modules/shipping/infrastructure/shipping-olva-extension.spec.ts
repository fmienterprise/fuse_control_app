import { BadRequestException, NotFoundException } from '@nestjs/common';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { ShippingController } from './shipping.controller';
import { OlvaRegistryClient } from '../../../shared/adapters/olva/olva-registry.client';
import { OlvaPrefillUseCase } from '../application/olva-prefill.use-case';
import { OlvaCatalogsUseCase } from '../application/olva-catalogs.use-case';
import { OlvaExtensionUseCase } from '../application/olva-extension.use-case';
import { QuoteOlvaUseCase } from '../application/quote-shipment.use-case';
import { PrismaShippingDataAdapter } from './prisma-shipping-data.adapter';
import { DocumentStorageService } from '../../../shared/infrastructure/document-storage.service';
import { olvaTypedStores } from './shipping-tracking.harness';

const BASE_ORDER = {
  id: '11111111-1111-4111-8111-111111111111',
  orderNumber: '#1750',
  salesId: 'SHOPIFY-99001750',
  customerName: 'Ana Maria Perez Gomez',
  customerDniRuc: '71234567',
  grossTotalPen: '149.90',
  shippingGuideNumber: null as string | null,
};

// Fase 1 (DB-02): la columna solo recibe `shipping-docs/{orderId}/{sha256}.pdf`.
const storageTmpDir = `${os.tmpdir()}/fuse-olva-ext-spec`;
const LABEL_REF_RE = /shipping-docs\/11111111-1111-4111-8111-111111111111\/[a-f0-9]{64}\.pdf/;

function makeController(opts?: {
  orders?: any[];
  queryRawRows?: any[];
  emissionDetailsProvider?: { getDetails: jest.Mock } | undefined;
  audit?: { write: jest.Mock } | undefined;
  olvaRegistry?: { stores?: jest.Mock; quoteViaRegistry?: jest.Mock; ubigeos?: jest.Mock };
}) {
  const orders = opts?.orders ?? [BASE_ORDER];
  const queryRawRows = opts?.queryRawRows ?? [];
  // Fase 3 (T5): fixtures legados (misma data) → par tipado en el harness.
  const prisma = {
    ...olvaTypedStores({ orders, queryRawRows }),
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  const audit = opts?.audit ?? { write: jest.fn().mockResolvedValue(null) };

  const data = new PrismaShippingDataAdapter(prisma);
  const registry = (opts?.olvaRegistry ?? {}) as any;
  const controller = new ShippingController(
    {
      olvaPrefill: new OlvaPrefillUseCase(data, opts?.emissionDetailsProvider as any),
      olvaCatalogs: new OlvaCatalogsUseCase(registry),
      quoteOlva: new QuoteOlvaUseCase(registry),
      olvaExtension: new OlvaExtensionUseCase(data, audit, new DocumentStorageService(storageTmpDir)),
    } as any,
    {} as any,
    {} as any,
  );

  return { controller, prisma, audit };
}

describe('ShippingController — Olva Chrome extension endpoints (S8 / T8a)', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
    fs.rmSync(storageTmpDir, { recursive: true, force: true });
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

    it('returns deliveryType O with office metadata and 4-digit pickupPin when order is courier_branch', async () => {
      process.env.FUSE_SENDER_NAME = 'FUSE APPAREL S.A.C.';
      process.env.FUSE_SENDER_DOCUMENT = '20611213388';
      process.env.FUSE_SENDER_PHONE = '997556605';

      const { controller } = makeController({
        queryRawRows: [
          {
            shipping_guide_number: null,
            customer_address: 'OLVA REAL PLAZA SANTA CLARA',
            customer_district: 'Ate',
            customer_province: 'Lima',
            customer_phone: '949167087',
            quote_bulto: 'caja_xs',
            delivery_mode: 'courier_branch',
            delivery_branch_id: '755',
            delivery_branch_name: 'OLVA REAL PLAZA SANTA CLARA',
            delivery_branch_address: 'AV. NICOLAS AYLLON 8694',
            shipping_security_code: '4829',
          },
        ],
      });

      const res = await controller.getOlvaPrefill('#1750');

      expect(res.destination).toEqual({
        address: 'OLVA REAL PLAZA SANTA CLARA',
        reference: '',
        district: 'Ate',
        province: 'Lima',
        deliveryType: 'O',
        officeId: '755',
        officeName: 'OLVA REAL PLAZA SANTA CLARA',
        officeAddress: 'AV. NICOLAS AYLLON 8694',
      });
      expect(res.pickupPin).toBe('4829');
    });
  });

  describe('OlvaRegistryClient — stores() & quoteViaRegistry(officeId)', () => {
    it('stores() requests Olva Tienda/Agente destinations catalog', async () => {
      const fetchImpl = jest.fn(async (url: any) => {
        const href = String(url);
        const respond = (body: any) => ({
          ok: true,
          status: 200,
          headers: { get: () => null },
          text: async () => JSON.stringify(body),
          json: async () => body,
        });
        if (href.includes('/v1/token')) {
          return respond({ access_token: 'tok-stores', expires_in: 900 });
        }
        return respond({ data: [{ office_id: '755', office_name: 'OLVA REAL PLAZA SANTA CLARA' }] });
      });
      const client = new OlvaRegistryClient(undefined, fetchImpl as any);

      const res = await client.stores();

      expect(res.data).toHaveLength(1);
      expect(fetchImpl).toHaveBeenCalledWith(
        expect.stringContaining('/v1/shipping-records/destinations?mode=store&modality=package&ubigeo_code=150103'),
        expect.objectContaining({ method: 'GET' }),
      );
    });

    it('quoteViaRegistry forwards officeId inside addItem destination only when deliveryType is O', async () => {
      const client = Object.create(OlvaRegistryClient.prototype) as OlvaRegistryClient;
      const addItem = jest.fn().mockResolvedValue({ pricing: { amount: 10.5 } });
      const deleteCart = jest.fn().mockResolvedValue(undefined);
      Object.assign(client, {
        createCart: jest.fn().mockResolvedValue({ session_id: 'cart-o' }),
        setOrigin: jest.fn().mockResolvedValue(undefined),
        setWhoPays: jest.fn().mockResolvedValue(undefined),
        addItem,
        deleteCart,
      });

      const resO = await client.quoteViaRegistry({
        destinationUbigeo: '150103',
        destinationUbigeoId: '1394',
        deliveryType: 'O',
        officeId: ' 755 ',
      });

      expect(resO.amountPen).toBe(10.5);
      expect(addItem.mock.calls[0][1].destination).toEqual(
        expect.objectContaining({ deliveryType: 'O', officeId: '755' }),
      );

      await client.quoteViaRegistry({
        destinationUbigeo: '150103',
        destinationUbigeoId: '1394',
        deliveryType: 'D',
        officeId: '755',
      });
      expect(addItem.mock.calls[1][1].destination.officeId).toBeUndefined();
    });
  });

  describe('GET /shipping/couriers/olva-offices', () => {
    const SAMPLE_STORES = [
      {
        office_id: '755',
        office_code: '0150103-01',
        office_name: 'OLVA REAL PLAZA SANTA CLARA',
        office_address: 'AV. NICOLAS AYLLON 8694',
        ubigeo_id: '1394',
        ubigeo_code: '150103',
        department: 'LIMA',
        province: 'LIMA',
        district: 'ATE',
        office_type: 'TIENDA',
        pickup_shipment: true,
        delivery_type: 'O',
      },
      {
        office_id: '101',
        office_code: '0040101-01',
        office_name: 'AGENTE AREQUIPA CENTRO',
        office_address: 'CALLE MERCADERES 200',
        ubigeo_id: '355',
        ubigeo_code: '040101',
        department: 'AREQUIPA',
        province: 'AREQUIPA',
        district: 'AREQUIPA',
        office_type: 'AGENTE',
        pickup_shipment: true,
        delivery_type: 'O',
      },
      {
        office_id: '999',
        office_code: 'NO-PICKUP',
        office_name: 'ALMACEN SOLO RECEPCION',
        office_address: 'AV. INDUSTRIAL 100',
        ubigeo_id: '1394',
        ubigeo_code: '150103',
        department: 'LIMA',
        province: 'LIMA',
        district: 'ATE',
        office_type: 'TIENDA',
        pickup_shipment: false,
      },
      {
        office_id: '',
        office_name: 'INVALIDA SIN ID',
        pickup_shipment: true,
      },
    ];

    it('loads Olva stores, filters pickup_shipment !== false & valid office_id, maps/sorts by label, and caches 12h', async () => {
      const stores = jest.fn().mockResolvedValue({ data: SAMPLE_STORES });
      const { controller } = makeController({ olvaRegistry: { stores } });

      const first = await controller.getOlvaOffices();
      const second = await controller.getOlvaOffices(undefined, '150103');

      expect(stores).toHaveBeenCalledTimes(1);
      expect(first.total).toBe(2);
      expect(first.items[0]).toEqual({
        officeId: '101',
        officeCode: '0040101-01',
        name: 'AGENTE AREQUIPA CENTRO',
        address: 'CALLE MERCADERES 200',
        ubigeoId: '355',
        ubigeoCode: '040101',
        department: 'AREQUIPA',
        province: 'AREQUIPA',
        district: 'AREQUIPA',
        officeType: 'AGENTE',
        label: 'AGENTE AREQUIPA CENTRO · AREQUIPA, AREQUIPA',
        searchKey: expect.stringContaining('mercaderes'),
      });
      expect(first.items[1].officeId).toBe('755');
      expect(first.items[1].label).toBe('OLVA REAL PLAZA SANTA CLARA · ATE, LIMA');

      expect(second.total).toBe(1);
      expect(second.items[0].officeId).toBe('755');
    });

    it('filters Olva offices by free-text query across name/address/district/ubigeo', async () => {
      const stores = jest.fn().mockResolvedValue({ data: SAMPLE_STORES });
      const { controller } = makeController({ olvaRegistry: { stores } });

      const res = await controller.getOlvaOffices('santa clara');

      expect(res.total).toBe(1);
      expect(res.items[0].officeId).toBe('755');
    });
  });

  describe('POST /shipping/quote with Olva officeId (mode O)', () => {
    it('forwards officeId to quoteViaRegistry when deliveryType is O', async () => {
      const quoteViaRegistry = jest.fn().mockResolvedValue({
        amountPen: 11.5,
        deliveryType: 'O',
        originUbigeo: '150112',
        destinationUbigeo: '150103',
        source: 'olva',
      });
      const { controller } = makeController({ olvaRegistry: { quoteViaRegistry } });

      const res = await controller.quote({
        carrier: 'olva',
        destinationUbigeo: '150103',
        deliveryType: 'O',
        officeId: '755',
      });

      expect(res.amountPen).toBe(11.5);
      expect(quoteViaRegistry).toHaveBeenCalledWith(
        expect.objectContaining({
          destinationUbigeo: '150103',
          deliveryType: 'O',
          officeId: '755',
        }),
      );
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
        pickupPin: null,
      });

      // Contract §4.2: guía/documento/emisión y tarifa viven en el satélite.
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      const writes = prisma.orderShipment.upsert.mock.calls.map((c: any) => c[0].create);
      expect(writes).toEqual(expect.arrayContaining([
        expect.objectContaining({
          carrier: 'olva', guideNumber: '46001234-26', emissionSource: 'olva_extension',
          documentStorageKey: expect.stringMatching(LABEL_REF_RE),
        }),
        expect.objectContaining({ quote: expect.objectContaining({ tariffPen: '7.50' }) }),
      ]));
      // DB-02: jamás un data: URI en la persistencia.
      expect(writes.map((w: any) => String(w.documentStorageKey ?? '')).join('|'))
        .not.toContain('data:');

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
          hasPickupPin: false,
          originLabel: 'OLVA LIMA (Independencia)',
        },
      });
    });

    it('persists 4-digit pickupPin and Olva Tienda/Agente metadata when deliveryType is O', async () => {
      const { controller, prisma, audit } = makeController();
      const user = { id: 'user-2', role: 'OPERATOR' } as any;

      const res = await controller.attachOlvaGuideFromExtension(
        '#1750',
        {
          guideNumber: '46002222-26',
          pdfBase64: 'JVBERi0xLjQK',
          pickupPin: ' 7391 ',
          deliveryType: 'O',
          officeId: '755',
          officeName: 'OLVA REAL PLAZA SANTA CLARA',
          officeAddress: 'AV. NICOLAS AYLLON 8694',
        },
        user,
      );

      expect(res).toEqual({
        success: true,
        carrier: 'olva',
        orderId: BASE_ORDER.id,
        orderNumber: '#1750',
        guideNumber: '46002222-26',
        hasPdf: true,
        pickupPin: '7391',
      });

      // Contract §4.2: PIN (§2.2) y oficina (§4.1) en el satélite tipado.
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      const pinWrites = prisma.orderShipment.upsert.mock.calls.map((c: any) => c[0].create);
      expect(pinWrites).toEqual(expect.arrayContaining([
        expect.objectContaining({
          deliveryMode: 'courier_branch', pickupPin: '7391',
          quote: expect.objectContaining({ courier: 'olva' }),
          destination: expect.objectContaining({ branch: expect.objectContaining({
            id: '755', name: 'OLVA REAL PLAZA SANTA CLARA',
            address: 'AV. NICOLAS AYLLON 8694',
          }) }),
        }),
      ]));
      expect(audit.write).toHaveBeenCalledWith(
        expect.objectContaining({
          actionCode: 'OLVA_GUIDE_ATTACHED_FROM_EXTENSION',
          payloadDiff: expect.objectContaining({ hasPickupPin: true }),
        }),
      );
    });

    it('ignores invalid non-4-digit pickupPin and returns pickupPin: null', async () => {
      const { controller, audit } = makeController();

      const res = await controller.attachOlvaGuideFromExtension('#1750', {
        guideNumber: '46003333-26',
        pickupPin: '12ab',
      });

      expect(res.pickupPin).toBeNull();
      expect(audit.write).toHaveBeenCalledWith(
        expect.objectContaining({
          payloadDiff: expect.objectContaining({ hasPickupPin: false }),
        }),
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
      // Contract §4.2: la guía se escribe contra el pedido RESUELTO.
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(prisma.order.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { salesId: BASE_ORDER.salesId } }),
      );
    });

    it('rutea el rótulo al pedido que corresponde cuando el destinatario no coincide', async () => {
      const other = { id: '22222222-2222-4222-8222-222222222222', orderNumber: 'TK09-1095', customer_phone: '960967892' };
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
      // Contract §4.2: persistGuideRecord apunta al pedido correcto.
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(prisma.order.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { salesId: `SALES-${other.id}` } }),
      );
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
      expect(staging).toMatch(LABEL_REF_RE);
      expect(staging).not.toContain('data:');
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
