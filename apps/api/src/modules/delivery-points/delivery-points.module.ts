import { Module } from '@nestjs/common';
import { DeliveryPointsController } from './delivery-points.controller';

/**
 * P1 — Endpoint público del catálogo de puntos de entrega.
 * Sin guard de autenticación a propósito (solo lectura, datos públicos de
 * agencias); el catálogo se lee de los JSON del repo vía
 * `delivery-points.catalog.ts` (caché en proceso).
 */
@Module({
  controllers: [DeliveryPointsController],
})
export class DeliveryPointsModule {}
