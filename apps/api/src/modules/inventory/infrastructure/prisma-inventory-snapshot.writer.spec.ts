import * as fs from 'fs';
import * as path from 'path';
import { PrismaInventorySnapshotWriter } from './prisma-inventory-snapshot.writer';

function makePrisma() {
  return {
    inventorySnapshot: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  } as any;
}

/**
 * Escrituras TIPADAS en `inventory_snapshots` (fuse_adjusted_* y fuse_publish_*)
 * que antes ejecutaba el controlador como SQL crudo: el adaptador delega en
 * `prisma.inventorySnapshot.updateMany` sobre las columnas declaradas en
 * `prisma/schema.prisma`. Sin DDL ni SQL crudo en runtime (DB-01/DB-08).
 */
describe('PrismaInventorySnapshotWriter — escrituras tipadas de ajuste y publicación (contrato)', () => {
  it('recordAdjustment escribe fuse_adjusted_* y fuse_previous_qty para la variante exacta', async () => {
    const prisma = makePrisma();
    const writer = new PrismaInventorySnapshotWriter(prisma);

    await writer.recordAdjustment({
      shopifyVariantId: '454102233',
      quantity: 2,
      previousQuantity: -2,
      reason: 'Conteo físico',
      by: 'Samir (Dirección FUSE)',
      at: new Date('2026-11-24T10:00:00.000Z'),
    });

    expect(prisma.inventorySnapshot.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.inventorySnapshot.updateMany).toHaveBeenCalledWith({
      where: { shopifyVariantId: '454102233' },
      data: {
        fuseAdjustedQty: 2,
        fusePreviousQty: -2,
        fuseAdjustmentReason: 'Conteo físico',
        fuseAdjustedBy: 'Samir (Dirección FUSE)',
        fuseAdjustedAt: new Date('2026-11-24T10:00:00.000Z'),
      },
    });
  });

  it('recordPublish escribe fuse_publish_* con la acción y el objetivo exactos', async () => {
    const prisma = makePrisma();
    const writer = new PrismaInventorySnapshotWriter(prisma);

    await writer.recordPublish({
      shopifyVariantId: '454102231',
      action: 'publish',
      targetQuantity: 3,
      by: 'Samir (Dirección FUSE)',
      at: new Date('2026-11-24T11:00:00.000Z'),
    });

    expect(prisma.inventorySnapshot.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.inventorySnapshot.updateMany).toHaveBeenCalledWith({
      where: { shopifyVariantId: '454102231' },
      data: {
        fusePublishAction: 'publish',
        fusePublishTargetQty: 3,
        fusePublishedBy: 'Samir (Dirección FUSE)',
        fusePublishedAt: new Date('2026-11-24T11:00:00.000Z'),
      },
    });
  });

  it('el mecanismo ensureFuseColumns fue retirado por completo — ni puerto, adaptador ni call sites (DB-01)', async () => {
    const writer = new PrismaInventorySnapshotWriter(makePrisma());

    expect((writer as any).ensureFuseColumns).toBeUndefined();

    const read = (relative: string) =>
      fs.readFileSync(path.join(__dirname, relative), 'utf8');

    const writerSource = read('prisma-inventory-snapshot.writer.ts');
    expect(writerSource).not.toContain('ALTER TABLE');
    expect(writerSource).not.toContain('ADD COLUMN');
    expect(writerSource).not.toContain('$executeRaw');
    expect(writerSource).not.toContain('$queryRaw');
    expect(writerSource).not.toContain('ensureFuseColumns');

    expect(read('../application/inventory.ports.ts')).not.toContain('ensureFuseColumns');
    expect(read('../application/create-stock-adjustment.use-case.ts')).not.toContain(
      'ensureFuseColumns',
    );
    expect(read('../application/publish-stock-variant.use-case.ts')).not.toContain(
      'ensureFuseColumns',
    );
  });

  it('funciona sin $executeRaw/$executeRawUnsafe — ninguna escritura depende de SQL crudo', async () => {
    const prisma = makePrisma();
    const writer = new PrismaInventorySnapshotWriter(prisma);

    await expect(
      writer.recordAdjustment({
        shopifyVariantId: '4541',
        quantity: 1,
        previousQuantity: 0,
        reason: 'x',
        by: 'y',
        at: new Date(),
      }),
    ).resolves.toBeUndefined();
    await expect(
      writer.recordPublish({
        shopifyVariantId: '4541',
        action: 'unpublish',
        targetQuantity: 0,
        by: 'y',
        at: new Date(),
      }),
    ).resolves.toBeUndefined();
  });
});
