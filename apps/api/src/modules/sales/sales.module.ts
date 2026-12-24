import { Module } from '@nestjs/common';
import { WebhooksController } from './infrastructure/webhooks.controller';
import { SalesController } from './infrastructure/sales.controller';
import {
  IngestPaidOrderUseCase,
  ORDER_JOURNAL_REPOSITORY,
} from './application/use-cases/ingest-paid-order.use-case';
import { IngestBsaleDocumentUseCase } from './application/use-cases/ingest-bsale-document.use-case';
import {
  ReconcileAmbiguousOrderUseCase,
  RECONCILIATION_JOURNAL_REPO,
  RECONCILIATION_ERP_PORT,
} from './application/use-cases/reconcile-ambiguous-order.use-case';
import {
  EmitPendingOrdersUseCase,
  EMISSION_JOURNAL_REPO,
} from './application/use-cases/emit-pending-orders.use-case';
import { PrismaOrderJournalRepository } from './infrastructure/prisma-order-journal.repository';
import { SalesPollingScheduler } from './infrastructure/sales-polling.scheduler';
import {
  SalesBsalePollingScheduler,
  BSALE_DOCUMENT_INGESTION_USE_CASE,
} from './infrastructure/bsale-polling.scheduler';
import { EmitPendingOrdersScheduler } from './infrastructure/emit-pending.scheduler';
import { ObservationsController } from './infrastructure/observations.controller';
import { SalesFlowActionsController } from './infrastructure/sales-flow-actions.controller';
import { ConfirmQuoteFlowAction } from '../shipping/flow-actions/confirm-quote.flow-action';
import { PrepareFlowAction } from '../shipping/flow-actions/prepare.flow-action';
import { DeliverStoreFlowAction } from '../shipping/flow-actions/deliver-store.flow-action';
import { DispatchFlowAction } from '../shipping/flow-actions/dispatch.flow-action';
import { RevertFlowAction } from '../shipping/flow-actions/revert-flow.flow-action';
import { SwitchToPickupFlowAction } from '../shipping/flow-actions/switch-to-pickup.flow-action';
import { SwitchToShippingFlowAction } from '../shipping/flow-actions/switch-to-shipping.flow-action';
import { VoidDispatchAndRevertFlowAction } from '../shipping/flow-actions/void-dispatch-and-revert.flow-action';
import { CustomerNotificationService } from '../shipping/flow-actions/customer-notification.service';
import { OrderObservationsService } from './application/order-observations.service';
import { AuditLogWriter } from '../../shared/infrastructure/audit-log.writer';
import { ShippingModule } from '../shipping/shipping.module';
import { PrismaService } from '../../shared/infrastructure/prisma.service';
import { AuthModule } from '../auth/auth.module';
import { ERP_PORT } from '../../shared/ports/erp.port';
import {
  SALES_EMIT_CONFIG_PORT,
  EnvSalesEmitConfig,
} from '../../shared/ports/sales-emit-config.port';
import { BsaleErpAdapter } from '../../shared/adapters/bsale/bsale-erp.adapter';
import { DefaultBsaleHttpClient } from '../../shared/adapters/bsale/bsale-http.client';
import { BsaleInstanceMetadataService } from '../../shared/adapters/bsale/bsale-instance-metadata.service';
import { OfficialDniValidator } from '../../shared/adapters/dni/official-dni.validator';
import { PrismaDniValidationCache } from '../../shared/infrastructure/prisma-dni-validation-cache';
import { CatalogMappingModule } from '../catalog-mapping/catalog-mapping.module';
import { BsaleDispatchSyncScheduler } from './infrastructure/bsale-dispatch-sync.scheduler';
import { SyncBsaleDispatchesUseCase } from './application/use-cases/sync-bsale-dispatches.use-case';
import { BsaleShippingReader } from '../../shared/adapters/bsale/bsale-shipping.reader';
import { salesApplicationProviders } from './infrastructure/sales-application.providers';
import { DualWriteOrdersService } from './application/dual-write-orders.service';
import { salesCatalogDiscoveryProviders } from './infrastructure/sales-catalog-discovery.providers';
import { SALES_DISPATCH_SYNC_PROVIDERS } from './infrastructure/sales-dispatch-sync.providers';
import { SALES_QUERIES_PROVIDERS } from './infrastructure/sales-queries.providers';

