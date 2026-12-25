import { EmitGuideFlowAction } from '../flow-actions/emit-guide.flow-action';
import { RegisterGuideFlowAction } from '../flow-actions/register-guide.flow-action';

describe('T29 (S25) — Clave Shalom obligatoria de 4 dígitos separada del Código en emisión y registro', () => {
  const senderEnv = {
    FUSE_SENDER_NAME: 'EMPRESA PRUEBA',
    FUSE_SENDER_DOCUMENT: '00000000000',
    FUSE_SENDER_PHONE: '000000000',
  };

  beforeEach(() => Object.assign(process.env, senderEnv));
  afterEach(() => {
    for (const k of Object.keys(senderEnv)) delete process.env[k];
  });

  const makeOrder = (overrides: Record<string, unknown> = {}) => ({
    id: '00000000-0000-0000-0000-000000001744',
    orderNumber: '#1744',
    state: 'COMPLETED',
    documentTypeId: 50,
    shippingServiceVariantId: 454,
    customerName: 'Cliente Prueba',
    customerDniRuc: '72471355',
    grossTotalPen: { toString: () => '150.00' },
    createdAt: new Date('2026-12-01T10:00:00Z'),
    ...overrides,
  });

  it('EmitGuideFlowAction rechaza Shalom sin shalomClave (nunca deriva del DNI) y persiste shalomClave separado de securityCode', async () => {
    const order = makeOrder();
    const prisma: any = {
      orderJournal: {
        findMany: jest.fn().mockResolvedValue([order]),
        // Fase 3 (T5): puente legacy → tipado para courier/tier/retención.
        findFirst: jest.fn().mockResolvedValue({
          id: order.id,
          salesId: `SALES-${order.id}`,
          orderNumber: order.orderNumber,
        }),
      },
      order: {
        findUnique: jest.fn().mockResolvedValue({
          salesId: `SALES-${order.id}`,
          isFraudHeld: false,
          fraudHoldMeta: null,
          shipment: { carrier: null, guideNumber: null, quote: null, destination: null },
        }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      orderShipment: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        if (sql.includes('fraud_hold')) return [{ fraud_hold: false }];
        if (sql.includes('shipping_carrier') && !sql.includes('shipping_guide_number')) return [];
        if (sql.includes('shipping_guide_number') && sql.includes('shipping_document_url') && !sql.includes('shipping_shalom_clave')) return [];
        if (sql.includes('quote_bulto')) return [];
        const upd = prisma.$executeRaw.mock.calls[prisma.$executeRaw.mock.calls.length - 1];
        return upd
          ? [
              {
                shipping_carrier: upd[1],
                shipping_guide_number: upd[2],
                shipping_security_code: upd[3],
                shipping_shalom_clave: upd[4],
                shipping_document_url: upd[5],
                shipping_emission_source: upd[6],
                shipping_ose_id: upd[7],
              },
            ]
          : [];
      }),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    const shalom = {
      createShipment: jest.fn().mockResolvedValue({
        success: true,
        trackingNumber: '106612405',
        guideNumber: '106612405',
        costPen: 12,
        securityCode: 'PTT7',
        oseId: 108614515,
      }),
    };
    const detailsProvider = {
      getDetails: jest.fn().mockResolvedValue({
        street: 'Av. Prueba 123',
        city: 'Chiclayo',
        province: 'Lambayeque',
        receiverPhone: '987654321',
      }),
    };
    const audit = { write: jest.fn().mockResolvedValue(undefined) };
    const action = new EmitGuideFlowAction(prisma, {} as any, shalom, detailsProvider as any, audit as any);

    await expect(action.execute('#1744', undefined, 'shalom')).rejects.toThrow(/SHALOM_CLAVE_REQUIRED/);
    expect(shalom.createShipment).not.toHaveBeenCalled();

    const ok = await action.execute('#1744', undefined, 'shalom', { shalomClave: '4827' });
    expect(shalom.createShipment).toHaveBeenCalledWith(
      expect.objectContaining({ pickupCode: '4827' }),
    );
    expect(ok.securityCode).toBe('PTT7');
    expect(ok.shalomClave).toBe('4827');
    // Nunca reemplaza la clave por el código ni la deriva del DNI ('1355')
    expect(ok.shalomClave).not.toBe('PTT7');
    expect(ok.shalomClave).not.toBe('1355');
  });

  it('RegisterGuideFlowAction exige shalomClave de 4 dígitos para Shalom, lo guarda en shipping_shalom_clave y lo ignora para Olva', async () => {
    const shalomOrder = makeOrder();
    const olvaOrder = makeOrder({ id: '00000000-0000-0000-0000-000000001727', orderNumber: '#1727', shippingServiceVariantId: 453 });
    const makeRegPrisma = (order: any) => {
      const prisma: any = {
        orderJournal: {
          findMany: jest.fn().mockResolvedValue([order]),
          // Fase 3 (T5): puente legacy → tipado para courier/tier/retención.
          findFirst: jest.fn().mockResolvedValue({
            id: order.id,
            salesId: `SALES-${order.id}`,
            orderNumber: order.orderNumber,
          }),
        },
        order: {
          findUnique: jest.fn().mockResolvedValue({
            salesId: `SALES-${order.id}`,
            isFraudHeld: false,
            fraudHoldMeta: null,
            shipment: { carrier: null, guideNumber: null, quote: null, destination: null },
          }),
          findMany: jest.fn().mockResolvedValue([]),
        },
        orderShipment: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
          const sql = strings.join('?');
          if (sql.includes('fraud_hold')) return [{ fraud_hold: false }];
          if (sql.includes('SELECT shipping_carrier, shipping_guide_number, shipping_document_url')) return [];
          const upd = prisma.$executeRaw.mock.calls[prisma.$executeRaw.mock.calls.length - 1];
          return upd
            ? [
                {
                  shipping_carrier: upd[1],
                  shipping_guide_number: upd[2],
                  shipping_security_code: upd[3],
                  shipping_shalom_clave: upd[4],
                  shipping_document_url: upd[5],
                  shipping_emission_source: upd[6],
                },
              ]
            : [];
        }),
        $executeRaw: jest.fn().mockResolvedValue(1),
      };
      return prisma;
    };

    const audit = { write: jest.fn().mockResolvedValue(undefined) };
    const shalomAction = new RegisterGuideFlowAction(makeRegPrisma(shalomOrder), audit as any);

    await expect(
      shalomAction.execute('#1744', { guideNumber: '106612405', securityCode: 'PTT7' }),
    ).rejects.toThrow(/SHALOM_CLAVE_REQUIRED/);

    const regOk = await shalomAction.execute('#1744', {
      guideNumber: '106612405',
      securityCode: 'PTT7',
      shalomClave: '4827',
    });
    expect(regOk.securityCode).toBe('PTT7');
    expect(regOk.shalomClave).toBe('4827');

    const olvaPrisma = makeRegPrisma(olvaOrder);
    const olvaAction = new RegisterGuideFlowAction(olvaPrisma, audit as any);
    const olvaOk = await olvaAction.execute('#1727', {
      guideNumber: '46003610-26',
      securityCode: 'PTT7',
      shalomClave: '4827',
    });
    expect(olvaOk.securityCode).toBeUndefined();
    expect(olvaOk.shalomClave).toBeUndefined();
    const args = olvaPrisma.$executeRaw.mock.calls[0].slice(1);
    expect(args[2]).toBeNull(); // shipping_security_code
    expect(args[3]).toBeNull(); // shipping_shalom_clave
  });
});
