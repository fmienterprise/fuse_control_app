import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import {
  SalesAuditLogStore,
  SalesDataPort,
  SalesOrderJournalStore,
  SalesOrderLineStore,
  SalesOrderObservationStore,
  SalesOrderShipmentStore,
  SalesOrderStore,
  SalesTransactionClient,
  SalesVariantMappingStore,
} from '../application/ports/sales-data.port';

/**
 * G-03/G-04 — Adaptador de datos de las rutas de `sales`: implementa el
 * puerto de la aplicación delegando en `PrismaService` SIN cambiar
 * comportamiento. Cada delegado se expone tal cual (misma referencia), el
 * SQL pasa como tag idéntico y `$transaction` recibe el MISMO arreglo de
 * operaciones (PrismaPromise reales), con lo que el orden de ejecución y
 * la atomicidad son los del controlador original. La forma callback (T46)
 * recibe un handle traducido a `SalesTransactionClient` con las mismas
 * tiendas, para que los casos de uso ejecuten escrituras relacionadas
 * (estado + espejo tipado + auditoría) en UNA transacción.
 *
 * Es el ÚNICO sitio, fuera de los tests, que traduce estas llamadas al ORM.
 */
@Injectable()
export class PrismaSalesQueriesAdapter implements SalesDataPort {
  constructor(private readonly prisma: PrismaService) {}

  get orderJournal(): SalesOrderJournalStore {
    return this.prisma.orderJournal as unknown as SalesOrderJournalStore;
  }

  get order(): SalesOrderStore {
    return this.prisma.order as unknown as SalesOrderStore;
  }

  get orderShipment(): SalesOrderShipmentStore {
    return this.prisma.orderShipment as unknown as SalesOrderShipmentStore;
  }

  get orderLine(): SalesOrderLineStore {
    return this.prisma.orderLine as unknown as SalesOrderLineStore;
  }

  get orderObservation(): SalesOrderObservationStore {
    return this.prisma.orderObservation as unknown as SalesOrderObservationStore;
  }

  get variantMapping(): SalesVariantMappingStore {
    return this.prisma.variantMapping as unknown as SalesVariantMappingStore;
  }

  get auditLog(): SalesAuditLogStore {
    return this.prisma.auditLog as unknown as SalesAuditLogStore;
  }

  $queryRaw<T = any>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T> {
    return (this.prisma as any).$queryRaw(strings, ...values);
  }

  $executeRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<number> {
    return (this.prisma as any).$executeRaw(strings, ...values);
  }

  $transaction<T = any>(ops: Array<PromiseLike<T>>): Promise<T[]>;
  $transaction<R>(fn: (tx: SalesTransactionClient) => Promise<R>): Promise<R>;
  $transaction<T = any>(
    arg: Array<PromiseLike<T>> | ((tx: SalesTransactionClient) => Promise<T>),
  ): Promise<any> {
    if (typeof arg === 'function') {
      return (this.prisma as any).$transaction((tx: unknown) =>
        arg(this.transactionClient(tx)),
      );
    }
    return (this.prisma as any).$transaction(arg);
  }

  /**
   * Handle de la transacción en curso → forma del puerto: los MISMOS
   * delegados del ORM (passthrough) más el SQL crudo, que los casos de uso
   * (`writeTypedState`) ejecutan dentro de la misma transacción.
   */
  private transactionClient(tx: unknown): SalesTransactionClient {
    const t = tx as any;
    return {
      orderJournal: t.orderJournal as unknown as SalesOrderJournalStore,
      order: t.order as unknown as SalesOrderStore,
      orderShipment: t.orderShipment as unknown as SalesOrderShipmentStore,
      orderLine: t.orderLine as unknown as SalesOrderLineStore,
      orderObservation: t.orderObservation as unknown as SalesOrderObservationStore,
      variantMapping: t.variantMapping as unknown as SalesVariantMappingStore,
      auditLog: t.auditLog as unknown as SalesAuditLogStore,
      $queryRaw: (strings, ...values) => t.$queryRaw(strings, ...values),
      $executeRaw: (strings, ...values) => t.$executeRaw(strings, ...values),
    };
  }
}