@Module({
  imports: [AuthModule, ShippingModule, CatalogMappingModule],
  controllers: [
    WebhooksController,
    SalesController,
    ObservationsController,
    SalesFlowActionsController,
  ],
  providers: [
    PrismaService,
    AuditLogWriter,
    OrderObservationsService,
    // T15 — acciones reales del flujo de envíos/recojos (misma clase de
    // objetos que las flow-actions de guía, en shipping/flow-actions/)
    ConfirmQuoteFlowAction,
    PrepareFlowAction,
    DeliverStoreFlowAction,
    DispatchFlowAction,
    RevertFlowAction,
    SwitchToPickupFlowAction,
    SwitchToShippingFlowAction,
    VoidDispatchAndRevertFlowAction,
    CustomerNotificationService,
    IngestPaidOrderUseCase,
    IngestBsaleDocumentUseCase,
    ReconcileAmbiguousOrderUseCase,
    EmitPendingOrdersUseCase,
    SalesPollingScheduler,
    SalesBsalePollingScheduler,
    BsaleDispatchSyncScheduler,
    SyncBsaleDispatchesUseCase,
    {
      provide: BsaleShippingReader,
      useFactory: () => new BsaleShippingReader(new DefaultBsaleHttpClient()),
    },
    EmitPendingOrdersScheduler,
    // Descubrimiento dinámico de la instancia BSale configurada (ids + catálogo)
    BsaleInstanceMetadataService,
    {
      provide: BSALE_DOCUMENT_INGESTION_USE_CASE,
      useFactory: (
        repo: PrismaOrderJournalRepository,
        erpPort: BsaleErpAdapter,
        audit: AuditLogWriter,
        dualWrite: DualWriteOrdersService,
      ) => {
        try {
          // Resolución diferida para coexistir con T9b (IngestBsaleDocumentUseCase) antes y después del merge
          // eslint-disable-next-line @typescript-eslint/no-var-requires
          const mod = require('./application/use-cases/ingest-bsale-document.use-case');
          if (mod?.IngestBsaleDocumentUseCase) {
            return new mod.IngestBsaleDocumentUseCase(repo, erpPort, audit, dualWrite);
          }
        } catch {
          // Aún no integrado en esta rama; el scheduler omite ciclos de forma segura
        }
        return null;
      },
      inject: [ORDER_JOURNAL_REPOSITORY, ERP_PORT, AuditLogWriter, DualWriteOrdersService],
    },
    {
      provide: ORDER_JOURNAL_REPOSITORY,
      useClass: PrismaOrderJournalRepository,
    },
    {
      provide: EMISSION_JOURNAL_REPO,
      useClass: PrismaOrderJournalRepository,
    },
    {
      provide: ERP_PORT,
      useFactory: (metadata: BsaleInstanceMetadataService, prisma: PrismaService) =>
        new BsaleErpAdapter(
          new DefaultBsaleHttpClient(),
          metadata,
          // Verificador oficial de DNI con caché por DNI: el veredicto se
          // persiste (cuota mensual acotada de 1000 consultas en APIsPERU) y
          // un DNI menor/inexistente no se vuelve a consultar.
          new OfficialDniValidator({ cache: new PrismaDniValidationCache(prisma) }),
        ),
      inject: [BsaleInstanceMetadataService, PrismaService],
    },
    {
      provide: BsaleErpAdapter,
      useExisting: ERP_PORT,
    },
    {
      // G-07 — EMISSION_AUTO_RETRY se resuelve fuera de la capa de
      // aplicación del caso de uso de emisión.
      provide: SALES_EMIT_CONFIG_PORT,
      useClass: EnvSalesEmitConfig,
    },
    {
      provide: RECONCILIATION_JOURNAL_REPO,
      useClass: PrismaOrderJournalRepository,
    },
    {
      provide: RECONCILIATION_ERP_PORT,
      useExisting: ERP_PORT,
    },
    // G-03 — puertos de la aplicación de sales (auditoría, lectura de
    // journal, consulta de envíos, descubrimiento de catálogo y dispatch sync).
    ...salesApplicationProviders,
    ...salesCatalogDiscoveryProviders,
    ...SALES_DISPATCH_SYNC_PROVIDERS,
    // G-04/G-05 — casos de uso de las rutas de sales (puerto de datos +
    // adaptador Prisma + servicios compartidos de lookup/void).
    ...SALES_QUERIES_PROVIDERS,
  ],
  exports: [
    IngestPaidOrderUseCase,
    IngestBsaleDocumentUseCase,
    ReconcileAmbiguousOrderUseCase,
    EmitPendingOrdersUseCase,
    SalesPollingScheduler,
    SalesBsalePollingScheduler,
    ORDER_JOURNAL_REPOSITORY,
  ],
})
export class SalesModule {}
