import { PublishStockVariantUseCase } from './publish-stock-variant.use-case';
import { EffectiveStockPolicy } from '../domain/effective-stock-policy';
import { ShopifyInventoryWriteAdapter } from '../infrastructure/shopify-inventory-write.adapter';
import { HONEST_WRITES_DISABLED_MESSAGE } from './inventory.constants';

/**
 * T54 (S1) — regresión de uso para `POST /inventory/publish`
 * (publicar/despublicar disponibilidad en Shopify).
 *
 * Ejercita el caso de uso REAL con el adaptador REAL de escritura en tienda
 * (`ShopifyInventoryWriteAdapter`) y el resto de puertos mockeados: la
 * propiedad de dinero `SHOPIFY_INVENTORY_WRITES_ENABLED` queda fijada en el
 * nivel de negocio — con el switch apagado NUNCA se escribe en Shopify y la
 * respuesta jamás reporta un éxito falso (`appliedToShop: false`).
 */
const MAPPING = {
  shopifyVariantId: '454102231',
  shopifyProductId: '8552196931684',
  shopifyInventoryItemId: '51228954722401',
  shopifySku: 'BCK-BURG-S',
  bsaleSku: 'BCK-BURG-S',
  bsaleVariantId: 146417,
  productName: 'Hoodie Blackroot Burgundy',
  size: 'S',
  imageUrl: null,
  sharedGroupId: null,
  sharedGroup: null,
  snapshot: {
    bsaleOfficeAvailable: 5,
    reservedUnfulfilledQty: 2,
    effectiveTargetQty: 3,
    shopifyPublishedQty: 0,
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
    recordPublish: jest.fn().mockResolvedValue(undefined),
    recordAdjustment: jest.fn().mockResolvedValue(undefined),
  },
  audit: { write: jest.fn().mockResolvedValue(undefined) },
  shopifyPort: {
    setInventoryQuantities: jest.fn().mockResolvedValue({ success: true, updatedCount: 1 }),
  },
});

const build = (ports: any) =>
  new PublishStockVariantUseCase(
    ports.mappings as any,
    ports.snapshotWrites as any,
    new ShopifyInventoryWriteAdapter(ports.shopifyPort as any),
    ports.audit as any,
    new EffectiveStockPolicy(),
  );

const user = {
  id: 'u-inv-1',
  email: 'samir@fuseapprl.com',
  fullName: 'Samir (Dirección FUSE)',
  role: 'Ow',
} as any;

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

