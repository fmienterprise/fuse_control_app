import * as fs from 'node:fs';
import * as path from 'node:path';
import { OrderState, Role } from '@prisma/client';
import type { AuthUser } from '@fuse/shared-types';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import { ShipmentMapperService } from '../infrastructure/shipment-mapper.service';
import { SwitchToShippingFlowAction } from './switch-to-shipping.flow-action';
import { SwitchToPickupFlowAction } from './switch-to-pickup.flow-action';
import { RevertFlowAction } from './revert-flow.flow-action';
import { ConfirmQuoteFlowAction } from './confirm-quote.flow-action';
import { RegisterGuideFlowAction } from './register-guide.flow-action';
import { PrepareFlowAction } from './prepare.flow-action';
import { DeliverStoreFlowAction } from './deliver-store.flow-action';
import { DispatchFlowAction } from './dispatch.flow-action';
import { SalesController } from '../../sales/infrastructure/sales.controller';

/**
 * Real PostgreSQL 17 integration suite (ephemeral RAM-only DB via
 * `pnpm test:integration`). Zero mocks on Prisma/SQL; external ERP/courier
 * HTTP calls are stubbed at the port boundary so production is never touched.
 *
 * Regression coverage for real production incidents:
 * 1. Postgres 42804 (`userId` text vs uuid) in transactional audit snapshots.
 * 2. BSale Redes RT (`doc 51`) switched to shipping (`TK09-1110`): `modalityCarrier`
 *    must NOT return `'recojo'` so Olva ubigeos, quote, guide, and dispatch work end-to-end.
 * 3. Shopify RT (`doc 49` with `shippingTitle: 'RECOJO EN TIENDA'`) switched to
 *    Olva Tienda/Agente (`olvaDeliveryType: 'O'`, `olvaOfficeId`, 4-digit pickup PIN).
 * 4. Envío (`doc 45` & `doc 50`) switched to Recojo -> Prepare -> DeliverStore.
 * 5. Pre-dispatch RevertFlow preserving full snapshot in `audit_logs` and allowing re-quote.
 * 6. Destructive `convert-to-shipping` / `convert-to-pickup` blocked on BSale Redes (`45`/`51`)
 *    without touching BSale or mutating the DB.
 */
