import {
  BadRequestException,
  Controller,
  Get,
  Query,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import {
  DeliveryCourier,
  loadDeliveryPointsCatalog,
} from './delivery-points.catalog';

/**
 * P1 — Catálogo público (solo lectura, sin autenticación) de puntos de
 * entrega Olva/Shalom para que el tema Shopify dibuje el mapa y el buscador
 * de la pantalla intermedia. Sin cotización ni tarifas: solo puntos.
 *
 * `GET /api/v1/public/delivery-points?courier=shalom|olva`
 * Sin `courier` devuelve ambos couriers en `points` (con su campo `courier`).
 */
@Controller('v1/public/delivery-points')
export class DeliveryPointsController {
  @Get()
  list(@Query('courier') courier: string | undefined, @Res() res: Response) {
    const normalized = String(courier ?? '')
      .trim()
      .toLowerCase();
    if (normalized && normalized !== 'shalom' && normalized !== 'olva') {
      throw new BadRequestException(
        `Parámetro courier inválido: "${courier}". Valores aceptados: shalom, olva.`,
      );
    }

    const catalog = loadDeliveryPointsCatalog();
    const wanted = normalized as DeliveryCourier | '';
    const points = wanted
      ? catalog[wanted]
      : [...catalog.shalom, ...catalog.olva];

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.json({
      catalog_version: catalog.catalogVersion,
      courier: wanted || null,
      counts: catalog.counts,
      points,
    });
  }
}
