import { ForbiddenException, RequestMethod } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@fuse/shared-types';
import { JwtAuthGuard } from '../../auth/infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/infrastructure/guards/roles.guard';
import { ROLES_KEY } from '../../auth/infrastructure/decorators/roles.decorator';
import { InventoryController } from './inventory.controller';
import {
  applyMutationMocks,
  createInventoryHarness,
  MAPPINGS_FIXTURE,
  restoreWritesEnv,
} from './inventory.controller.harness';

/** Roles con los que la V1 muestra la página de inventario (navigation.config). */
const ALL_ROLES = [UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR, UserRole.CATALOG];
/** Roles que la V1 permite para mutar stock (CATALOG queda fuera, A1). */
const VENTAS_ROLES = [UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR];

/**
 * G-04/G-05 — Contrato HTTP de `inventory` pinneado como en settings y
 * promotions: ruta raíz, guard de clase, método/ruta/HttpCode/roles de los 6
 * endpoints, lectura de parámetros y delegación en los casos de uso.
 */
function mockUseCase() {
  return { execute: jest.fn() };
}

function buildController() {
  const scheduler = { triggerManualSync: jest.fn() };
  const snapshots = mockUseCase();
  const prices = mockUseCase();
  const history = mockUseCase();
  const adjustments = mockUseCase();
  const publish = mockUseCase();
  // El contrato se pinnea por metadata y delegación, no por la firma interna
  // del constructor, de modo que el test sea válido antes y después de la
  // extracción de los casos de uso.
  const Ctor = InventoryController as any;
  const controller = new Ctor(scheduler, snapshots, prices, history, adjustments, publish);
  return { controller, scheduler, snapshots, prices, history, adjustments, publish };
}

