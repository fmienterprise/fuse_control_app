import type { ShalomPackage } from '../../../../shared/adapters/shalom/shalom-shipping.adapter';
import type {
  ShalomRouteBoxFitDto,
  ShalomRouteBoxFitInput,
} from '../../domain/shalom-route-boxfit';

export const SHIPMENT_LIST_PORT = Symbol('SHIPMENT_LIST_PORT');
export const ROUTE_BOXFIT_PORT = Symbol('ROUTE_BOXFIT_PORT');

/** Listado de envíos (fuente única: ShipmentMapperService). */
export interface ShipmentListPort {
  listShipments(orderNumber?: string): Promise<{ total: number; items: any[] }>;
}

/** Bulto por envío + advertencia de ruta (T26). */
export interface RouteBoxFitPort {
  snapshot(): Promise<{ products: any[]; restrictions: Record<string, any> | null }>;
  defaultPackage(): ShalomPackage;
  tierLabel(quoteBulto?: string | null): string | null;
}

export type { ShalomRouteBoxFitDto, ShalomRouteBoxFitInput };
