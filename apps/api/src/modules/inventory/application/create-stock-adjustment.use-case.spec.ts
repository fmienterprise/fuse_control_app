import { CreateStockAdjustmentUseCase } from './create-stock-adjustment.use-case';
import { ShopifyInventoryWriteAdapter } from '../infrastructure/shopify-inventory-write.adapter';
import { HONEST_WRITES_DISABLED_MESSAGE } from './inventory.constants';

/**
 * T54 (S1) — regresión de uso para `POST /inventory/adjustments`
 * (ajuste manual de existencias hacia Shopify).
 *
 * Caso de uso REAL con el adaptador REAL de escritura en tienda y el resto
 * de puertos mockeados: valida el contrato de cantidad (entero ≥ 0), fija
 * el bloqueo de dinero `SHOPIFY_INVENTORY_WRITES_ENABLED=false` (cero
 * llamadas a Shopify, `appliedToShop:false` honesto) y la auditoría
 * STOCK_ADJUSTED con los valores previos/nuevos.
 */
const MAPPING = {
  shopifyVariantId: '454102233',
  shopifyProductId: '8552196931684',
  shopifyInventoryItemId: '51228954722403',
  shopifySku: 'BCK-BURG-L',
  bsaleSku: 'BCK-BURG-L',
  bsaleVariantId: 146419,
  productName: 'Hoodie Blackroot Burgundy',
  size: 'L',
  imageUrl: null,
  sharedGroupId: null,
  sharedGroup: null,
  snapshot: {
    bsaleOfficeAvailable: 4,
    reservedUnfulfilledQty: 0,
    effectiveTargetQty: 4,
    shopifyPublishedQty: 3,
    lastSyncedAt: null,
  },
};

const makePorts = () => ({
  mappings: {
    findForResolution: jest.fn().mockResolvedValue([MAPPING]),
    searchSnapshots: jest.fn().mockResolvedValue([]),
    searchPrices: jest.fn().mockResolvedValue([]),
    findForHistory: jest.fn().mockResolvedValue([]),
  },
  snapshotWrites: {
    recordAdjustment: jest.fn().mockResolvedValue(undefined),
    recordPublish: jest.fn().mockResolvedValue(undefined),
  },
  audit: { write: jest.fn().mockResolvedValue(undefined) },
  shopifyPort: {
    setInventoryQuantities: jest.fn().mockResolvedValue({ success: true, updatedCount: 1 }),
  },
});

const build = (ports: any) =>
  new CreateStockAdjustmentUseCase(
    ports.mappings as any,
    ports.snapshotWrites as any,
    new ShopifyInventoryWriteAdapter(ports.shopifyPort as any),
    ports.audit as any,
  );

const user = {
  id: 'u-inv-1',
  email: 'samir@fuseapprl.com',
  fullName: 'Samir (Dirección FUSE)',
  role: 'Ow',
} as any;

const REASON = 'Conteo físico de almacén — diferencia detectada 24/11';

/** Estado original del switch de escrituras (se restaura tras cada test). */
const ORIGINAL_WRITES_ENV = process.env.SHOPIFY_INVENTORY_WRITES_ENABLED;
const setWritesEnv = (value: string | undefined) => {
  if (value === undefined) {
    delete process.env.SHOPIFY_INVENTORY_WRITES_ENABLED;
  } else {
    process.env.SHOPIFY_INVENTORY_WRITES_ENABLED = value;
  }
};

afterEach(() => setWritesEnv(ORIGINAL_WRITES_ENV));