describe('InventoryController — contrato HTTP del módulo de inventario', () => {
  it('conserva la ruta raíz y el guard de clase del contrato original', () => {
    expect(Reflect.getMetadata('path', InventoryController)).toBe('inventory');

    const guards = Reflect.getMetadata('__guards__', InventoryController) || [];
    expect(guards).toEqual([JwtAuthGuard, RolesGuard]);
  });

  it('conserva método, ruta, HttpCode y fija los roles A1 de los 6 endpoints', () => {
    const proto = InventoryController.prototype;

    // Lecturas: la V1 muestra /inventory a los 4 roles (incluye CATALOG)
    expect(Reflect.getMetadata('method', proto.getSnapshots)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata('path', proto.getSnapshots)).toBe('snapshots');
    expect(Reflect.getMetadata('__httpCode__', proto.getSnapshots)).toBeUndefined();
    expect(Reflect.getMetadata(ROLES_KEY, proto.getSnapshots)).toEqual(ALL_ROLES);

    expect(Reflect.getMetadata('method', proto.getPrices)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata('path', proto.getPrices)).toBe('prices');
    expect(Reflect.getMetadata('__httpCode__', proto.getPrices)).toBeUndefined();
    expect(Reflect.getMetadata(ROLES_KEY, proto.getPrices)).toEqual(ALL_ROLES);

    expect(Reflect.getMetadata('method', proto.getHistory)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata('path', proto.getHistory)).toBe('history');
    expect(Reflect.getMetadata('__httpCode__', proto.getHistory)).toBeUndefined();
    expect(Reflect.getMetadata(ROLES_KEY, proto.getHistory)).toEqual(ALL_ROLES);

    // Mutaciones: OWNER/SUPER_ADMIN/OPERATOR, sin CATALOG (A1)
    expectRespondMetadataPOST('createAdjustment', 'adjustments', VENTAS_ROLES);
    expectRespondMetadataPOST('publishVariant', 'publish', VENTAS_ROLES);
    // sync-now es POST sin @HttpCode: conserva el default 201 de Nest.
    expect(Reflect.getMetadata('method', proto.triggerManualSync)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata('path', proto.triggerManualSync)).toBe('sync-now');
    expect(Reflect.getMetadata('__httpCode__', proto.triggerManualSync)).toBeUndefined();
    expect(Reflect.getMetadata(ROLES_KEY, proto.triggerManualSync)).toEqual(VENTAS_ROLES);
  });

  function expectRespondMetadataPOST(method: string, path: string, roles: string[]) {
    const proto = InventoryController.prototype as any;
    expect(Reflect.getMetadata('method', proto[method])).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata('path', proto[method])).toBe(path);
    expect(Reflect.getMetadata('__httpCode__', proto[method])).toBe(200);
    expect(Reflect.getMetadata(ROLES_KEY, proto[method])).toEqual(roles);
    expect(Reflect.getMetadata(ROLES_KEY, proto[method])).not.toContain(UserRole.CATALOG);
  }

  it('RolesGuard deniega a CATALOG en POST adjustments y permite OWNER/OPERATOR/SUPER_ADMIN (A1)', () => {
    const guard = new RolesGuard(new Reflector());
    const fn = (InventoryController.prototype as any).createAdjustment;
    const ctx = (role: string) =>
      ({
        getHandler: () => fn,
        getClass: () => ({}),
        switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
      }) as any;

    expect(() => guard.canActivate(ctx(UserRole.CATALOG))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(ctx('SinRol'))).toThrow(ForbiddenException);
    expect(guard.canActivate(ctx(UserRole.OPERATOR))).toBe(true);
    expect(guard.canActivate(ctx(UserRole.OWNER))).toBe(true);
    expect(guard.canActivate(ctx(UserRole.SUPER_ADMIN))).toBe(true);
  });

  it('lee los mismos parámetros de query, body y usuario que el controlador original', () => {
    // El orden de los decorators de parámetro es el de evaluación (de abajo
    // hacia arriba), igual que en promotions: se localiza cada argumento por
    // su índice, no por su posición en el objeto de metadata.
    const argsOf = (method: string) =>
      Object.values(
        Reflect.getMetadata('__routeArguments__', InventoryController, method) || {},
      ) as any[];
    const byIndex = (args: any[], index: number) => args.find((arg) => arg.index === index);

    const snapshotsArgs = argsOf('getSnapshots');
    expect(snapshotsArgs).toHaveLength(1);
    expect(byIndex(snapshotsArgs, 0)).toMatchObject({ index: 0, data: 'search' });

    const pricesArgs = argsOf('getPrices');
    expect(pricesArgs).toHaveLength(1);
    expect(byIndex(pricesArgs, 0)).toMatchObject({ index: 0, data: 'search' });

    const historyArgs = argsOf('getHistory');
    expect(historyArgs).toHaveLength(2);
    expect(byIndex(historyArgs, 0)).toMatchObject({ index: 0, data: 'sku' });
    expect(byIndex(historyArgs, 1)).toMatchObject({ index: 1, data: 'variantId' });

    for (const method of ['createAdjustment', 'publishVariant']) {
      const mutationArgs = argsOf(method);
      expect(mutationArgs).toHaveLength(2);
      expect(byIndex(mutationArgs, 0)).toMatchObject({ index: 0 }); // @Body()
      expect(typeof byIndex(mutationArgs, 1).factory).toBe('function'); // @CurrentUser()
    }

    expect(argsOf('triggerManualSync')).toHaveLength(0);
  });

  it('delega cada ruta en su caso de uso con los argumentos crudos', async () => {
    const { controller, scheduler, snapshots, prices, history, adjustments, publish } =
      buildController();
    const payload = { ok: true };
    for (const useCase of [snapshots, prices, history, adjustments, publish]) {
      useCase.execute.mockResolvedValue(payload);
    }
    const user = {
      id: 'u-1',
      email: 'samir@fuseapprl.com',
      fullName: 'Samir (Dirección FUSE)',
      role: 'Ow',
    };

    await expect(controller.getSnapshots('Blackroot')).resolves.toBe(payload);
    expect(snapshots.execute).toHaveBeenCalledWith('Blackroot');

    await expect(controller.getPrices(undefined)).resolves.toBe(payload);
    expect(prices.execute).toHaveBeenCalledWith(undefined);

    await expect(controller.getHistory('BCK-BURG-S', '454102231')).resolves.toBe(payload);
    expect(history.execute).toHaveBeenCalledWith('BCK-BURG-S', '454102231');

    const adjustmentBody = { sku: 'BCK-BURG-S', newQuantity: 2, reason: 'Conteo físico' };
    await expect(
      controller.createAdjustment(adjustmentBody, user as any),
    ).resolves.toBe(payload);
    expect(adjustments.execute).toHaveBeenCalledWith(adjustmentBody, user);

    const publishBody = { sku: 'BCK-BURG-S', action: 'publish' };
    await expect(controller.publishVariant(publishBody, user as any)).resolves.toBe(payload);
    expect(publish.execute).toHaveBeenCalledWith(publishBody, user);

    scheduler.triggerManualSync.mockResolvedValue(payload);
    await expect(controller.triggerManualSync()).resolves.toBe(payload);
    expect(scheduler.triggerManualSync).toHaveBeenCalledTimes(1);
  });
});

