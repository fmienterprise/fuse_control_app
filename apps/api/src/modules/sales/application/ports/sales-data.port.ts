/**
 * G-03/G-04 — Puerto de datos de las consultas y acciones de `sales`.
 *
 * Los casos de uso de `application/use-cases/sales-queries/` solo conocen
 * esta interfaz y este token; el adaptador de infraestructura
 * (`infrastructure/prisma-sales-queries.adapter.ts`) delega en `PrismaService`
 * sin cambiar comportamiento: misma entrada, mismo orden de llamadas, mismo
 * resultado (las filas pasan SIN reconstruir, de modo que los JSON de
 * respuesta siguen idénticos).
 *
 * La forma del puerto replica el subconjunto Prisma que el controlador usaba
 * directamente (incluido el runner de transacciones: arreglo de operaciones
 * Y callback con handle, las dos formas que soporta el ORM), pero sin importar
 * `@prisma/client`: cada tipo es propio de la aplicación y el adaptador es el
 * único sitio que traduce al ORM.
 */

/** Token de inyección del puerto en `sales.module.ts`. */
export const SALES_DATA_PORT = Symbol('SalesDataPort');

/**
 * Fila devuelta por el adaptador: el objeto REAL de Prisma (o el doble de
 * test), pasado tal cual. Nunca se reconstruye aquí.
 */
export type SalesRow = Record<string, any>;

/** Argumentos de lectura (`findMany` / `findFirst` / `findUnique`). */
export interface SalesFindArgs {
  where?: Record<string, any>;
  include?: Record<string, any>;
  orderBy?: Record<string, any>;
  select?: Record<string, any>;
  take?: number;
}

/** Argumentos de lectura única (`findUnique` exige `where`). */
export interface SalesFindUniqueArgs extends SalesFindArgs {
  where: Record<string, any>;
}

/** Argumentos de conteo (`count`). */
export interface SalesCountArgs {
  where?: Record<string, any>;
}

/** Argumentos de escritura (`update`). */
export interface SalesUpdateArgs {
  where: Record<string, any>;
  data: Record<string, any>;
  include?: Record<string, any>;
}

/** Argumentos de creación (`create`). */
export interface SalesCreateArgs {
  data: Record<string, any>;
}

/** Argumentos de borrado masivo (`deleteMany`). */
export interface SalesDeleteManyArgs {
  where: Record<string, any>;
}

/** Resultado de `deleteMany` (Prisma devuelve `{ count }`). */
export interface SalesDeleteManyResult {
  count: number;
}

/** Superficie de lectura/escritura de `orders_journal`. */
export interface SalesOrderJournalStore {
  findMany(args?: SalesFindArgs): Promise<SalesRow[]>;
  findFirst(args?: SalesFindArgs): Promise<SalesRow | null>;
  findUnique(args?: SalesFindUniqueArgs): Promise<SalesRow | null>;
  count(args?: SalesCountArgs): Promise<number>;
  update(args: SalesUpdateArgs): Promise<SalesRow>;
}

/**
 * Superficie de lectura de `orders` (Fase 3 del rediseño, S2): el modelo
 * tipado que reemplaza a las columnas add-only de `orders_journal`.
 * `salesId` es la llave de puente con el legado (`orders.id` es un uuid
 * NUEVO distinto de `orders_journal.id`).
 */
export interface SalesOrderStore {
  findMany(args?: SalesFindArgs): Promise<SalesRow[]>;
  findFirst(args?: SalesFindArgs): Promise<SalesRow | null>;
  findUnique(args: SalesFindUniqueArgs): Promise<SalesRow | null>;
}

/**
 * Superficie de lectura de `order_shipments` (satélite 1:0..1 tipado):
 * incluye la relación `order` (para cruzar por `salesId`) y los bloques
 * JSONB `destination` / `quote` / `tracking_snapshot`.
 */
export interface SalesOrderShipmentStore {
  findMany(args?: SalesFindArgs): Promise<SalesRow[]>;
  findFirst(args?: SalesFindArgs): Promise<SalesRow | null>;
  findUnique(args: SalesFindUniqueArgs): Promise<SalesRow | null>;
}

/** Superficie de `order_lines`. */
export interface SalesOrderLineStore {
  create(args: SalesCreateArgs): Promise<SalesRow>;
  update(args: SalesUpdateArgs): Promise<SalesRow>;
  deleteMany(args: SalesDeleteManyArgs): Promise<SalesDeleteManyResult>;
}

/** Superficie de `order_observations`. */
export interface SalesOrderObservationStore {
  create(args: SalesCreateArgs): Promise<SalesRow>;
}

/** Superficie de `variant_mappings` (homologación de variantes + snapshot). */
export interface SalesVariantMappingStore {
  findMany(args?: SalesFindArgs): Promise<SalesRow[]>;
}

/** Superficie de `audit_logs` (mejor esfuerzo en el caso de uso). */
export interface SalesAuditLogStore {
  create(args: SalesCreateArgs): Promise<SalesRow>;
}

/**
 * Handle de una transacción interactiva (T46): las MISMAS tiendas del
 * puerto, pero atadas al `tx` en curso. El adaptador es el único sitio que
 * lo traduce al handle de transacción del ORM; los casos de uso lo usan
 * para ejecutar escrituras relacionadas (estado + espejo tipado +
 * auditoría) de forma atómica en UNA sola transacción.
 */
export interface SalesTransactionClient {
  orderJournal: SalesOrderJournalStore;
  order: SalesOrderStore;
  orderShipment: SalesOrderShipmentStore;
  orderLine: SalesOrderLineStore;
  orderObservation: SalesOrderObservationStore;
  variantMapping: SalesVariantMappingStore;
  auditLog: SalesAuditLogStore;
  /** SQL crudo dentro de la transacción (espejo tipado lo relee aquí). */
  $queryRaw<T = any>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  /** UPDATE/DELETE crudo dentro de la transacción. */
  $executeRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<number>;
}

/**
 * Puerto de datos completo de las rutas de `sales`. El adaptador traduce
 * exactamente estas llamadas a `PrismaService`; los dobles de test las
 * implementan con la misma forma que los mocks históricos del controlador.
 */
export interface SalesDataPort {
  orderJournal: SalesOrderJournalStore;
  /** Fase 3: pedidos en el modelo tipado `orders`. */
  order: SalesOrderStore;
  /** Fase 3: satélite logístico tipado `order_shipments`. */
  orderShipment: SalesOrderShipmentStore;
  orderLine: SalesOrderLineStore;
  orderObservation: SalesOrderObservationStore;
  variantMapping: SalesVariantMappingStore;
  auditLog: SalesAuditLogStore;
  /** Query parametrado en forma de etiqueta (SQL plano de columnas add-only). */
  $queryRaw<T = any>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  /** UPDATE/DELETE parametrado en forma de etiqueta. */
  $executeRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<number>;
  /** Transacción con arreglo de operaciones (mismo contrato que el ORM). */
  $transaction<T = any>(ops: Array<PromiseLike<T>>): Promise<T[]>;
  /**
   * Transacción interactiva con callback (T46): el callback recibe el
   * handle de la transacción en curso y TODO lo que ejecute dentro —
   * escrituras de estado, espejo tipado y auditoría — se commitea (o
   * revierte) atómicamente. La forma de arreglo se mantiene intacta para
   * los llamadores existentes.
   */
  $transaction<R>(fn: (tx: SalesTransactionClient) => Promise<R>): Promise<R>;
}
