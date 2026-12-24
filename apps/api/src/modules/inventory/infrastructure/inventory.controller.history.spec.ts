import { InventoryController } from './inventory.controller';
import { IErpPort } from '../../../shared/ports/erp.port';
import { createInventoryHarness } from './inventory.controller.harness';

describe('GET /api/inventory/history (Kardex / Historial real BSale — Unidad 3a)', () => {
  let controller: InventoryController;
  let mockErpPort: jest.Mocked<IErpPort>;

  beforeEach(() => {
    ({ controller, mockErpPort } = createInventoryHarness());
  });

  it('devuelve available:true e items normalizados ordenados desc por fecha con balance:null cuando BSale no lo expone', async () => {
    mockErpPort.fetchStockHistory.mockResolvedValueOnce([
      {
        date: '2026-03-09T00:00:00.000Z',
        type: 'ingreso',
        quantityDelta: 15,
        balance: 15,
        source: 'BSale',
        detail: 'Guía #123 — Recepción taller',
      },
      {
        date: '2026-10-04T00:00:00.000Z',
        type: 'ajuste',
        quantityDelta: -2,
        balance: null,
        source: 'BSale',
        detail: 'Ajuste de Stock: Inventario',
      },
      {
        date: '2026-09-21T00:00:00.000Z',
        type: 'salida',
        quantityDelta: -3,
        balance: 12,
        source: 'BSale',
        detail: 'traslado',
      },
    ]);

    const response = await controller.getHistory('BCK-BURG-S');

    expect(mockErpPort.fetchStockHistory).toHaveBeenCalledWith({
      bsaleVariantId: 146417,
      sku: 'BCK-BURG-S',
    });
    expect(response.available).toBe(true);
    expect(response.items).toEqual([
      {
        date: '2026-10-04T00:00:00.000Z',
        type: 'ajuste',
        quantityDelta: -2,
        balance: null,
        source: 'BSale',
        detail: 'Ajuste de Stock: Inventario',
      },
      {
        date: '2026-09-21T00:00:00.000Z',
        type: 'salida',
        quantityDelta: -3,
        balance: 12,
        source: 'BSale',
        detail: 'traslado',
      },
      {
        date: '2026-03-09T00:00:00.000Z',
        type: 'ingreso',
        quantityDelta: 15,
        balance: 15,
        source: 'BSale',
        detail: 'Guía #123 — Recepción taller',
      },
    ]);
  });

  it('cuando BSale está caído devuelve available:false con reason honesto y cero movimientos', async () => {
    mockErpPort.fetchStockHistory.mockRejectedValueOnce(
      new Error('BSALE_READ_FAILED: GET /stocks/receptions.json → 503 Service Unavailable'),
    );

    const response = await controller.getHistory('BCK-BURG-S');

    expect(response.available).toBe(false);
    expect(response.reason).toContain('BSALE_READ_FAILED');
    expect(response.items).toEqual([]);
  });

  it('test negativo explícito: si BSale no tiene movimientos para el SKU devuelve available:false con reason honesto (jamás lista vacía disfrazada ni eventos fabricados desde snapshot)', async () => {
    mockErpPort.fetchStockHistory.mockResolvedValueOnce([]);

    const response = await controller.getHistory('BCK-BURG-S');

    expect(response.available).toBe(false);
    expect(response.reason).toBeDefined();
    expect(response.items).toEqual([]);
  });
});
