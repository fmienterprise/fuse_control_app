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

@Global()
@Module({
  imports: [ConfigModule, AuthModule],
  controllers: [ShippingController, ShalomLoginProxyController, ShalomSessionCaptureController],
  providers: [
    PrismaService,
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
      useFactory: (configService: ConfigService, registry: OlvaRegistryClient) =>
        new OlvaShippingAdapter(configService, undefined, registry),
      inject: [ConfigService, OlvaRegistryClient],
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
  ],
  exports: [
    SHIPPING_PORT,
    OLVA_SHIPPING_PORT,
    ShalomHttpClient,
    OlvaRegistryClient,
    ShipmentMapperService,
    EmitGuideFlowAction,
    RegisterGuideFlowAction,
    // §7.8 — fuente REAL de destino/dirección/teléfono de Shopify: también la
    // usa la emisión de documentos (dynamicAttributes) en el módulo de ventas.
    ORDER_DESTINATION_SOURCE,
  ],
})
export class ShippingModule {}
