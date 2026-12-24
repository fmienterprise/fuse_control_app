import { Module, Global } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { SHIPPING_PORT, OLVA_SHIPPING_PORT } from '../../shared/ports/shipping.port';
import { ShalomHttpClient } from '../../shared/adapters/shalom/shalom-http.client';
import { ShalomShippingAdapter } from '../../shared/adapters/shalom/shalom-shipping.adapter';
import { OlvaShippingAdapter } from '../../shared/adapters/olva/olva-shipping.adapter';
import { OlvaRegistryClient } from '../../shared/adapters/olva/olva-registry.client';
import { AuditLogWriter } from '../../shared/infrastructure/audit-log.writer';
import { ShippingController } from './infrastructure/shipping.controller';
import { ShipmentMapperService } from './infrastructure/shipment-mapper.service';
import { ShalomSessionService } from './infrastructure/shalom-session.service';
import { ShalomPortalQueryService } from './infrastructure/shalom-portal-query.service';
import { ShalomPackageFitService } from './infrastructure/shalom-package-fit.service';
import { ShalomLoginProxyController } from './shalom-login-proxy/shalom-login-proxy.controller';
import { ShalomLoginProxyService } from './shalom-login-proxy/shalom-login-proxy.service';
import { ShalomSessionCaptureController } from './shalom-session-capture/shalom-session-capture.controller';
import { ShalomSessionCaptureService } from './shalom-session-capture/shalom-session-capture.service';
import { PrismaService } from '../../shared/infrastructure/prisma.service';
import { AuthModule } from '../auth/auth.module';
import { EmitGuideFlowAction } from './flow-actions/emit-guide.flow-action';
import { RegisterGuideFlowAction } from './flow-actions/register-guide.flow-action';
import {
  EMISSION_DETAILS_PROVIDER,
  ORDER_DESTINATION_SOURCE,
  ShopifyEmissionDetailsProvider,
} from './flow-actions/emission-details.provider';
// G-04 — casos de uso + puertos (la aplicación no importa infraestructura)
import { SHIPPING_USE_CASES } from './application/shipping.use-cases';
import { ListShipmentsUseCase } from './application/list-shipments.use-case';
import { QuoteOlvaUseCase } from './application/quote-shipment.use-case';
import { TrackShipmentUseCase } from './application/track-shipment.use-case';
import { ShalomProductsUseCase } from './application/shalom-products.use-case';
import { CourierDocumentUseCase } from './application/courier-document.use-case';
import { FraudHoldUseCase } from './application/fraud-hold.use-case';
import { SwitchCarrierUseCase } from './application/switch-carrier.use-case';
import { OlvaCatalogsUseCase } from './application/olva-catalogs.use-case';
import { UpdateShalomClaveUseCase } from './application/update-shalom-clave.use-case';
import { OlvaPrefillUseCase } from './application/olva-prefill.use-case';
import { OlvaExtensionUseCase } from './application/olva-extension.use-case';
import { DeliveryEvidenceUseCase } from './application/delivery-evidence.use-case';
import { CourierSessionUseCase } from './application/courier-session.use-case';
import { SHIPMENT_LIST_PORT, ROUTE_BOXFIT_PORT } from './application/ports/shipment-read.port';
import { SHIPPING_DATA_PORT } from './application/ports/shipping-data.port';
import {
  EVIDENCE_DATA_PORT,
  EVIDENCE_STORE_PORT,
  EvidenceStorePort,
} from './application/ports/evidence-data.port';
import { SHIPPING_SETTINGS_PORT } from './application/ports/shipping-settings.port';
import { SHIPPING_AUDIT_PORT } from './application/ports/shipping-audit.port';
import {
  OLVA_REGISTRY_PORT,
  SHALOM_PORTAL_PORT,
  SHALOM_CATALOG_PORT,
  OLVA_TRACKING_PORT,
  COURIER_DOCUMENT_HTTP_PORT,
  SHALOM_SESSION_PORT,
  COURIER_PROBE_PORT,
} from './application/ports/courier-clients.port';
// Adaptadores Prisma/infra de los puertos de la aplicación
import { PrismaShippingDataAdapter } from './infrastructure/prisma-shipping-data.adapter';
import { PrismaEvidenceDataAdapter } from './infrastructure/prisma-evidence-data.adapter';
import { ShippingSettingsAdapter } from './infrastructure/shipping-settings.adapter';
import {
  CourierDocumentHttpAdapter,
  CourierProbeAdapter,
} from './infrastructure/courier-http.adapters';
import {
  EVIDENCE_STORAGE,
  EvidenceStorage,
  LocalFsEvidenceStorage,
} from './infrastructure/evidence-storage';
import { DOCUMENT_STORAGE, DocumentStoragePort } from '../../shared/ports/document-storage.port';
import { DocumentStorageService } from '../../shared/infrastructure/document-storage.service';
// Fase 2 (T4) — dual-write de orders_journal → orders/order_shipments: el
// servicio vive en sales/application (dónde está su contrato) pero se provee
// AQUÍ porque ShippingModule es @Global y SalesModule lo importa (los dos
// módulos que contienen flow-actions/casos de uso con escritura de logística).
import {
  DUAL_WRITE_DB,
  DualWriteDb,
  DualWriteOrdersService,
} from '../sales/application/dual-write-orders.service';

