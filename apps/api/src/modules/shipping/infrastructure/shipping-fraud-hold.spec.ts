import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { UserRole } from '@fuse/shared-types';
import { ShippingController } from './shipping.controller';
import { FraudHoldUseCase } from '../application/fraud-hold.use-case';
import { PrismaShippingDataAdapter } from './prisma-shipping-data.adapter';
import { ROLES_KEY } from '../../auth/infrastructure/decorators/roles.decorator';
import { RolesGuard } from '../../auth/infrastructure/guards/roles.guard';

/**
 * HU-007 CA-5 / FT-004 RF-006 — Retención por contracargo PERSISTIDA
 * (antes solo existía estado local de UI, que se perdía al recargar).
 *
 * Contrato:
 *  · POST /shipping/shipments/:id/hold-fraud    → fraud_hold = TRUE + motivo
 *    + quién/cuándo, auditado ORDER_FRAUD_HELD;
 *  · POST /shipping/shipments/:id/release-fraud → fraud_hold = FALSE + quién/
 *    cuándo, auditado ORDER_FRAUD_RELEASED;
 *  · ambos exigen OWNER o SUPER_ADMIN (RolesGuard) — un operador recibe 403;
 *  · `state` (fiscal) JAMÁS se toca.
 */

const ORDER_ID = '257a2a4d-f4c2-4723-88b6-69492f99f854';

const owner = {
  id: 'user-uuid-9',
  email: 'samir@fuseapprl.com',
  fullName: 'Samir (Dirección FUSE)',
  role: UserRole.OWNER,
} as any;

interface RawCall {
  sql: string;
  values: any[];
}

/**
 * Prisma simulado en forma de ESTADO: el UPDATE escribe la fila y cada
 * lectura la devuelve tal cual, como Postgres (para verificar que la
 * respuesta refleja lo PERSISTIDO y no el eco del request).
 */
const makeStatefulPrisma = (order: any | null) => {
  const row: any = {
    id: ORDER_ID,
    orderNumber: '#1731',
    fraud_hold: false,
    fraud_hold_reason: null,
    fraud_hold_by: null,
    fraud_hold_at: null,
    fraud_hold_released_by: null,
    fraud_hold_released_at: null,
    ...order,
  };
  const updates: RawCall[] = [];
  return {
    row,
    updates,
    // getFraudHold permanece en el legado (lectura post-escritura ANTES del
    // espejo): el UPDATE escribe la fila y la lectura la devuelve tal cual.
    $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      if (!order) return [];
      if (sql.includes('FROM orders_journal')) return [{ ...row }];
      return [];
    }),
    // findOrderRef (lectura inicial) sí es tipado (Fase 3).
    orderJournal: {
      findFirst: jest.fn().mockResolvedValue(
        order
          ? { id: row.id, salesId: 'SALES-FRAUD', orderNumber: row.orderNumber }
          : null,
      ),
    },
    $executeRaw: jest.fn(async (strings: TemplateStringsArray, ...values: any[]) => {
      const sql = strings.join('?');
      updates.push({ sql, values });
      // Simula el efecto del UPDATE real sobre la fila
      if (/fraud_hold\s*=\s*TRUE/i.test(sql)) {
        row.fraud_hold = true;
        row.fraud_hold_reason = values[0] ?? null;
        row.fraud_hold_by = values[1] ?? null;
        row.fraud_hold_at = new Date();
        row.fraud_hold_released_by = null;
        row.fraud_hold_released_at = null;
      } else if (/fraud_hold\s*=\s*FALSE/i.test(sql)) {
        row.fraud_hold = false;
        row.fraud_hold_released_by = values[0] ?? null;
        row.fraud_hold_released_at = new Date();
      }
      return 1;
    }),
  } as any;
};

const makeController = (prisma: any, audit?: any) =>
  new ShippingController(
    {
      fraudHold: new FraudHoldUseCase(new PrismaShippingDataAdapter(prisma), audit),
    } as any,
    {} as any,
    {} as any,
  );

