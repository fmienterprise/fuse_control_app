import { Test } from '@nestjs/testing';
import { SettingsModule } from './settings.module';
import { SettingsController } from './settings.controller';
import {
  AUDIT_LOG_READ_PORT,
  AuditLogReadPort,
  ListAuditLogUseCase,
} from './application/list-audit-log.use-case';
import { PrismaAuditLogRepository } from './infrastructure/prisma-audit-log.repository';

/**
 * La compilación del grafo incluye AuthModule, cuyo JwtModule exige
 * JWT_SECRET; el spec pone un valor ficticio y lo restaura para no depender
 * del entorno de quien corre la suite.
 */
describe('SettingsModule — composición hexagonal del registro de auditoría', () => {
  const previousSecret = process.env.JWT_SECRET;

  beforeAll(() => {
    process.env.JWT_SECRET = 'settings-module-spec-fake-secret';
  });

  afterAll(() => {
    if (previousSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = previousSecret;
    }
  });

  it('compone el caso de uso con el puerto de lectura sobre el adaptador Prisma', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [SettingsModule],
    }).compile();

    const controller = moduleRef.get(SettingsController);
    const useCase = moduleRef.get(ListAuditLogUseCase);
    const port = moduleRef.get<AuditLogReadPort>(AUDIT_LOG_READ_PORT);

    expect(controller).toBeInstanceOf(SettingsController);
    expect(useCase).toBeInstanceOf(ListAuditLogUseCase);
    // Resuelve el token del puerto: un provider ausente o con token distinto
    // revierte aquí antes de tocar la ruta.
    expect(port).toBeInstanceOf(PrismaAuditLogRepository);

    await moduleRef.close();
  });
});
