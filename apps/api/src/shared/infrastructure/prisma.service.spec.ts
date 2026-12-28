import { PrismaService, ADD_ONLY_SCHEMA_DDL } from './prisma.service';

describe('PrismaService.ensureAddOnlySchema (Fase 4 — DB-01 cerrado)', () => {
  it('solo ejecuta CREATE TABLE IF NOT EXISTS — ningún ALTER TABLE ni ADD COLUMN en runtime', async () => {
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
    // Fase 4 (T6): los ALTER TABLE ADD COLUMN en runtime fueron eliminados —
    // sus columnas viven en schema.prisma / modelos Order y OrderShipment.
    expect(joined).not.toContain('ALTER TABLE');
    expect(joined).not.toContain('ADD COLUMN');
    // Quedan solo las tablas operativas add-only (CREATE idempotente).
    expect(joined).toContain('CREATE TABLE IF NOT EXISTS courier_sessions');
    expect(joined).toContain('CREATE TABLE IF NOT EXISTS dni_validation_cache');
    expect(joined).toContain('CREATE TABLE IF NOT EXISTS olva_label_staging');
    expect(ADD_ONLY_SCHEMA_DDL.every((ddl) => /^CREATE TABLE IF NOT EXISTS/.test(ddl.trim()))).toBe(true);
  });
});
