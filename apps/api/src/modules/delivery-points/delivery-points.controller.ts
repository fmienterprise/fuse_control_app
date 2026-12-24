import {
  BadRequestException,
  Controller,
  Get,
  Query,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import {
  ListDeliveryPointsResponse,
  ListDeliveryPointsUseCase,
} from './application/list-delivery-points.use-case';
import { InvalidCourierParamError } from './domain/courier-param';

/**
 * P1 — Catálogo público (solo lectura, sin autenticación) de puntos de
 * entrega Olva/Shalom para que el tema Shopify dibuje el mapa y el buscador
 * de la pantalla intermedia. Sin cotización ni tarifas: solo puntos.
 *
 * `GET /api/v1/public/delivery-points?courier=shalom|olva`
 * Sin `courier` devuelve ambos couriers en `points` (con su campo `courier`).
 *
 * Controlador delgado (G-04): resuelve el parámetro, delega en el caso de
 * uso y traduce el error de dominio a HTTP 400 con el mensaje exacto del
 * contrato público.
 */
@Controller('v1/public/delivery-points')
export class DeliveryPointsController {
  constructor(
    private readonly listDeliveryPoints: ListDeliveryPointsUseCase,
  ) {}

  @Get()
  list(@Query('courier') courier: string | undefined, @Res() res: Response) {
    let payload: ListDeliveryPointsResponse;
    try {
      payload = this.listDeliveryPoints.execute(courier);
    } catch (error) {
      if (error instanceof InvalidCourierParamError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.json(payload);
  }
}