describe('InventoryController — JSON de respuesta idéntico al contrato original', () => {
  const actor = {
    id: '11111111-2222-3333-4444-555555555555',
    email: 'samir@fuseapprl.com',
    fullName: 'Samir (Dirección FUSE)',
    role: 'Ow' as any,
  };

  afterEach(() => {
    restoreWritesEnv();
  });

  it('GET snapshots: total + items con las claves exactas (Crea Tu Pack e Individual, defaults 0 y null)', async () => {
    const h = createInventoryHarness();
    h.mockPrisma.variantMapping.findMany.mockResolvedValue([
      {
        ...MAPPINGS_FIXTURE[0],
        imageUrl: 'https://cdn.example.com/hoodie-s.jpg',
        sharedGroupId: 'grp-1',
        sharedGroup: { id: 'grp-1', memberCount: 3 },
        snapshot: {
          shopifyVariantId: '454102231',
          bsaleOfficeAvailable: 4,
          reservedUnfulfilledQty: 1,
          effectiveTargetQty: 3,
          shopifyPublishedQty: 3,
          lastSyncedAt: new Date('2026-01-05T10:00:00.000Z'),
        },
      },
      {
        ...MAPPINGS_FIXTURE[1],
        shopifyProductId: '9999999999999',
        imageUrl: null,
        sharedGroupId: null,
        sharedGroup: null,
        snapshot: null,
      },
    ]);

    const res = await h.controller.getSnapshots();

    expect(Object.keys(res)).toEqual(['total', 'items']);
    expect(Object.keys(res.items[0])).toEqual([
      'shopifyVariantId',
      'shopifyProductId',
      'productName',
      'size',
      'imageUrl',
      'bsaleSku',
      'shopifySku',
      'bsaleVariantId',
      'isSharedGroup',
      'sharedGroupId',
      'listingType',
      'listingLabel',
      'bsaleOfficeAvailable',
      'reservedPending',
      'effectiveTarget',
      'shopifyPublished',
      'lastSyncedAt',
    ]);
    expect(res).toEqual({
      total: 2,
      items: [
        {
          shopifyVariantId: '454102231',
          shopifyProductId: '8552196931684',
          productName: 'Hoodie Blackroot Burgundy',
          size: 'S',
          imageUrl: 'https://cdn.example.com/hoodie-s.jpg',
          bsaleSku: 'BCK-BURG-S',
          shopifySku: 'BCK-BURG-S',
          bsaleVariantId: 146417,
          isSharedGroup: true,
          sharedGroupId: 'grp-1',
          listingType: 'CREA_TU_PACK',
          listingLabel: 'Crea Tu Pack',
          bsaleOfficeAvailable: 4,
          reservedPending: 1,
          effectiveTarget: 3,
          shopifyPublished: 3,
          lastSyncedAt: new Date('2026-01-05T10:00:00.000Z'),
        },
        {
          shopifyVariantId: '454102232',
          shopifyProductId: '9999999999999',
          productName: 'Hoodie Blackroot Burgundy',
          size: 'M',
          imageUrl: null,
          bsaleSku: 'BCK-BURG-M',
          shopifySku: 'BCK-BURG-M',
          bsaleVariantId: 146418,
          isSharedGroup: false,
          sharedGroupId: null,
          listingType: 'INDIVIDUAL',
          listingLabel: 'Venta Individual',
          bsaleOfficeAvailable: 0,
          reservedPending: 0,
          effectiveTarget: 0,
          shopifyPublished: 0,
          lastSyncedAt: null,
        },
      ],
    });
  });

  it('GET prices: JSON completo con ambas fuentes sanas y paridad al centavo', async () => {
    const h = createInventoryHarness();
    h.mockPrisma.variantMapping.findMany.mockResolvedValue([MAPPINGS_FIXTURE[0]]);
    h.mockErpPort.fetchVariantPrices.mockResolvedValue([
      {
        variantId: 146417,
        productId: 200,
        productName: 'Hoodie Blackroot Burgundy',
        sku: 'BCK-BURG-S',
        description: 'S',
        price: 89,
        netPrice: 75.42,
      },
    ]);
    h.mockShopifyPort.fetchVariantPrices.mockResolvedValue([
      { variantId: '454102231', sku: 'BCK-BURG-S', price: 89, compareAtPrice: null },
    ]);

    const res = await h.controller.getPrices();

    expect(Object.keys(res)).toEqual(['ok', 'available', 'sources', 'total', 'items']);
    expect(res).toEqual({
      ok: true,
      available: true,
      sources: {
        bsale: { ok: true, available: true },
        shopify: { ok: true, available: true },
      },
      total: 1,
      items: [
        {
          sku: 'BCK-BURG-S',
          variantId: '454102231',
          shopifyVariantId: '454102231',
          shopifyProductId: '8552196931684',
          bsaleVariantId: 146417,
          productName: 'Hoodie Blackroot Burgundy',
          sizeLabel: 'S',
          bsale: { price: 89, netPrice: 75.42, ok: true, available: true },
          shopify: { price: 89, compareAtPrice: null, ok: true, available: true },
          parity: { aligned: true, difference: 0 },
        },
      ],
    });
  });

  it('GET prices: JSON completo cuando BSale cae (reason agregado + motivo por fuente, parity null)', async () => {
    const h = createInventoryHarness();
    h.mockPrisma.variantMapping.findMany.mockResolvedValue([MAPPINGS_FIXTURE[0]]);
    h.mockErpPort.fetchVariantPrices.mockRejectedValue(
      new Error('BSALE_READ_FAILED: GET /variants.json → 503 Service Unavailable'),
    );
    h.mockShopifyPort.fetchVariantPrices.mockResolvedValue([
      { variantId: '454102231', sku: 'BCK-BURG-S', price: 89, compareAtPrice: null },
    ]);

    const res = await h.controller.getPrices();

    expect(res).toEqual({
      ok: false,
      available: false,
      reason: 'bsale: BSALE_READ_FAILED: GET /variants.json → 503 Service Unavailable',
      sources: {
        bsale: {
          ok: false,
          available: false,
          reason: 'BSALE_READ_FAILED: GET /variants.json → 503 Service Unavailable',
        },
        shopify: { ok: true, available: true },
      },
      total: 1,
      items: [
        {
          sku: 'BCK-BURG-S',
          variantId: '454102231',
          shopifyVariantId: '454102231',
          shopifyProductId: '8552196931684',
          bsaleVariantId: 146417,
          productName: 'Hoodie Blackroot Burgundy',
          sizeLabel: 'S',
          bsale: {
            price: null,
            netPrice: null,
            ok: false,
            available: false,
            reason: 'BSALE_READ_FAILED: GET /variants.json → 503 Service Unavailable',
          },
          shopify: { price: 89, compareAtPrice: null, ok: true, available: true },
          parity: null,
        },
      ],
    });
  });

  it('GET history: JSON exacto sin identificador (MISSING_IDENTIFIER honesto, nunca 500)', async () => {
    const h = createInventoryHarness();

    const res = await h.controller.getHistory();

    expect(res).toEqual({
      ok: false,
      available: false,
      reason:
        'MISSING_IDENTIFIER: debe indicar sku o variantId para consultar el historial de stock en BSale',
      sku: null,
      variantId: null,
      bsaleVariantId: null,
      total: 0,
      items: [],
    });
  });

  it('GET history: JSON exacto del kardex real resuelto desde el SKU', async () => {
    const h = createInventoryHarness();
    h.mockErpPort.fetchStockHistory.mockResolvedValue([
      {
        date: '2026-09-21T00:00:00.000Z',
        type: 'salida',
        quantityDelta: -3,
        balance: 12,
        source: 'BSale',
        detail: 'traslado',
      },
    ]);

    const res = await h.controller.getHistory('BCK-BURG-S');

    expect(res).toEqual({
      ok: true,
      available: true,
      sku: 'BCK-BURG-S',
      variantId: '454102231',
      bsaleVariantId: 146417,
      total: 1,
      items: [
        {
          date: '2026-09-21T00:00:00.000Z',
          type: 'salida',
          quantityDelta: -3,
          balance: 12,
          source: 'BSale',
          detail: 'traslado',
        },
      ],
    });
  });

  it('GET history: JSON exacto cuando BSale no registra movimientos (jamás lista vacía disfrazada)', async () => {
    const h = createInventoryHarness();
    h.mockErpPort.fetchStockHistory.mockResolvedValue([]);

    const res = await h.controller.getHistory('BCK-BURG-S');

    expect(res).toEqual({
      ok: false,
      available: false,
      reason:
        'BSALE_SIN_MOVIMIENTOS: BSale no registra movimientos de stock (recepciones ni consumos) para esta variante',
      sku: 'BCK-BURG-S',
      variantId: '454102231',
      bsaleVariantId: 146417,
      total: 0,
      items: [],
    });
  });

  it('POST adjustments: mensajes exactos de los 400 (reason, quantity ×2, identifier) y VARIANT_NOT_FOUND', async () => {
    const h = createInventoryHarness();
    applyMutationMocks(h);

    const missingReason = await h.controller
      .createAdjustment({ sku: 'BCK-BURG-L', sizeLabel: 'L', newQuantity: 0, reason: '   ' }, actor)
      .catch((e) => e);
    expect(missingReason.message).toBe(
      'MISSING_REASON: el motivo del ajuste (reason) es obligatorio para registrar un ajuste de existencias.',
    );

    const missingQty = await h.controller
      .createAdjustment({ sku: 'BCK-BURG-L', reason: 'Conteo' }, actor)
      .catch((e) => e);
    expect(missingQty.message).toBe(
      'INVALID_QUANTITY: newQuantity es obligatorio y debe ser un entero mayor o igual a 0.',
    );

    const negativeQty = await h.controller
      .createAdjustment({ sku: 'BCK-BURG-L', newQuantity: -1, reason: 'Conteo' }, actor)
      .catch((e) => e);
    expect(negativeQty.message).toBe(
      'INVALID_QUANTITY: newQuantity debe ser un número entero mayor o igual a 0.',
    );

    const missingIdentifier = await h.controller
      .createAdjustment({ newQuantity: 1, reason: 'Conteo' }, actor)
      .catch((e) => e);
    expect(missingIdentifier.message).toBe(
      'MISSING_IDENTIFIER: debe indicar sku o variantId para registrar el ajuste.',
    );

    h.mockPrisma.variantMapping.findMany.mockResolvedValue([]);
    const notFound = await h.controller
      .createAdjustment({ sku: 'NO-EXISTE', newQuantity: 1, reason: 'Conteo' }, actor)
      .catch((e) => e);
    expect(notFound.message).toBe(
      'VARIANT_NOT_FOUND: no se encontró la variante homologada en FUSE para aplicar la acción.',
    );
  });

  it('POST adjustments: JSON exacto con escritura en tienda deshabilitada (appliedToShop:false honesto)', async () => {
    const h = createInventoryHarness();
    applyMutationMocks(h);
    process.env.SHOPIFY_INVENTORY_WRITES_ENABLED = 'false';

    const res = await h.controller.createAdjustment(
      { sku: 'BCK-BURG-L', sizeLabel: 'L', newQuantity: 2, reason: 'Conteo físico' },
      actor,
    );

    expect(Object.keys(res)).toEqual([
      'ok',
      'persisted',
      'appliedToShop',
      'sku',
      'variantId',
      'bsaleVariantId',
      'sizeLabel',
      'previousQuantity',
      'newQuantity',
      'shopQuantity',
      'reason',
      'adjustmentReason',
      'by',
      'when',
      'message',
    ]);
    expect(res).toEqual({
      ok: true,
      persisted: true,
      appliedToShop: false,
      sku: 'BCK-BURG-L',
      variantId: '454102233',
      bsaleVariantId: 146419,
      sizeLabel: 'L',
      previousQuantity: -2,
      newQuantity: 2,
      shopQuantity: 2,
      reason: 'Ajuste registrado en FUSE; la escritura en la tienda está deshabilitada',
      adjustmentReason: 'Conteo físico',
      by: 'Samir (Dirección FUSE)',
      when: expect.any(String),
      message: 'Ajuste registrado en FUSE; la escritura en la tienda está deshabilitada',
    });
  });

  it('POST publish: mensajes exactos de los 400 (INVALID_ACTION primero, identifier) y VARIANT_NOT_FOUND', async () => {
    const h = createInventoryHarness();
    applyMutationMocks(h);

    const invalidAction = await h.controller
      .publishVariant({ sku: 'BCK-BURG-S', action: 'republish' }, actor)
      .catch((e) => e);
    expect(invalidAction.message).toBe(
      "INVALID_ACTION: action es obligatorio y debe ser 'publish' o 'unpublish'.",
    );

    const missingIdentifier = await h.controller
      .publishVariant({ action: 'publish' }, actor)
      .catch((e) => e);
    expect(missingIdentifier.message).toBe(
      'MISSING_IDENTIFIER: debe indicar sku o variantId para publicar o despublicar.',
    );

    h.mockPrisma.variantMapping.findMany.mockResolvedValue([]);
    const notFound = await h.controller
      .publishVariant({ sku: 'NO-EXISTE', action: 'publish' }, actor)
      .catch((e) => e);
    expect(notFound.message).toBe(
      'VARIANT_NOT_FOUND: no se encontró la variante homologada en FUSE para aplicar la acción.',
    );
  });

  it('POST publish: JSON exacto con disponibilidad publicada (policy → 3 uds) y escritura aplicada', async () => {
    const h = createInventoryHarness();
    applyMutationMocks(h);
    process.env.SHOPIFY_INVENTORY_WRITES_ENABLED = 'true';
    h.mockShopifyPort.setInventoryQuantities.mockResolvedValue({
      success: true,
      updatedCount: 1,
    });

    const res = await h.controller.publishVariant(
      { sku: 'BCK-BURG-S', sizeLabel: 'S', action: 'publish' },
      actor,
    );

    expect(Object.keys(res)).toEqual([
      'ok',
      'persisted',
      'appliedToShop',
      'action',
      'sku',
      'variantId',
      'bsaleVariantId',
      'sizeLabel',
      'previousQuantity',
      'targetQuantity',
      'by',
      'when',
      'reason',
      'message',
    ]);
    expect(res).toEqual({
      ok: true,
      persisted: true,
      appliedToShop: true,
      action: 'publish',
      sku: 'BCK-BURG-S',
      variantId: '454102231',
      bsaleVariantId: 146417,
      sizeLabel: 'S',
      previousQuantity: 3,
      targetQuantity: 3,
      by: 'Samir (Dirección FUSE)',
      when: expect.any(String),
      reason: 'STOCK_PUBLISHED',
      message: 'Disponibilidad publicada en la tienda web (3 uds) y registrada en FUSE.',
    });
  });

  it('POST sync-now devuelve el resumen del scheduler intacto (delegación pura)', async () => {
    const h = createInventoryHarness();
    const summary = {
      mode: 'shadow' as const,
      officeId: 3,
      totalEvaluated: 12,
      deltasCount: 2,
      omittedCount: 1,
      liveWritesExecuted: 0,
      executionTimeMs: 45,
    };
    h.mockScheduler.triggerManualSync.mockResolvedValue(summary);

    await expect(h.controller.triggerManualSync()).resolves.toEqual(summary);
    expect(h.mockScheduler.triggerManualSync).toHaveBeenCalledWith();
  });
});
