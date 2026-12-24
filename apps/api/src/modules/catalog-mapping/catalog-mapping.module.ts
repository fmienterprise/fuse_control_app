import { Module } from '@nestjs/common';
import { CatalogMappingController } from './infrastructure/catalog-mapping.controller';
import { PrismaVariantMappingRepository } from './infrastructure/prisma-variant-mapping.repository';
import { BsaleCatalogDiscoveryService } from './infrastructure/bsale-catalog-discovery.service';
import { ShopifyCatalogDiscoveryService } from './infrastructure/shopify-catalog-discovery.service';
import { ListMappingsUseCase } from './application/list-mappings.use-case';
import { GetMappingReportUseCase } from './application/get-mapping-report.use-case';
import { SyncCatalogUseCase } from './application/sync-catalog.use-case';
import {
  VARIANT_MAPPING_REPOSITORY_PORT,
} from './application/ports/variant-mapping.port';
import {
  BSALE_CATALOG_DISCOVERY_PORT,
  SHOPIFY_CATALOG_DISCOVERY_PORT,
} from './application/ports/catalog-discovery.port';
import { PrismaService } from '../../shared/infrastructure/prisma.service';
import { AuthModule } from '../auth/auth.module';

/**
 * Homologación de SKUs: los casos de uso consumen los puertos de
 * `application/ports/` y la infraestructura aporta los adaptadores (Prisma y
 * los servicios de descubrimiento de catálogo).
 */
@Module({
  imports: [AuthModule],
  controllers: [CatalogMappingController],
  providers: [
    PrismaService,
    BsaleCatalogDiscoveryService,
    ShopifyCatalogDiscoveryService,
    {
      provide: VARIANT_MAPPING_REPOSITORY_PORT,
      useClass: PrismaVariantMappingRepository,
    },
    {
      provide: SHOPIFY_CATALOG_DISCOVERY_PORT,
      useExisting: ShopifyCatalogDiscoveryService,
    },
    {
      provide: BSALE_CATALOG_DISCOVERY_PORT,
      useExisting: BsaleCatalogDiscoveryService,
    },
    ListMappingsUseCase,
    GetMappingReportUseCase,
    SyncCatalogUseCase,
  ],
  exports: [BsaleCatalogDiscoveryService, ShopifyCatalogDiscoveryService],
})
export class CatalogMappingModule {}