describe('PublishStockVariantUseCase — escritura honesta de disponibilidad (S inventario)', () => {
  it('publish: con el switch ON persiste en FUSE y escribe en Shopify la cantidad calculada (cap 3)', async () => {
    setWritesEnv('true');
    const ports = makePorts();
    const useCase = build(ports);

    const res = await useCase.execute(
      { sku: 'BCK-BURG-S', sizeLabel: 'S', action: 'publish' },
      user,
    );

    expect(ports.mappings.findForResolution).toHaveBeenCalledWith({
      sku: 'BCK-BURG-S',
      variantId: '',
      numericVariantId: null,
    });
    // Objetivo: min(disponible físico 5 − reservado 2, tope 3) = 3.
    expect(ports.snapshotWrites.recordPublish).toHaveBeenCalledTimes(1);
    expect(ports.snapshotWrites.recordPublish).toHaveBeenCalledWith({
      shopifyVariantId: '454102231',
      action: 'publish',
      targetQuantity: 3,
      by: 'Samir (Dirección FUSE)',
      at: expect.any(Date),
    });
    // Propiedad de dinero: la escritura en la tienda lleva EXACTAMENTE la
    // cantidad calculada, contra el inventoryItemId resuelto.
    expect(ports.shopifyPort.setInventoryQuantities).toHaveBeenCalledTimes(1);
    expect(ports.shopifyPort.setInventoryQuantities).toHaveBeenCalledWith([
      { inventoryItemId: '51228954722401', quantity: 3 },
    ]);

    expect(ports.audit.write).toHaveBeenCalledTimes(1);
    expect(ports.audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u-inv-1',
        actorRole: 'Ow',
        actionCode: 'STOCK_PUBLISHED',
        targetRef: '454102231',
        payloadDiff: expect.objectContaining({
          sku: 'BCK-BURG-S',
          bsaleVariantId: 146417,
          action: 'publish',
          oldQuantity: 0,
          newQuantity: 3,
          targetQuantity: 3,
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
        action: 'publish',
        sku: 'BCK-BURG-S',
        variantId: '454102231',
        bsaleVariantId: 146417,
        sizeLabel: 'S',
        previousQuantity: 0,
        targetQuantity: 3,
        reason: 'STOCK_PUBLISHED',
        message: 'Disponibilidad publicada en la tienda web (3 uds) y registrada en FUSE.',
      }),
    );
  });

  it('unpublish: con el switch ON escribe 0 en Shopify y audita STOCK_UNPUBLISHED', async () => {
    setWritesEnv('true');
    const ports = makePorts();
    const useCase = build(ports);

    const res = await useCase.execute({ variantId: '454102231', action: 'unpublish' }, user);

    expect(ports.snapshotWrites.recordPublish).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'unpublish', targetQuantity: 0 }),
    );
    expect(ports.shopifyPort.setInventoryQuantities).toHaveBeenCalledWith([
      { inventoryItemId: '51228954722401', quantity: 0 },
    ]);
    expect(ports.audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: 'STOCK_UNPUBLISHED' }),
    );
    expect(res).toEqual(
      expect.objectContaining({
        appliedToShop: true,
        action: 'unpublish',
        targetQuantity: 0,
        reason: 'STOCK_UNPUBLISHED',
        message: 'Variante despublicada en la tienda web (0 uds) y registrada en FUSE.',
      }),
    );
  });

  it('DINERO: con SHOPIFY_INVENTORY_WRITES_ENABLED=false NUNCA se escribe en Shopify y la respuesta no miente (appliedToShop:false)', async () => {
    setWritesEnv('false');
    const ports = makePorts();
    const useCase = build(ports);

    const res = await useCase.execute(
      { sku: 'BCK-BURG-S', sizeLabel: 'S', action: 'publish' },
      user,
    );

    // Cero llamadas a la tienda con el switch apagado.
    expect(ports.shopifyPort.setInventoryQuantities).not.toHaveBeenCalled();
    // FUSE sí persiste el registro y la auditoría registra el bloqueo.
    expect(ports.snapshotWrites.recordPublish).toHaveBeenCalledTimes(1);
    expect(ports.audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'STOCK_PUBLISHED',
        payloadDiff: expect.objectContaining({
          targetQuantity: 3,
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
        targetQuantity: 3,
        reason: HONEST_WRITES_DISABLED_MESSAGE,
        message: HONEST_WRITES_DISABLED_MESSAGE,
      }),
    );
  });

  it('DINERO: switch AUSENTE (o desconocido) tampoco habilita escrituras', async () => {
    setWritesEnv(undefined);
    const ports = makePorts();
    const useCase = build(ports);

    const res = await useCase.execute({ sku: 'BCK-BURG-S', action: 'publish' }, user);

    expect(ports.shopifyPort.setInventoryQuantities).not.toHaveBeenCalled();
    expect(res.appliedToShop).toBe(false);
    expect(res.message).toBe(HONEST_WRITES_DISABLED_MESSAGE);

    // Valor desconocido ('TRUE' en mayúsculas no es 'true').
    setWritesEnv('TRUE');
    const ports2 = makePorts();
    const res2 = await build(ports2).execute({ sku: 'BCK-BURG-S', action: 'publish' }, user);

    expect(ports2.shopifyPort.setInventoryQuantities).not.toHaveBeenCalled();
    expect(res2.appliedToShop).toBe(false);
  });

  it('validación: action inválida o identificador ausente rechazan ANTES de resolver la variante', async () => {
    setWritesEnv('true');
    const ports = makePorts();
    const useCase = build(ports);

    await expect(
      useCase.execute({ sku: 'BCK-BURG-S', action: 'archive' }, user),
    ).rejects.toThrow(/INVALID_ACTION/);

    await expect(useCase.execute({ action: 'publish' }, user)).rejects.toThrow(/MISSING_IDENTIFIER/);

    expect(ports.mappings.findForResolution).not.toHaveBeenCalled();
    expect(ports.snapshotWrites.recordPublish).not.toHaveBeenCalled();
    expect(ports.shopifyPort.setInventoryQuantities).not.toHaveBeenCalled();
    expect(ports.audit.write).not.toHaveBeenCalled();
  });

  it('VARIANT_NOT_FOUND: sin homologación no se persiste, no se audita y no se toca la tienda', async () => {
    setWritesEnv('true');
    const ports = makePorts();
    ports.mappings.findForResolution.mockResolvedValue([]);
    const useCase = build(ports);

    await expect(
      useCase.execute({ sku: 'NO-EXISTE', action: 'publish' }, user),
    ).rejects.toThrow(/VARIANT_NOT_FOUND/);

    expect(ports.snapshotWrites.recordPublish).not.toHaveBeenCalled();
    expect(ports.shopifyPort.setInventoryQuantities).not.toHaveBeenCalled();
    expect(ports.audit.write).not.toHaveBeenCalled();
  });
});