describe('CreateStockAdjustmentUseCase — ajuste honesto de existencias (S inventario)', () => {
  it('ajuste válido: persiste en FUSE, escribe EXACTAMENTE la cantidad en Shopify y audita STOCK_ADJUSTED', async () => {
    setWritesEnv('true');
    const ports = makePorts();
    const useCase = build(ports);

    const res = await useCase.execute(
      { sku: 'BCK-BURG-L', sizeLabel: 'L', newQuantity: 2, reason: REASON },
      user,
    );

    expect(ports.snapshotWrites.recordAdjustment).toHaveBeenCalledTimes(1);
    expect(ports.snapshotWrites.recordAdjustment).toHaveBeenCalledWith({
      shopifyVariantId: '454102233',
      quantity: 2,
      previousQuantity: 4,
      reason: REASON,
      by: 'Samir (Dirección FUSE)',
      at: expect.any(Date),
    });
    // Propiedad de dinero: la escritura en la tienda lleva la cantidad
    // pedida, contra el inventoryItemId resuelto.
    expect(ports.shopifyPort.setInventoryQuantities).toHaveBeenCalledTimes(1);
    expect(ports.shopifyPort.setInventoryQuantities).toHaveBeenCalledWith([
      { inventoryItemId: '51228954722403', quantity: 2 },
    ]);

    expect(ports.audit.write).toHaveBeenCalledTimes(1);
    expect(ports.audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u-inv-1',
        actorRole: 'Ow',
        actionCode: 'STOCK_ADJUSTED',
        targetRef: '454102233',
        payloadDiff: expect.objectContaining({
          sku: 'BCK-BURG-L',
          bsaleVariantId: 146419,
          sizeLabel: 'L',
          oldQuantity: 4,
          newQuantity: 2,
          previousQuantity: 4,
          reason: REASON,
          by: 'Samir (Dirección FUSE)',
          appliedToShop: true,
        }),
      }),
    );

    expect(res).toEqual(
      expect.objectContaining({
        ok: true,
        persisted: true,
        appliedToShop: true,
        sku: 'BCK-BURG-L',
        variantId: '454102233',
        bsaleVariantId: 146419,
        sizeLabel: 'L',
        previousQuantity: 4,
        newQuantity: 2,
        shopQuantity: 2,
        reason: REASON,
        adjustmentReason: REASON,
        message: 'Ajuste registrado en FUSE (2 uds) y disponibilidad actualizada en la tienda.',
      }),
    );
  });

  it('DINERO: con SHOPIFY_INVENTORY_WRITES_ENABLED=false NUNCA se escribe en Shopify y la respuesta no miente (appliedToShop:false)', async () => {
    setWritesEnv('false');
    const ports = makePorts();
    const useCase = build(ports);

    const res = await useCase.execute(
      { sku: 'BCK-BURG-L', sizeLabel: 'L', newQuantity: 2, reason: REASON },
      user,
    );

    // Cero llamadas a la tienda con el switch apagado.
    expect(ports.shopifyPort.setInventoryQuantities).not.toHaveBeenCalled();
    // FUSE sí persiste el ajuste; la auditoría registra el bloqueo honesto.
    expect(ports.snapshotWrites.recordAdjustment).toHaveBeenCalledTimes(1);
    expect(ports.snapshotWrites.recordAdjustment).toHaveBeenCalledWith(
      expect.objectContaining({ quantity: 2, previousQuantity: 4 }),
    );
    expect(ports.audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'STOCK_ADJUSTED',
        payloadDiff: expect.objectContaining({
          newQuantity: 2,
          appliedToShop: false,
          shopWriteReason: HONEST_WRITES_DISABLED_MESSAGE,
        }),
      }),
    );
    expect(res).toEqual(
      expect.objectContaining({
        ok: true,
        persisted: true,
        appliedToShop: false,
        newQuantity: 2,
        // El motivo del ajuste se conserva para FUSE…
        adjustmentReason: REASON,
        // …pero el estado reportado a la tienda es el bloqueo real.
        reason: HONEST_WRITES_DISABLED_MESSAGE,
        message: HONEST_WRITES_DISABLED_MESSAGE,
      }),
    );
  });

  it('DINERO: switch AUSENTE (o desconocido) tampoco habilita escrituras', async () => {
    setWritesEnv(undefined);
    const ports = makePorts();
    const useCase = build(ports);

    const res = await useCase.execute(
      { sku: 'BCK-BURG-L', newQuantity: 1, reason: REASON },
      user,
    );

    expect(ports.shopifyPort.setInventoryQuantities).not.toHaveBeenCalled();
    expect(res.appliedToShop).toBe(false);
    expect(res.message).toBe(HONEST_WRITES_DISABLED_MESSAGE);

    setWritesEnv('yes');
    const ports2 = makePorts();
    const res2 = await build(ports2).execute(
      { sku: 'BCK-BURG-L', newQuantity: 1, reason: REASON },
      user,
    );

    expect(ports2.shopifyPort.setInventoryQuantities).not.toHaveBeenCalled();
    expect(res2.appliedToShop).toBe(false);
  });

  it('cantidad inválida: negativa, NaN y no-entera rechazan ANTES de resolver la variante', async () => {
    setWritesEnv('true');
    const ports = makePorts();
    const useCase = build(ports);

    await expect(
      useCase.execute({ sku: 'BCK-BURG-L', newQuantity: -1, reason: REASON }, user),
    ).rejects.toThrow(/INVALID_QUANTITY/);

    await expect(
      useCase.execute({ sku: 'BCK-BURG-L', newQuantity: Number.NaN, reason: REASON }, user),
    ).rejects.toThrow(/INVALID_QUANTITY/);

    await expect(
      useCase.execute({ sku: 'BCK-BURG-L', newQuantity: 1.5, reason: REASON }, user),
    ).rejects.toThrow(/INVALID_QUANTITY/);

    await expect(
      useCase.execute({ sku: 'BCK-BURG-L', newQuantity: 'abc' as any, reason: REASON }, user),
    ).rejects.toThrow(/INVALID_QUANTITY/);

    expect(ports.mappings.findForResolution).not.toHaveBeenCalled();
    expect(ports.snapshotWrites.recordAdjustment).not.toHaveBeenCalled();
    expect(ports.shopifyPort.setInventoryQuantities).not.toHaveBeenCalled();
    expect(ports.audit.write).not.toHaveBeenCalled();
  });

  it('motivo ausente y cantidad ausente rechazan con el mensaje del contrato (sin efectos)', async () => {
    setWritesEnv('true');
    const ports = makePorts();
    const useCase = build(ports);

    await expect(
      useCase.execute({ sku: 'BCK-BURG-L', newQuantity: 2, reason: '   ' }, user),
    ).rejects.toThrow(/MISSING_REASON/);

    await expect(
      useCase.execute({ sku: 'BCK-BURG-L', reason: REASON }, user),
    ).rejects.toThrow(/INVALID_QUANTITY/);

    expect(ports.mappings.findForResolution).not.toHaveBeenCalled();
    expect(ports.snapshotWrites.recordAdjustment).not.toHaveBeenCalled();
    expect(ports.shopifyPort.setInventoryQuantities).not.toHaveBeenCalled();
    expect(ports.audit.write).not.toHaveBeenCalled();
  });

  it('identificador ausente y variante sin homologación no producen escrituras', async () => {
    setWritesEnv('true');
    const ports = makePorts();
    const useCase = build(ports);

    await expect(
      useCase.execute({ newQuantity: 2, reason: REASON }, user),
    ).rejects.toThrow(/MISSING_IDENTIFIER/);
    expect(ports.mappings.findForResolution).not.toHaveBeenCalled();

    ports.mappings.findForResolution.mockResolvedValue([]);
    await expect(
      useCase.execute({ sku: 'NO-EXISTE', newQuantity: 2, reason: REASON }, user),
    ).rejects.toThrow(/VARIANT_NOT_FOUND/);

    expect(ports.snapshotWrites.recordAdjustment).not.toHaveBeenCalled();
    expect(ports.shopifyPort.setInventoryQuantities).not.toHaveBeenCalled();
    expect(ports.audit.write).not.toHaveBeenCalled();
  });

  it('newQuantity 0 es VÁLIDO (contrato «entero mayor o igual a 0»): publica 0 en la tienda', async () => {
    setWritesEnv('true');
    const ports = makePorts();
    const useCase = build(ports);

    const res = await useCase.execute(
      { sku: 'BCK-BURG-L', newQuantity: 0, reason: 'Sin stock físico' },
      user,
    );

    expect(ports.snapshotWrites.recordAdjustment).toHaveBeenCalledWith(
      expect.objectContaining({ quantity: 0 }),
    );
    expect(ports.shopifyPort.setInventoryQuantities).toHaveBeenCalledWith([
      { inventoryItemId: '51228954722403', quantity: 0 },
    ]);
    expect(res.appliedToShop).toBe(true);
    expect(res.newQuantity).toBe(0);
  });
});
