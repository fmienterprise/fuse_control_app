import { Module, Controller, Get } from '@nestjs/common';
import { AuthModule } from './modules/auth/auth.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { CatalogMappingModule } from './modules/catalog-mapping/catalog-mapping.module';
import { SalesModule } from './modules/sales/sales.module';
import { PromotionsModule } from './modules/promotions/promotions.module';
import { ShippingModule } from './modules/shipping/shipping.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { SettingsModule } from './modules/settings/settings.module';
import { DeliveryPointsModule } from './modules/delivery-points/delivery-points.module';
import { ScheduleModule } from '@nestjs/schedule';

@Controller('health')
export class HealthController {
  @Get()
  health() {
    return { status: 'ok' };
  }
}

@Module({
  imports: [
    ScheduleModule.forRoot(),
    AuthModule,
    InventoryModule,
    CatalogMappingModule,
    SalesModule,
    PromotionsModule,
    ShippingModule,
    AnalyticsModule,
    SettingsModule,
    DeliveryPointsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