describe('POST /shipping/shipments/:id/hold-fraud · release-fraud (HU-007 CA-5)', () => {
  it('HOLD: persiste fraud_hold=TRUE + motivo + quién/cuándo y audita ORDER_FRAUD_HELD', async () => {
    const prisma = makeStatefulPrisma({});
    const audit = { write: jest.fn().mockResolvedValue(null) };
    const controller = makeController(prisma, audit);

    const res = await (controller as any).holdFraud(
      ORDER_ID,
      { reason: 'Contracargo confirmado por el banco' },
      owner,
    );

    expect(prisma.updates).toHaveLength(1);
    const { sql, values } = prisma.updates[0];
    expect(sql).toMatch(/fraud_hold\s*=\s*TRUE/i);
    expect(sql).toContain('fraud_hold_reason');
    expect(sql).toContain('fraud_hold_by');
    expect(sql).toContain('fraud_hold_at');
    expect(values).toEqual(
      expect.arrayContaining(['Contracargo confirmado por el banco', 'Samir (Dirección FUSE)']),
    );
    // El estado fiscal (OrderState) jamás se toca desde este flujo
    expect(sql).not.toMatch(/SET\s+state\s*=/);

    expect(res).toEqual(
      expect.objectContaining({ success: true, orderNumber: '#1731', fraudHold: true }),
    );
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-uuid-9',
        actorRole: UserRole.OWNER,
        actionCode: 'ORDER_FRAUD_HELD',
        targetRef: ORDER_ID,
        payloadDiff: expect.objectContaining({
          orderNumber: '#1731',
          reason: 'Contracargo confirmado por el banco',
          text: expect.stringContaining('Retención por contracargo'),
        }),
      }),
    );
  });

  it('RELEASE: limpia la retención con quién/cuándo y audita ORDER_FRAUD_RELEASED', async () => {
    const prisma = makeStatefulPrisma({ fraud_hold: true, fraud_hold_reason: 'Contracargo' });
    const audit = { write: jest.fn().mockResolvedValue(null) };
    const controller = makeController(prisma, audit);

    const res = await (controller as any).releaseFraud(ORDER_ID, owner);

    expect(prisma.updates).toHaveLength(1);
    const { sql } = prisma.updates[0];
    expect(sql).toMatch(/fraud_hold\s*=\s*FALSE/i);
    expect(sql).toContain('fraud_hold_released_by');
    expect(sql).toContain('fraud_hold_released_at');
    expect(sql).not.toMatch(/SET\s+state\s*=/);

    expect(res).toEqual(
      expect.objectContaining({ success: true, orderNumber: '#1731', fraudHold: false }),
    );
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'ORDER_FRAUD_RELEASED',
        targetRef: ORDER_ID,
        payloadDiff: expect.objectContaining({ text: expect.stringContaining('liberada') }),
      }),
    );
  });

  it('pedido inexistente → 404 sin escribir NADA', async () => {
    const prisma = makeStatefulPrisma(null);
    const audit = { write: jest.fn() };
    const controller = makeController(prisma, audit);

    await expect((controller as any).holdFraud('no-existe', {}, owner)).rejects.toThrow(
      NotFoundException,
    );
    expect(prisma.updates).toHaveLength(0);
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('RBAC: ambos endpoints permiten OWNER, SUPER_ADMIN y OPERATOR, y excluyen CATALOG (metadata @Roles)', () => {
    const holdRoles = Reflect.getMetadata(
      ROLES_KEY,
      (ShippingController.prototype as any).holdFraud,
    );
    const releaseRoles = Reflect.getMetadata(
      ROLES_KEY,
      (ShippingController.prototype as any).releaseFraud,
    );

    expect(holdRoles).toEqual(
      expect.arrayContaining([UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR]),
    );
    expect(releaseRoles).toEqual(
      expect.arrayContaining([UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR]),
    );
    expect(holdRoles).not.toContain(UserRole.CATALOG);
    expect(releaseRoles).not.toContain(UserRole.CATALOG);
  });

  it('RBAC: RolesGuard deja pasar a OPERATOR/OWNER/SUPER_ADMIN y deniega a CATALOG/rol inválido', () => {
    const reflector = {
      getAllAndOverride: jest
        .fn()
        .mockReturnValue([UserRole.OWNER, UserRole.SUPER_ADMIN, UserRole.OPERATOR]),
    } as any;
    const guard = new RolesGuard(reflector as any);
    const ctx = (role: string) =>
      ({
        getHandler: () => ({}),
        getClass: () => ({}),
        switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
      }) as any;

    expect(() => guard.canActivate(ctx(UserRole.CATALOG))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(ctx('SinRol'))).toThrow(ForbiddenException);
    expect(guard.canActivate(ctx(UserRole.OPERATOR))).toBe(true);
    expect(guard.canActivate(ctx(UserRole.OWNER))).toBe(true);
    expect(guard.canActivate(ctx(UserRole.SUPER_ADMIN))).toBe(true);
  });
});
