import { Provider } from '@nestjs/common';
import { AUDIT_LOG_PORT } from '../application/ports/audit-log.port';
import {
  ORDER_JOURNAL_READ_PORT,
  SHIPPING_QUERY_PORT,
} from '../application/order-observations.service';
import { AuditLogWriterAdapter } from './audit-log-writer.adapter';
import { OrderJournalReadAdapter } from './order-journal-read.adapter';
import { ShippingQueryAdapter } from './shipping-query.adapter';

/**
 * G-03 — bindings de los puertos de la aplicación de `sales`. El módulo
 * (`sales.module.ts`) los agrega a su arreglo `providers` con
 * `...salesApplicationProviders`: cada adaptador se resuelve con una
 * instancia YA registrada (PrismaService y AuditLogWriter en el propio
 * módulo; ShipmentMapperService exportado por ShippingModule).
 */
export const salesApplicationProviders: Provider[] = [
  { provide: AUDIT_LOG_PORT, useClass: AuditLogWriterAdapter },
  { provide: ORDER_JOURNAL_READ_PORT, useClass: OrderJournalReadAdapter },
  { provide: SHIPPING_QUERY_PORT, useClass: ShippingQueryAdapter },
];
