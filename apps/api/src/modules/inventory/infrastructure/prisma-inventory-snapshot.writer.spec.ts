import { PrismaInventorySnapshotWriter } from './prisma-inventory-snapshot.writer';

function makePrisma() {
  return {
    $executeRaw: jest.fn().mockResolvedValue(1),
    $executeRawUnsafe: jest.fn().mockResolvedValue(0),
  } as any;
}

/**
 * Escrituras crudas en `inventory_snapshots` (fuse_adjusted_* y fuse_publish_*)
 * que antes ejecutaba el controlador: este adaptador debe conservar el SQL
 * exacto y el guard ADD-ONLY de columnas.
 */
describe('PrismaInventorySnapshotWriter — SQL de ajuste y publicación (contrato)', () => {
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

    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = prisma.$executeRaw.mock.calls[0];
    const sql = strings.join(' ');
    expect(sql).toContain('UPDATE inventory_snapshots');
    expect(sql).toContain('fuse_adjusted_qty');
    expect(sql).toContain('fuse_previous_qty');
    expect(sql).toContain('fuse_adjustment_reason');
    expect(sql).toContain('fuse_adjusted_by');
    expect(sql).toContain('fuse_adjusted_at');
    expect(sql).toContain('WHERE "shopifyVariantId" =');
    expect(values).toEqual([
      2,
      -2,
      'Conteo físico',
      'Samir (Dirección FUSE)',
      new Date('2026-11-24T10:00:00.000Z'),
      '454102233',
    ]);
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

    const [strings, ...values] = prisma.$executeRaw.mock.calls[0];
    const sql = strings.join(' ');
    expect(sql).toContain('fuse_publish_action');
    expect(sql).toContain('fuse_publish_target_qty');
    expect(sql).toContain('fuse_published_by');
    expect(sql).toContain('fuse_published_at');
    expect(values).toEqual([
      'publish',
      3,
      'Samir (Dirección FUSE)',
      new Date('2026-11-24T11:00:00.000Z'),
      '454102231',
    ]);
  });

  it('ensureFuseColumns ejecuta el ALTER ADD-ONLY una sola vez por instancia', async () => {
    const prisma = makePrisma();
    const writer = new PrismaInventorySnapshotWriter(prisma);

    await writer.ensureFuseColumns();
    await writer.ensureFuseColumns();

    expect(prisma.$executeRawUnsafe).toHaveBeenCalledTimes(1);
    const ddl = prisma.$executeRawUnsafe.mock.calls[0][0] as string;
    expect(ddl).toContain('ALTER TABLE inventory_snapshots');
    expect(ddl).toContain('ADD COLUMN IF NOT EXISTS fuse_adjusted_qty INTEGER');
    expect(ddl).toContain('ADD COLUMN IF NOT EXISTS fuse_published_at TIMESTAMP(3)');
  });

  it('no lanza ni escribe nada cuando Prisma no expone $executeRaw (guard best-effort)', async () => {
    const prisma = { $executeRawUnsafe: jest.fn().mockResolvedValue(0) } as any;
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
  });
});
