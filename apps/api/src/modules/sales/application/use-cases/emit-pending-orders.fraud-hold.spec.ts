import { OrderState } from '@fuse/shared-types';
import {
  EmitPendingOrdersUseCase,
  IEmissionJournalRepository,
  EmissionOrder,
} from './emit-pending-orders.use-case';
import { IErpPort } from '../../../../shared/ports/erp.port';
import { ISalesEmitConfigPort } from '../../../../shared/ports/sales-emit-config.port';
import { IAuditLogPort } from '../ports/audit-log.port';
import {
  PRODUCTION_PROFILE,
  actor,
  baseFraudHoldOrder as baseOrder,
  createFraudHoldMocks,
  wireFraudHoldRepo,
} from './emit-pending-orders.harness';
/**
 * HU-007 CA-5 / FT-004 RF-006 — guard duro antifraude en la EMISIÓN de
 * documentos: el pedido en retención por contracargo NO se emite (se consulta
 * `fraud_hold` ANTES del POST) y, al liberarlo, vuelve a emitirse solo.
 */
describe('EmitPendingOrdersUseCase — retención por contracargo (HU-007 CA-5)', () => {
  let useCase: EmitPendingOrdersUseCase;
  let mockRepo: jest.Mocked<IEmissionJournalRepository>;
  let mockErp: jest.Mocked<IErpPort>;
  let mockAudit: jest.Mocked<IAuditLogPort>;
  let mockEmitConfig: jest.Mocked<ISalesEmitConfigPort>;
  let orders: EmissionOrder[];

  beforeEach(() => {
    orders = [baseOrder()];
    ({ mockRepo, mockErp, mockAudit, mockEmitConfig } = createFraudHoldMocks());
    wireFraudHoldRepo(() => orders, mockRepo);
    useCase = new EmitPendingOrdersUseCase(
      mockErp,
      mockRepo,
      mockAudit,
      { resolve: async () => PRODUCTION_PROFILE },
      undefined,
      undefined,
      mockEmitConfig,
    );
  });

  it('pedido RETENIDO por contracargo → NO se emite: sin POST, sin transición y resultado SKIPPED', async () => {
    mockRepo.isFraudHeld.mockResolvedValue(true);

    const result = await useCase.execute(actor);

    expect(mockRepo.isFraudHeld).toHaveBeenCalledWith('order-uuid-hold');
    expect(mockErp.emitSalesDocument).not.toHaveBeenCalled();
    expect(result.emitted).toBe(0);
    expect(result.skipped).toBe(1);
    expect(orders[0].state).toBe(OrderState.RECEIVED);
    expect(orders[0].bsaleDocumentId).toBeNull();
  });

  it('RETENCIÓN LIBERADA (fraud_hold=false) → la orden se emite normalmente', async () => {
    mockRepo.isFraudHeld.mockResolvedValue(false);

    const result = await useCase.execute(actor);

    expect(mockErp.emitSalesDocument).toHaveBeenCalledTimes(1);
    expect(result.emitted).toBe(1);
    expect(orders[0].bsaleDocumentId).toBe(89413);
  });

  it('freno previo de stock BSale: si falta stock en oficina deriva a REVIEW_REQUIRED (INSUFFICIENT_BSALE_STOCK) sin emitir', async () => {
    mockErp.fetchOfficeStocks.mockResolvedValueOnce([
      { variantId: 1563, quantity: 0, quantityReserved: 0, quantityAvailable: 0 },
    ]);

    const result = await useCase.execute(actor);

    expect(mockErp.emitSalesDocument).not.toHaveBeenCalled();
    expect(result.emitted).toBe(0);
    expect(result.reviewRequired).toBe(1);
    expect(orders[0].state).toBe(OrderState.REVIEW_REQUIRED);
    expect(mockRepo.saveState).toHaveBeenCalledWith(
      'order-uuid-hold',
      OrderState.REVIEW_REQUIRED,
      expect.objectContaining({
        errorCode: 'INSUFFICIENT_BSALE_STOCK',
        reviewContext: expect.objectContaining({
          officeId: 3,
          shortages: [
            expect.objectContaining({
              lineId: 'line-uuid-hold',
              bsaleVariantId: 1563,
              requiredQty: 1,
              bsaleAvailable: 0,
            }),
          ],
        }),
      }),
    );
  });

  it('freno previo de stock BSale: si el operador aprobó stock físico (stockOverrideApproved) permite emitir', async () => {
    orders[0].state = OrderState.VALIDATED;
    orders[0].reviewContext = { stockOverrideApproved: true };
    mockErp.fetchOfficeStocks.mockResolvedValueOnce([
      { variantId: 1563, quantity: 0, quantityReserved: 0, quantityAvailable: 0 },
    ]);

    const result = await useCase.execute(actor);

    expect(mockErp.emitSalesDocument).toHaveBeenCalledTimes(1);
    expect(result.emitted).toBe(1);
    expect(orders[0].bsaleDocumentId).toBe(89413);
  });

  it('freno previo de stock BSale: dos órdenes compitiendo por 1 sola unidad en lote emiten la primera y frenan la segunda', async () => {
    const second = {
      ...baseOrder(),
      id: 'order-uuid-second',
      shopifyOrderId: '6190482192',
      orderNumber: '#1751',
      salesId: 'SHOPIFY-6190482192',
    };
    orders = [baseOrder(), second];
    mockErp.fetchOfficeStocks.mockResolvedValueOnce([
      { variantId: 1563, quantity: 1, quantityReserved: 0, quantityAvailable: 1 },
    ]);

    const result = await useCase.execute(actor);

    expect(mockErp.emitSalesDocument).toHaveBeenCalledTimes(1);
    expect(result.emitted).toBe(1);
    expect(result.reviewRequired).toBe(1);
    expect(orders[0].state).toBe(OrderState.COMPLETED);
    expect(orders[1].state).toBe(OrderState.REVIEW_REQUIRED);
  });

  it('S5: si resolveOrCreateClient lanza CLIENT_DNI_UNVERIFIED deriva a REVIEW_REQUIRED sin emitir comprobante', async () => {
    mockErp.resolveOrCreateClient.mockRejectedValueOnce(
      new Error(
        'CLIENT_DNI_UNVERIFIED: El DNI «78901234» no fue encontrado en RENIEC. Completa o corrige los datos del cliente en FUSE Control para emitir en BSale.',
      ),
    );

    const result = await useCase.execute(actor);

    expect(mockErp.emitSalesDocument).not.toHaveBeenCalled();
    expect(result.emitted).toBe(0);
    expect(result.reviewRequired).toBe(1);
    expect(orders[0].state).toBe(OrderState.REVIEW_REQUIRED);
    expect(mockRepo.saveState).toHaveBeenCalledWith(
      'order-uuid-hold',
      OrderState.REVIEW_REQUIRED,
      expect.objectContaining({
        errorCode: 'CLIENT_DNI_UNVERIFIED',
      }),
    );
  });

  it('S5: cuando reviewContext.manualCustomerVerified=true pasa skipDniLookup=true a resolveOrCreateClient y emite automáticamente', async () => {
    orders[0].state = OrderState.VALIDATED;
    orders[0].reviewContext = { manualCustomerVerified: true };

    const result = await useCase.execute(actor);

    expect(mockErp.resolveOrCreateClient).toHaveBeenCalledWith(
      expect.objectContaining({
        code: orders[0].customerDniRuc,
        name: orders[0].customerName,
        skipDniLookup: true,
      }),
    );
    expect(mockErp.emitSalesDocument).toHaveBeenCalledTimes(1);
    expect(result.emitted).toBe(1);
    expect(orders[0].bsaleDocumentId).toBe(89413);
  });

  it('T24: cuando BSale/RENIEC devuelve nombre real validado, actualiza y persiste customerName en el pedido', async () => {
    orders[0].customerName = 'mafer shopify';
    (mockErp as any).resolveOrCreateClientWithName = jest.fn().mockResolvedValueOnce({
      clientId: 9012,
      resolvedName: 'MARIA FERNANDA RIOS PEREZ',
    });

    const result = await useCase.execute(actor);

    expect(result.emitted).toBe(1);
    expect(orders[0].customerName).toBe('MARIA FERNANDA RIOS PEREZ');
    expect(mockRepo.saveState).toHaveBeenLastCalledWith(
      'order-uuid-hold',
      OrderState.COMPLETED,
      expect.objectContaining({
        bsaleDocumentId: 89413,
        customerName: 'MARIA FERNANDA RIOS PEREZ',
      }),
    );
  });

  it('T25: si resolveOrCreateClientWithName lanza CLIENT_DNI_UNVERIFIED deriva a REVIEW_REQUIRED sin emitir comprobante', async () => {
    (mockErp as any).resolveOrCreateClientWithName = jest
      .fn()
      .mockRejectedValueOnce(
        new Error(
          'CLIENT_DNI_UNVERIFIED: El DNI «78901234» no fue encontrado en RENIEC. Completa o corrige los datos del cliente en FUSE Control para emitir en BSale.',
        ),
      );

    const result = await useCase.execute(actor);

    expect(mockErp.emitSalesDocument).not.toHaveBeenCalled();
    expect(result.emitted).toBe(0);
    expect(result.reviewRequired).toBe(1);
    expect(orders[0].state).toBe(OrderState.REVIEW_REQUIRED);
    expect(mockRepo.saveState).toHaveBeenCalledWith(
      'order-uuid-hold',
      OrderState.REVIEW_REQUIRED,
      expect.objectContaining({
        errorCode: 'CLIENT_DNI_UNVERIFIED',
      }),
    );
  });
});
