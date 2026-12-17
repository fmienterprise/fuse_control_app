import { PrismaService, ADD_ONLY_SCHEMA_DDL } from './prisma.service';

describe('PrismaService.ensureAddOnlySchema', () => {
  it('runs idempotent DDL for orders_journal, inventory_snapshots, and courier_sessions', async () => {
    const executed: string[] = [];
    const service = Object.create(PrismaService.prototype) as PrismaService;
    (service as any).logger = { log: jest.fn(), error: jest.fn() };
    (service as any).$executeRawUnsafe = jest.fn(async (sql: string) => {
      executed.push(sql);
      return 0;
    });

    await service.ensureAddOnlySchema();

    expect(executed).toHaveLength(ADD_ONLY_SCHEMA_DDL.length);
    const joined = executed.join('\n');
    expect(joined).toContain('ALTER TABLE orders_journal');
    expect(joined).toContain('ADD COLUMN IF NOT EXISTS fraud_hold BOOLEAN NOT NULL DEFAULT FALSE');
    expect(joined).toContain('ADD COLUMN IF NOT EXISTS customer_phone TEXT');
    expect(joined).toContain('ADD COLUMN IF NOT EXISTS customer_province TEXT');
    expect(joined).toContain('ADD COLUMN IF NOT EXISTS customer_carrier_hint TEXT');
    expect(joined).toContain('ADD COLUMN IF NOT EXISTS sales_channel TEXT');
    expect(joined).toContain('ADD COLUMN IF NOT EXISTS seller_name TEXT');
    expect(joined).toContain('ADD COLUMN IF NOT EXISTS shipping_flow_state TEXT');
    expect(joined).toContain('ADD COLUMN IF NOT EXISTS shipping_tracking_snapshot JSONB');
    expect(joined).toContain('ADD COLUMN IF NOT EXISTS "responsibleName" TEXT');
    expect(joined).toContain('ALTER TABLE inventory_snapshots');
    expect(joined).toContain('CREATE TABLE IF NOT EXISTS courier_sessions');
    expect(joined).toContain('CREATE TABLE IF NOT EXISTS dni_validation_cache');
  });
});
