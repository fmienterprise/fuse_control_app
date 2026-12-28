import { Inject, Injectable } from '@nestjs/common';
import type {
  DeliveryPoint,
  DeliveryPointsCatalog,
} from '../delivery-points.catalog';
import {
  DeliveryCourier,
  normalizeCourierParam,
} from '../domain/courier-param';

/**
 * Puerto de lectura del catálogo: la infraestructura lo implementa y el
 * caso de uso solo conoce esta interfaz (G-03: la aplicación no importa
 * infraestructura ni ORM).
 */
export interface DeliveryPointsCatalogPort {
  load(): DeliveryPointsCatalog;
}

export const DELIVERY_POINTS_CATALOG_PORT = Symbol(
  'DeliveryPointsCatalogPort',
);

/** Payload JSON público de `GET v1/public/delivery-points` (contrato sin cambios). */
export interface ListDeliveryPointsResponse {
  catalog_version: string;
  courier: DeliveryCourier | null;
  counts: DeliveryPointsCatalog['counts'];
  points: DeliveryPoint[];
}

/**
 * P1 — Caso de uso del catálogo público (solo lectura) de puntos de entrega
 * Olva/Shalom. Valida y normaliza el parámetro `courier` con la regla de
 * dominio, carga el catálogo por el puerto y arma el payload: con `courier`
 * filtra ese courier; sin parámetro devuelve ambos en `points` (con su campo
 * `courier`), Shalom primero.
 */
@Injectable()
export class ListDeliveryPointsUseCase {
  constructor(
    @Inject(DELIVERY_POINTS_CATALOG_PORT)
    private readonly catalogPort: DeliveryPointsCatalogPort,
  ) {}

  execute(courierParam: unknown): ListDeliveryPointsResponse {
    // La validación va antes de leer el catálogo: un courier inválido es 400
    // aunque el catálogo no esté disponible.
    const wanted = normalizeCourierParam(courierParam);
    const catalog = this.catalogPort.load();
    const points = wanted
      ? catalog[wanted]
      : [...catalog.shalom, ...catalog.olva];

    return {
      catalog_version: catalog.catalogVersion,
      courier: wanted || null,
      counts: catalog.counts,
      points,
    };
  }
}
