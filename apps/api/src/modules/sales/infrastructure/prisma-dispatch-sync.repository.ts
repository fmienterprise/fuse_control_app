import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import {
  DispatchSyncAuditCreateArgs,
  DispatchSyncAuditFindFirstArgs,
  DispatchSyncAuditFindManyArgs,
  DispatchSyncAuditLogStore,
  DispatchSyncObservationCreateArgs,
  DispatchSyncObservationFindFirstArgs,
  DispatchSyncOrderFindManyArgs,
  DispatchSyncOrderFindUniqueArgs,
  DispatchSyncOrderJournalStore,
  DispatchSyncOrderObservationStore,
  DispatchSyncPort,
  DispatchSyncStore,
  DispatchSyncTransactionOptions,
  DispatchSyncTypedOrderFindManyArgs,
  DispatchSyncTypedOrderStore,
  isSqlFragment,
} from '../application/ports/dispatch-sync.port';

/**
 * Adaptador Prisma del puerto de sincronización de despachos (G-03): conserva
 * las mismas llamadas y el mismo SQL que vivían en el caso de uso (byte
 * identico), traduciendo los tipos del puerto a los de Prisma solo en este
 * límite, de modo que la capa de aplicación no importa el ORM.
 */

/** Los fragmentos del puerto viajan como `Sql` de Prisma con el mismo texto. */
function toPrismaValues(values: readonly unknown[]): unknown[] {
  return values.map((value) =>
    isSqlFragment(value)
      ? Prisma.sql(value.strings as readonly string[], ...(value.values as any[]))
      : value,
  );
}

@Injectable()
export class PrismaDispatchSyncRepository implements DispatchSyncPort {
  constructor(private readonly prisma: PrismaService) {}

  get auditLog(): DispatchSyncAuditLogStore {
    return {
      findMany: (args?: DispatchSyncAuditFindManyArgs) =>
        this.prisma.auditLog.findMany(args as Prisma.AuditLogFindManyArgs),
      findFirst: (args?: DispatchSyncAuditFindFirstArgs) =>
        this.prisma.auditLog.findFirst(args as Prisma.AuditLogFindFirstArgs),
      create: (args: DispatchSyncAuditCreateArgs) =>
        this.prisma.auditLog.create({ data: args.data as Prisma.AuditLogCreateInput }),
    };
  }

  get orderJournal(): DispatchSyncOrderJournalStore {
    return {
      findUnique: (args: DispatchSyncOrderFindUniqueArgs) =>
        this.prisma.orderJournal.findUnique(args as Prisma.OrderJournalFindUniqueArgs),
      findMany: (args?: DispatchSyncOrderFindManyArgs) =>
        this.prisma.orderJournal.findMany(args as Prisma.OrderJournalFindManyArgs),
    };
  }

  get orderObservation(): DispatchSyncOrderObservationStore {
    return {
      findFirst: (args: DispatchSyncObservationFindFirstArgs) =>
        this.prisma.orderObservation.findFirst(args as Prisma.OrderObservationFindFirstArgs),
      create: (args: DispatchSyncObservationCreateArgs) =>
        this.prisma.orderObservation.create({
          data: args.data as Prisma.OrderObservationUncheckedCreateInput,
        }),
    };
  }

  /** Fase 3: modelo tipado `orders` + `order_shipments` (lecturas de flujo). */
  get order(): DispatchSyncTypedOrderStore {
    return {
      findMany: (args?: DispatchSyncTypedOrderFindManyArgs) =>
        this.prisma.order.findMany(args as Prisma.OrderFindManyArgs),
      findUnique: (args: {
        where: { salesId: string };
        select?: { shipment?: { select?: Record<string, boolean> } };
      }) => this.prisma.order.findUnique(args as Prisma.OrderFindUniqueArgs),
    };
  }

  queryRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]> {
    return this.prisma.$queryRaw<unknown[]>(strings, ...toPrismaValues(values));
  }

  executeRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<number> {
    return this.prisma.$executeRaw(strings, ...toPrismaValues(values));
  }

  transaction<T>(
    fn: (tx: DispatchSyncStore) => Promise<T>,
    options?: DispatchSyncTransactionOptions,
  ): Promise<T> {
    return this.prisma.$transaction(
      (tx) => fn(tx as unknown as DispatchSyncStore),
      options?.isolationLevel
        ? { isolationLevel: Prisma.TransactionIsolationLevel[options.isolationLevel] }
        : undefined,
    );
  }
}