@Global()
@Module({
  imports: [ConfigModule, AuthModule],
  controllers: [ShippingController, ShalomLoginProxyController, ShalomSessionCaptureController],
  providers: [
    PrismaService,
    // Fase 2 (T4) — espejo orders/order_shipments (el adaptador Prisma es el
    // propio cliente; la escritura del legado sigue siendo de cada flujo).
    {
      provide: DUAL_WRITE_DB,
      useFactory: (prisma: PrismaService): DualWriteDb => prisma as unknown as DualWriteDb,
      inject: [PrismaService],
    },
    DualWriteOrdersService,
    ShipmentMapperService,
    AuditLogWriter,
    {
      provide: ShalomHttpClient,
      useFactory: (configService: ConfigService) => new ShalomHttpClient(configService),
      inject: [ConfigService],
    },
    {
      provide: SHIPPING_PORT,
      useFactory: (httpClient: ShalomHttpClient) => new ShalomShippingAdapter(httpClient),
      inject: [ShalomHttpClient],
    },
    {
      provide: OlvaRegistryClient,
      useFactory: (configService: ConfigService) => new OlvaRegistryClient(configService),
      inject: [ConfigService],
    },
    {
      provide: OLVA_SHIPPING_PORT,
      useFactory: (
        configService: ConfigService,
        registry: OlvaRegistryClient,
        documentStorage: DocumentStoragePort,
      ) => new OlvaShippingAdapter(configService, undefined, registry, documentStorage),
      inject: [ConfigService, OlvaRegistryClient, DOCUMENT_STORAGE],
    },
    // Subpuertos de emisión usados por los flujos de guía (mismas instancias)
    { provide: 'OLVA_EMISSION_PORT', useExisting: OLVA_SHIPPING_PORT },
    { provide: 'SHALOM_EMISSION_PORT', useExisting: SHIPPING_PORT },
    {
      provide: EMISSION_DETAILS_PROVIDER,
      useClass: ShopifyEmissionDetailsProvider,
    },
    // T23 — destino REAL por pedido para el listado: mismo proveedor Shopify
    // (alias del token) para que emisión y listado hablen con la misma fuente.
    {
      provide: ORDER_DESTINATION_SOURCE,
      useExisting: EMISSION_DETAILS_PROVIDER,
    },
    // Consultas de LECTURA al portal Shalom (catálogo de productos y lista de
    // tracking en tránsito) — la sesión nunca sale del servidor.
    ShalomPortalQueryService,
    // T26 — bulto por envío + advertencia de ruta (catálogo/restricciones con caché)
    ShalomPackageFitService,
    EmitGuideFlowAction,
    RegisterGuideFlowAction,
    // Importación manual de la sesión Shalom (debe ir después del cliente:
    // su onModuleInit re-aplica la última cookie importada)
    ShalomSessionService,
    // T18 — ventana embebida de inicio de sesión de Shalom (proxy): pagina,
    // envío con galleta por intento y activos con lista blanca SSRF
    ShalomLoginProxyService,
    // T18c — captura AUTOMÁTICA de la sesión con Playwright (script en
    // apps/web/scripts; lanza el script, guarda vía ShalomSessionService)
    ShalomSessionCaptureService,
    // --- Puertos de la aplicación (G-03) → implementaciones reales --------
    { provide: SHIPMENT_LIST_PORT, useExisting: ShipmentMapperService },
    { provide: ROUTE_BOXFIT_PORT, useExisting: ShalomPackageFitService },
    { provide: SHALOM_PORTAL_PORT, useExisting: ShalomPortalQueryService },
    { provide: SHALOM_CATALOG_PORT, useExisting: SHIPPING_PORT },
    { provide: OLVA_TRACKING_PORT, useExisting: OLVA_SHIPPING_PORT },
    { provide: OLVA_REGISTRY_PORT, useExisting: OlvaRegistryClient },
    { provide: SHALOM_SESSION_PORT, useExisting: ShalomSessionService },
    { provide: SHIPPING_AUDIT_PORT, useExisting: AuditLogWriter },
    { provide: SHIPPING_DATA_PORT, useClass: PrismaShippingDataAdapter },
    { provide: EVIDENCE_DATA_PORT, useClass: PrismaEvidenceDataAdapter },
    { provide: SHIPPING_SETTINGS_PORT, useClass: ShippingSettingsAdapter },
    { provide: COURIER_DOCUMENT_HTTP_PORT, useClass: CourierDocumentHttpAdapter },
    { provide: COURIER_PROBE_PORT, useClass: CourierProbeAdapter },
    {
      // El almacenamiento de evidencia es opcional (fuera de Docker → FS local).
      provide: EVIDENCE_STORE_PORT,
      useFactory: (storage?: EvidenceStorePort): EvidenceStorePort =>
        storage ?? new LocalFsEvidenceStorage(),
      inject: [{ token: EVIDENCE_STORAGE, optional: true }],
    },
    {
      // Fase 1 (DB-02): rótulos/guías PDF en filesystem configurable
      // (SHIPPING_DOCS_DIR, default ./data/shipping-docs); en Postgres solo
      // entra la referencia `shipping-docs/{storageKey}` + sha256.
      provide: DOCUMENT_STORAGE,
      useFactory: (): DocumentStoragePort => new DocumentStorageService(),
    },
    // --- Casos de uso por grupo cohesivo de rutas (G-04) -----------------
    ListShipmentsUseCase,
    QuoteOlvaUseCase,
    TrackShipmentUseCase,
    ShalomProductsUseCase,
    CourierDocumentUseCase,
    FraudHoldUseCase,
    SwitchCarrierUseCase,
    OlvaCatalogsUseCase,
    UpdateShalomClaveUseCase,
    OlvaPrefillUseCase,
    OlvaExtensionUseCase,
    DeliveryEvidenceUseCase,
    CourierSessionUseCase,
    {
      provide: SHIPPING_USE_CASES,
      useFactory: (
        listShipments: ListShipmentsUseCase,
        quoteOlva: QuoteOlvaUseCase,
        trackShipment: TrackShipmentUseCase,
        shalomProducts: ShalomProductsUseCase,
        courierDocument: CourierDocumentUseCase,
        fraudHold: FraudHoldUseCase,
        switchCarrier: SwitchCarrierUseCase,
        olvaCatalogs: OlvaCatalogsUseCase,
        updateShalomClave: UpdateShalomClaveUseCase,
        olvaPrefill: OlvaPrefillUseCase,
        olvaExtension: OlvaExtensionUseCase,
        deliveryEvidence: DeliveryEvidenceUseCase,
        courierSession: CourierSessionUseCase,
      ) => ({
        listShipments,
        quoteOlva,
        trackShipment,
        shalomProducts,
        courierDocument,
        fraudHold,
        switchCarrier,
        olvaCatalogs,
        updateShalomClave,
        olvaPrefill,
        olvaExtension,
        deliveryEvidence,
        courierSession,
      }),
      inject: [
        ListShipmentsUseCase,
        QuoteOlvaUseCase,
        TrackShipmentUseCase,
        ShalomProductsUseCase,
        CourierDocumentUseCase,
        FraudHoldUseCase,
        SwitchCarrierUseCase,
        OlvaCatalogsUseCase,
        UpdateShalomClaveUseCase,
        OlvaPrefillUseCase,
        OlvaExtensionUseCase,
        DeliveryEvidenceUseCase,
        CourierSessionUseCase,
      ],
    },
  ],
  exports: [
    SHIPPING_PORT,
    OLVA_SHIPPING_PORT,
    ShalomHttpClient,
    OlvaRegistryClient,
    ShipmentMapperService,
    EmitGuideFlowAction,
    RegisterGuideFlowAction,
    // Fase 2 (T4) — dual-write visible para SalesModule (flow-actions T15 +
    // casos de uso de ingesta) sin romper la dirección de dependencias.
    DUAL_WRITE_DB,
    DualWriteOrdersService,
    // §7.8 — fuente REAL de destino/dirección/teléfono de Shopify: también la
    // usa la emisión de documentos (dynamicAttributes) en el módulo de ventas.
    ORDER_DESTINATION_SOURCE,
  ],
})
export class ShippingModule {}
