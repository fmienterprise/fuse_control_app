import { Module } from '@nestjs/common';
import { DeliveryPointsController } from './delivery-points.controller';
import {
  DELIVERY_POINTS_CATALOG_PORT,
  ListDeliveryPointsUseCase,
} from './application/list-delivery-points.use-case';
import { loadDeliveryPointsCatalog } from './delivery-points.catalog';

/**
 * P1 — Endpoint público del catálogo de puntos de entrega.
 * Sin guard de autenticación a propósito (solo lectura, datos públicos de
 * agencias); el catálogo se lee de los JSON del repo vía
 * `delivery-points.catalog.ts` (caché en proceso) a través del puerto
 * `DELIVERY_POINTS_CATALOG_PORT` que consume el caso de uso.
 */
@Module({
  controllers: [DeliveryPointsController],
  providers: [
    ListDeliveryPointsUseCase,
    {
      provide: DELIVERY_POINTS_CATALOG_PORT,
      useFactory: () => ({ load: loadDeliveryPointsCatalog }),
    },
  ],
})
export class DeliveryPointsModule {}