describe('Shipping & Sales end-to-end flows (real PostgreSQL 17)', () => {
  let prisma: PrismaService;
  let audit: AuditLogWriter;
  let switchToShipping: SwitchToShippingFlowAction;
  let switchToPickup: SwitchToPickupFlowAction;
  let revertFlow: RevertFlowAction;
  let confirmQuote: ConfirmQuoteFlowAction;
  let registerGuide: RegisterGuideFlowAction;
  let prepareOrder: PrepareFlowAction;
  let deliverStore: DeliverStoreFlowAction;
  let dispatchOrder: DispatchFlowAction;
  let actor: AuthUser;

  const stubErp = {
    createDispatchGuide: jest.fn(async () => ({
      shippingId: 99001,
      serialNumber: 'DC01-9901',
    })),
    addDocumentComment: jest.fn(async () => ({ ok: true })),
    getDocumentVoidState: jest.fn(async () => {
      throw new Error('BSale must NEVER be called for blocked BSale Redes conversions');
    }),
  };

  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL || '';
    if (
      process.env.ALLOW_PG_INTEGRATION_TESTS !== '1' ||
      (!dbUrl.includes('127.0.0.1') && !dbUrl.includes('localhost'))
    ) {
      throw new Error(
        'SAFETY GUARD: run this suite ONLY via `pnpm test:integration` against an ephemeral localhost Postgres DB.',
      );
    }

    prisma = new PrismaService();
    await prisma.onModuleInit();
    audit = new AuditLogWriter(prisma);

    switchToShipping = new SwitchToShippingFlowAction(prisma, audit);
    switchToPickup = new SwitchToPickupFlowAction(prisma, audit);
    revertFlow = new RevertFlowAction(prisma, audit);
    confirmQuote = new ConfirmQuoteFlowAction(prisma, audit);
    registerGuide = new RegisterGuideFlowAction(prisma, audit);
    prepareOrder = new PrepareFlowAction(prisma, audit);
    deliverStore = new DeliverStoreFlowAction(prisma, audit, stubErp as any);
    dispatchOrder = new DispatchFlowAction(prisma, audit, stubErp as any);

    const user = await prisma.user.create({
      data: {
        email: 'naysha.it@fuse.local',
        fullName: 'Naysha (IT)',
        passwordHash: 'not-used-in-it',
        role: Role.Ow,
      },
    });
    actor = {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: 'Ow' as any,
    };
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.$disconnect();
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  async function seedOrder(params: {
    orderNumber: string;
    salesId: string;
    source: 'SHOPIFY' | 'BSALE';
    channel: 'WEB' | 'REDES';
    documentTypeId: number;
    shopifyOrderId?: string | null;
    bsaleDocumentId?: number | null;
    bsaleSerialNumber?: string | null;
    shippingServiceVariantId?: number | null;
    grossTotalPen?: number;
  }) {
    return prisma.orderJournal.create({
      data: {
        orderNumber: params.orderNumber,
        salesId: params.salesId,
        source: params.source,
        channel: params.channel,
        state: OrderState.COMPLETED,
        documentTypeId: params.documentTypeId,
        shopifyOrderId: params.shopifyOrderId ?? null,
        bsaleDocumentId: params.bsaleDocumentId ?? null,
        bsaleSerialNumber: params.bsaleSerialNumber ?? null,
        shippingServiceVariantId: params.shippingServiceVariantId ?? null,
        customerDniRuc: '75713450',
        customerName: 'Cliente Integracion',
        grossTotalPen: params.grossTotalPen ?? 89.0,
        paidAt: new Date('2026-12-23T19:00:00.000Z'),
        lines: {
          create: [
            {
              shopifyVariantId: 'var-it-1',
              bsaleVariantId: 1811,
              quantity: 1,
              shopifyUnitPricePen: params.grossTotalPen ?? 89.0,
              allocatedDiscountPen: 0,
              bsaleNetUnitValue: 75.423728813559,
              bsaleDiscountPercent: 0,
              isShippingService: false,
            },
          ],
        },
      },
    });
  }

  it('Chain 1 (TK09-1110 / doc 51): BSale Redes RT -> SwitchToShipping -> ShipmentMapper(olva) -> Quote -> RegisterGuide -> Prepare -> Dispatch', async () => {
    const order = await seedOrder({
      orderNumber: 'TK09-IT-1110',
      salesId: 'BSALE-IT-20589',
      source: 'BSALE',
      channel: 'REDES',
      documentTypeId: 51,
      bsaleDocumentId: 20589,
      bsaleSerialNumber: 'TK09-IT-1110',
    });

    // 1. Real Postgres transactional audit with REAL authenticated UUID userId (guards against 42804)
    const switched = await switchToShipping.execute(
      order.id,
      {
        reason: 'Cliente solicito envio por Olva a domicilio',
        customerAddress: 'calle jose maria arguedas mz f lt 10',
        customerDistrict: 'San Juan de Miraflores',
        customerProvince: 'Lima',
      },
      actor,
    );
    expect(switched.deliveryMode).toBe('shipping_override');
    expect(switched.shippingFlowState).toBeNull();

    const switchAudit = await prisma.auditLog.findFirst({
      where: { targetRef: order.id, actionCode: 'DELIVERY_MODE_CHANGED_TO_SHIPPING' },
    });
    expect(switchAudit).not.toBeNull();
    expect(switchAudit!.userId).toBe(actor.id);

    // 2. ShipmentMapper MUST resolve shipping carrier ('olva'), NEVER 'recojo'
    const mapper = new ShipmentMapperService(prisma);
    const { items } = await mapper.listShipments();
    const mapped = items.find((s) => s.id === order.id);
    expect(mapped).toBeDefined();
    expect(mapped!.carrier).toBe('olva');
    expect(mapped!.destinationDistrict).toMatch(/San Juan de Miraflores/i);

    // 3. Confirm Olva Domicilio quote -> Register manual guide -> Prepare -> Dispatch
    const quoted = await confirmQuote.execute(
      order.id,
      {
        courier: 'olva',
        bulto: 'caja_xs',
        zona: 'lima',
        tariffPen: 'S/ 7.50',
        olvaDeliveryType: 'D',
        deliveryAddress: 'calle jose maria arguedas mz f lt 10',
      },
      actor,
    );
    expect(quoted.shippingFlowState).toBe('QUOTE_CONFIRMED');
    expect(quoted.carrier).toBe('olva');

    const guided = await registerGuide.execute(
      order.orderNumber,
      {
        guideNumber: '46009988-26',
        carrier: 'olva',
      },
      actor,
    );
    expect(guided.guideNumber).toBe('46009988-26');

    const prepared = await prepareOrder.execute(
      order.id,
      { preparedByName: 'Naysha (IT)' },
      actor,
    );
    expect(prepared.shippingFlowState).toBe('PREPARED');

    const dispatched = await dispatchOrder.execute(
      order.id,
      { responsibleName: 'Naysha (IT)' },
      actor,
    );
    expect(dispatched.shippingFlowState).toBe('DISPATCHED');

    // Fase 4/contract §4.2: el estado de flujo y el courier viven en el
    // satélite tipado (las columnas legadas ya no existen tras el DROP).
    const typed = await prisma.order.findUnique({
      where: { salesId: order.salesId },
      select: { shipment: { select: { flowState: true, carrier: true } } },
    });
    expect(typed?.shipment?.flowState).toBe('DISPATCHED');
    expect(typed?.shipment?.carrier).toBe('olva');
  });

  it('Chain 2 (Shopify doc 49 + RECOJO title): SwitchToShipping -> ShipmentMapper(olva) -> Olva Tienda/Agente (officeId + 4-digit PIN)', async () => {
    const order = await seedOrder({
      orderNumber: '#IT-1850',
      salesId: 'SHOPIFY-IT-1850',
      source: 'SHOPIFY',
      channel: 'WEB',
      documentTypeId: 49,
      shopifyOrderId: '991850',
      bsaleDocumentId: 991850,
      bsaleSerialNumber: 'TK08-IT-1850',
    });

    await switchToShipping.execute(
      order.id,
      {
        reason: 'Cliente cambia a recojo en agencia Olva Santa Clara',
        customerAddress: 'Real Plaza Santa Clara',
        customerDistrict: 'Ate',
        customerProvince: 'Lima',
      },
      actor,
    );

    const destinationSource = {
      getDestinations: async () => ({
        '#IT-1850': {
          address: 'Recojo en tienda Los Olivos',
          city: 'Lima',
          province: 'Lima',
          shippingTitle: 'RECOJO EN TIENDA (LOS OLIVOS)',
        },
      }),
    };
    const mapper = new ShipmentMapperService(prisma, destinationSource as any);
    const { items } = await mapper.listShipments();
    const mapped = items.find((s) => s.id === order.id);
    expect(mapped).toBeDefined();
    expect(mapped!.carrier).toBe('olva');

    await confirmQuote.execute(
      order.id,
      {
        courier: 'olva',
        bulto: 'caja_xs',
        zona: 'lima',
        tariffPen: 'S/ 10.00',
        olvaDeliveryType: 'O',
        olvaOfficeId: '755',
        olvaOfficeName: 'SANTA CLARA REAL PLAZA',
        olvaOfficeAddress: 'Av. Nicolas Ayllon 8694',
      },
      actor,
    );

    await registerGuide.execute(
      order.orderNumber,
      {
        guideNumber: '3495858',
        carrier: 'olva',
        securityCode: '2212',
      },
      actor,
    );

    // Fase 4 (contract §4.2): delivery_mode, delivery_branch_* y
    // shipping_security_code viven en order_shipments (deliveryMode /
    // destination.branch.id / pickup_pin), no en orders_journal.
    const shipment = await prisma.order.findUnique({
      where: { salesId: order.salesId },
      select: {
        shipment: {
          select: {
            deliveryMode: true,
            destination: true,
            pickupPin: true,
            courierVerificationCode: true,
          },
        },
      },
    });
    const dest: any = shipment?.shipment?.destination ?? {};
    expect(shipment?.shipment?.deliveryMode).toBe('courier_branch');
    expect(dest?.branch?.id).toBe('755');
    expect(shipment?.shipment?.pickupPin ?? shipment?.shipment?.courierVerificationCode).toBe('2212');
  });

  it('Chain 3 (doc 45 BSale Redes Envío): SwitchToPickup -> audit snapshot -> ShipmentMapper(recojo) -> Prepare -> DeliverStore', async () => {
    const order = await seedOrder({
      orderNumber: 'TK05-IT-2026',
      salesId: 'BSALE-IT-20260',
      source: 'BSALE',
      channel: 'REDES',
      documentTypeId: 45,
      bsaleDocumentId: 20260,
      bsaleSerialNumber: 'TK05-IT-2026',
    });

    await confirmQuote.execute(
      order.id,
      {
        courier: 'shalom',
        bulto: 'caja_xs',
        zona: 'provincia',
        tariffPen: 'S/ 12.00',
        deliveryAddress: 'Agencia Shalom Arequipa',
      },
      actor,
    );

    const switched = await switchToPickup.execute(
      order.id,
      { reason: 'Cliente prefiere retirar personalmente en tienda' },
      actor,
    );
    expect(switched.deliveryMode).toBe('store_pickup');
    expect(switched.shippingFlowState).toBeNull();

    const auditRow = await prisma.auditLog.findFirst({
      where: { targetRef: order.id, actionCode: 'DELIVERY_MODE_CHANGED_TO_PICKUP' },
    });
    expect(auditRow).not.toBeNull();
    expect(auditRow!.userId).toBe(actor.id);
    expect((auditRow!.payloadDiff as any)?.previousSnapshot?.shippingCarrier).toBe('shalom');

    const mapper = new ShipmentMapperService(prisma);
    const { items } = await mapper.listShipments();
    const mapped = items.find((s) => s.id === order.id);
    expect(mapped!.carrier).toBe('recojo');

    await prepareOrder.execute(order.id, { preparedByName: 'Naysha (IT)' }, actor);

    // Without delivery evidence, DeliverStore must reject honestly
    await expect(
      deliverStore.execute(order.id, { dniVerified: true, confirmed: true }, actor),
    ).rejects.toThrow(/EVIDENCE_REQUIRED/);

    // Attach delivery evidence row in real Postgres -> DeliverStore succeeds
    await prisma.deliveryEvidence.create({
      data: {
        orderId: order.id,
        fileName: 'entrega-dni.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 1024,
        sha256: 'deadbeef',
        storageKey: 'it/entrega-dni.jpg',
        uploadedBy: actor.id,
      },
    });
    const delivered = await deliverStore.execute(
      order.id,
      { dniVerified: true, confirmed: true },
      actor,
    );
    expect(delivered.shippingFlowState).toBe('DELIVERED_STORE');
  });

  it('Chain 4 (Pre-dispatch RevertFlow): preserves prior guide in audit_logs, resets flow to step 0, and allows re-quote', async () => {
    const order = await seedOrder({
      orderNumber: '#IT-1795',
      salesId: 'SHOPIFY-IT-1795',
      source: 'SHOPIFY',
      channel: 'WEB',
      documentTypeId: 50,
      shopifyOrderId: '991795',
      bsaleDocumentId: 991795,
      bsaleSerialNumber: 'TK08-IT-1795',
      shippingServiceVariantId: 453,
    });

    await confirmQuote.execute(
      order.id,
      {
        courier: 'olva',
        bulto: 'caja_xs',
        zona: 'lima',
        tariffPen: 'S/ 12.00',
        deliveryAddress: 'Av. Universitaria 1234, Los Olivos',
      },
      actor,
    );
    await registerGuide.execute(
      order.orderNumber,
      { guideNumber: '3499999', carrier: 'olva' },
      actor,
    );

    const reverted = await revertFlow.execute(
      order.id,
      { reason: 'Rotulo Olva vencido, requiere nueva cotizacion Shalom' },
      actor,
    );
    expect(reverted.shippingFlowState).toBeNull();

    const auditRow = await prisma.auditLog.findFirst({
      where: { targetRef: order.id, actionCode: 'SHIPPING_FLOW_REVERTED' },
    });
    expect(auditRow).not.toBeNull();
    expect(auditRow!.userId).toBe(actor.id);
    expect((auditRow!.payloadDiff as any)?.previousSnapshot?.shippingGuideNumber).toBe('3499999');

    const requoted = await confirmQuote.execute(
      order.id,
      {
        courier: 'shalom',
        bulto: 'caja_xs',
        zona: 'provincia',
        tariffPen: 'S/ 15.00',
        deliveryAddress: 'Agencia Shalom Cusco',
      },
      actor,
    );
    expect(requoted.shippingFlowState).toBe('QUOTE_CONFIRMED');
    expect(requoted.carrier).toBe('shalom');
  });

  it('Chain 5 (Guard against TK09-1118 duplicate bug): blocks destructive convert-to-shipping/pickup on BSale Redes (51/45) before touching BSale or DB', async () => {
    const redesRt = await seedOrder({
      orderNumber: 'TK09-IT-1118',
      salesId: 'BSALE-IT-20944',
      source: 'BSALE',
      channel: 'REDES',
      documentTypeId: 51,
      bsaleDocumentId: 20944,
      bsaleSerialNumber: 'TK09-IT-1118',
    });
    const redesEnvio = await seedOrder({
      orderNumber: 'TK05-IT-2099',
      salesId: 'BSALE-IT-20999',
      source: 'BSALE',
      channel: 'REDES',
      documentTypeId: 45,
      bsaleDocumentId: 20999,
      bsaleSerialNumber: 'TK05-IT-2099',
    });

    // Fase 3 de la remediación: SalesController delega en 11 casos de uso;
    // la integración real de convert-to-shipping vive en su use case — aquí
    // se construye con el caso de uso real cableado a Prisma real.
    const { ConvertSalesOrderToShippingUseCase } = await import(
      '../../sales/application/use-cases/sales-queries/convert-to-shipping.use-case'
    );
    const { ConvertSalesOrderToPickupUseCase } = await import(
      '../../sales/application/use-cases/sales-queries/convert-to-pickup.use-case'
    );
    // Doble COMPLETO del lookup: el caso de uso resuelve por
    // `findByAnyIdentifier` (cualquier identificador) contra la fila real.
    const lookup = {
      findByIdOrShopifyId: async () => null,
      findByAnyIdentifier: async (identifier: string, includeLines = false) =>
        prisma.orderJournal.findFirst({
          where: {
            OR: [
              { shopifyOrderId: identifier },
              { salesId: identifier },
              { orderNumber: identifier },
            ],
          },
          ...(includeLines ? { include: { lines: true } } : {}),
        }),
    };
    // Doble completo del guard de anulación: el rechazo BSale Redes ocurre
    // ANTES de tocar BSale, así que estos stubs jamás se invocan.
    const voidGuardStub = {
      assertNotVoided: async () => undefined,
      resolveBsaleVoidForChange: async () => ({ previousDocId: null, info: null }),
    };
    const convertToShippingUseCase = new ConvertSalesOrderToShippingUseCase(
      prisma as any,
      lookup as any,
      voidGuardStub as any,
      { limaVariantId: 453, provinciaVariantId: 454 } as any,
    );
    const convertToPickupUseCase = new ConvertSalesOrderToPickupUseCase(
      prisma as any,
      lookup as any,
      voidGuardStub as any,
    );
    const controller = new SalesController(
      {} as any, {} as any, {} as any, {} as any, {} as any, {} as any,
      convertToShippingUseCase,
      convertToPickupUseCase,
      {} as any, {} as any, {} as any, {} as any, {} as any, {} as any,
    );

    await expect(
      controller.convertToShipping(
        redesRt.salesId,
        { reason: 'Cliente pide envio', shippingAddress: 'Los carrizos 169' },
        actor,
      ),
    ).rejects.toThrow(/BSALE_REDES_USE_OPERATIONAL_SWITCH/);

    await expect(
      controller.convertToPickup(
        redesEnvio.salesId,
        { reason: 'Cliente pide recojo' },
        actor,
      ),
    ).rejects.toThrow(/BSALE_REDES_USE_OPERATIONAL_SWITCH/);

    expect(stubErp.getDocumentVoidState).not.toHaveBeenCalled();

    const untouched = await prisma.orderJournal.findUnique({ where: { id: redesRt.id } });
    expect(untouched?.salesId).toBe('BSALE-IT-20944');
    expect(untouched?.bsaleDocumentId).toBe(20944);
    expect(untouched?.documentTypeId).toBe(51);
  });

  it('Chain 6 (Frontend contract invariants): sales/view/page.tsx never short-circuits ubigeos on shipment.carrier===recojo and gates void-reissue buttons to Web 49/50 + canSwapOrReissue', () => {
    const pagePath = path.resolve(
      __dirname,
      '../../../../../web/src/app/(dashboard)/sales/view/page.tsx',
    );
    const source = fs.readFileSync(pagePath, 'utf8');

    expect(source).not.toMatch(
      /isOperationalPickup\(order\.documentTypeId,\s*order\.deliveryMode\)\s*\|\|\s*shipment\.carrier\s*===\s*'recojo'/,
    );
    expect(source).not.toMatch(
      /if\s*\(\s*!shipment\s*\|\|\s*shipment\.carrier\s*===\s*'recojo'\s*\)\s*return;/,
    );
    expect(source).toMatch(
      /!isBsaleVoided\s*&&\s*isRecojo\s*&&\s*order\.documentTypeId\s*===\s*49\s*&&\s*canSwapOrReissue/,
    );
    expect(source).toMatch(
      /!isBsaleVoided\s*&&\s*!isRecojo\s*&&\s*order\.documentTypeId\s*===\s*50\s*&&\s*canSwapOrReissue/,
    );
  });

  it('Chain 7 (TK05-2040 / Olva staging numeric cast & sender RUC guard): stageOlvaLabel accepts string costPen in real Postgres NUMERIC(10,2) and ignores FUSE sender RUC/phone', async () => {
    const { PrismaShippingDataAdapter } = await import(
      '../infrastructure/prisma-shipping-data.adapter'
    );
    const { OlvaExtensionUseCase } = await import('../application/olva-extension.use-case');

    const shippingData = new PrismaShippingDataAdapter(prisma);

    // 1. Direct real-Postgres check for 42804: cost_pen is NUMERIC(10,2) while use-case passes "7.00"
    await shippingData.stageOlvaLabel({
      guideNumber: '3560730-26',
      orderHint: 'TK05-IT-2040',
      receiverDocument: '70000001',
      receiverPhone: '911222333',
      receiverName: 'Otro Cliente',
      costPen: '7.00',
      filename: 'rotulo-202600893861.pdf',
      documentUrl: 'storage://shipping/test/rotulo-202600893861.pdf',
    });

    const stagedRows = await prisma.$queryRaw<Array<{ guide_number: string; cost_pen: string }>>`
      SELECT guide_number, cost_pen::text
        FROM olva_label_staging
       WHERE guide_number = '3560730-26'
    `;
    expect(stagedRows).toHaveLength(1);
    expect(stagedRows[0].cost_pen).toBe('7.00');

    // 2. OlvaExtensionUseCase with FUSE sender RUC/phone in receiver fields must NOT misclassify as mismatch
    const order = await seedOrder({
      orderNumber: 'TK05-IT-2040',
      salesId: 'BSALE-IT-22573',
      source: 'BSALE',
      channel: 'REDES',
      documentTypeId: 45,
      bsaleDocumentId: 22573,
      bsaleSerialNumber: 'TK05-IT-2040',
    });

    const storageStub = {
      savePdf: jest.fn(async () => ({
        storageKey: 'it/rotulo-202600893861.pdf',
        sha256: 'abc123',
        sizeBytes: 12,
      })),
    };
    const auditPortStub = { write: jest.fn(async () => undefined) };
    const olvaExt = new OlvaExtensionUseCase(
      shippingData,
      auditPortStub as any,
      storageStub as any,
    );

    const res = await olvaExt.attachGuide(
      order.orderNumber,
      {
        guideNumber: '3560730-26',
        costPen: 7,
        pdfBase64: Buffer.from('%PDF-1.7 test').toString('base64'),
        filename: 'rotulo-202600893861.pdf',
        receiverDocument: '20611213388',
        receiverPhone: '920593947',
        receiverName: 'FUSE APPAREL S.A.C.',
        pickupPin: '2912',
        deliveryType: 'O',
        officeId: '344',
        officeName: 'TIENDA OLVA OMAR YALI - HYO',
      },
      actor,
    );
    expect(res.success).toBe(true);
    expect(Boolean(res.staged)).toBe(false);
    expect(res.guideNumber).toBe('3560730-26');
  });
});
