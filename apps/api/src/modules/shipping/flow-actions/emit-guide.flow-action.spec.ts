import { EmitGuideFlowAction } from './emit-guide.flow-action';
import {
  applySenderEnv,
  baseDetails,
  buildOrders,
  clearSenderEnv,
  detailsProvider,
  makePrisma,
} from './guide-flow-actions.harness';

/**
 * Fase 2 (T4) — emit-guide escribe shipping_* en orders_journal (persistGuideRecord)
 * Y sincroniza el espejo orders/order_shipments (dual-write). Sin dual-write
 * inyectado el flujo se comporta igual (guía guide-flow-actions.spec intacto).
 */

beforeEach(() => applySenderEnv());
afterEach(() => clearSenderEnv());

const user = { id: 'u1', email: 'samir@fuseapprl.com', fullName: 'Samir', role: 'ADMIN' } as any;

const makeDualWrite = () => ({
  syncOrder: jest
    .fn()
    .mockResolvedValue({ ok: true, orderAction: 'updated', shipmentAction: 'updated' }),
});

describe('EmitGuideFlowAction — dual-write al espejo orders/order_shipments (Fase 2)', () => {
  it('doble escritura: guía persistida en el legado + syncOrder del espejo', async () => {
    detailsProvider.getDetails.mockReset();
    detailsProvider.getDetails.mockResolvedValue({ ...baseDetails });
    const prisma = makePrisma(buildOrders());
    const olva: any = {
      createShipmentWithDetails: jest.fn().mockResolvedValue({
        success: true,
        trackingNumber: '01439999-26',
        guideNumber: '01439999-26',
        costPen: 7.71,
        securityCode: '3712',
        documentUrl: 'data:application/pdf;base64,JVBERi0=',
      }),
    };
    const shalom: any = { createShipment: jest.fn() };
    const audit: any = { write: jest.fn().mockResolvedValue({}) };
    const dualWrite = makeDualWrite();
    const action = new EmitGuideFlowAction(
      prisma as any,
      olva,
      shalom,
      detailsProvider as any,
      audit,
      dualWrite as any,
    );

    const result = await action.execute('#1727', user, 'olva');

    expect(result.success).toBe(true);
    expect(result.guideNumber).toBe('01439999-26');
    expect(result.persisted).toBe(true);
    // Escritura legada: shipping_carrier + guía + documento en orders_journal.
    const legacyWrite = prisma.$executeRaw.mock.calls.find((call: any[]) =>
      String(call[0]).includes('shipping_guide_number'),
    );
    expect(legacyWrite).toBeDefined();
    expect(legacyWrite[1]).toBe('olva');
    // Espejo sincronizado con el id del journal.
    expect(dualWrite.syncOrder).toHaveBeenCalledTimes(1);
    expect(dualWrite.syncOrder).toHaveBeenCalledWith('uuid-#1727');
  });

  it('guard (pedido ya con guía) → 400 y SIN dual-write', async () => {
    detailsProvider.getDetails.mockReset();
    detailsProvider.getDetails.mockResolvedValue({ ...baseDetails });
    const prisma = makePrisma(buildOrders());
    prisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      if (strings.join('?').includes('shipping_guide_number')) {
        return [
          { shipping_carrier: 'olva', shipping_guide_number: '46004330-26', shipping_document_url: null },
        ];
      }
      return [];
    });
    const dualWrite = makeDualWrite();
    const action = new EmitGuideFlowAction(
      prisma as any,
      { createShipmentWithDetails: jest.fn() },
      { createShipment: jest.fn() },
      detailsProvider as any,
      { write: jest.fn() } as any,
      dualWrite as any,
    );

    await expect(action.execute('#1727', user, 'olva')).rejects.toThrow('GUIDE_ALREADY_EMITTED');
    expect(dualWrite.syncOrder).not.toHaveBeenCalled();
  });
});
