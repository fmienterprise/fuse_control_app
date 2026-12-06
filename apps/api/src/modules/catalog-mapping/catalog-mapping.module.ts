import { Module } from '@nestjs/common';
import { CatalogMappingController } from './infrastructure/catalog-mapping.controller';
import { BsaleCatalogDiscoveryService } from './infrastructure/bsale-catalog-discovery.service';
import { ShopifyCatalogDiscoveryService } from './infrastructure/shopify-catalog-discovery.service';
import { PrismaService } from '../../shared/infrastructure/prisma.service';
import { AuthModule } from '../auth/auth.module';

@Module({
  imports: [AuthModule],
  controllers: [CatalogMappingController],
  providers: [PrismaService, BsaleCatalogDiscoveryService, ShopifyCatalogDiscoveryService],
  exports: [BsaleCatalogDiscoveryService, ShopifyCatalogDiscoveryService],
})
export class CatalogMappingModule {}
