import { CourierSessionUseCase } from './courier-session.use-case';
import { CourierDocumentUseCase } from './courier-document.use-case';
import { DeliveryEvidenceUseCase } from './delivery-evidence.use-case';
import { FraudHoldUseCase } from './fraud-hold.use-case';
import { ListShipmentsUseCase } from './list-shipments.use-case';
import { OlvaCatalogsUseCase } from './olva-catalogs.use-case';
import { OlvaExtensionUseCase } from './olva-extension.use-case';
import { OlvaPrefillUseCase } from './olva-prefill.use-case';
import { QuoteOlvaUseCase } from './quote-shipment.use-case';
import { ShalomProductsUseCase } from './shalom-products.use-case';
import { SwitchCarrierUseCase } from './switch-carrier.use-case';
import { TrackShipmentUseCase } from './track-shipment.use-case';
import { UpdateShalomClaveUseCase } from './update-shalom-clave.use-case';

/** Token del conjunto de casos de uso que consume el controlador delgado. */
export const SHIPPING_USE_CASES = Symbol('SHIPPING_USE_CASES');

/**
 * Casos de uso por grupo cohesivo de rutas (G-04): el controlador solo
 * resuelve guards/roles/parámetros y delega aquí; el SQL vive detrás de los
 * puertos de datos (adaptadores Prisma en infraestructura).
 */
export interface ShippingUseCases {
  listShipments: ListShipmentsUseCase;
  quoteOlva: QuoteOlvaUseCase;
  trackShipment: TrackShipmentUseCase;
  shalomProducts: ShalomProductsUseCase;
  courierDocument: CourierDocumentUseCase;
  fraudHold: FraudHoldUseCase;
  switchCarrier: SwitchCarrierUseCase;
  olvaCatalogs: OlvaCatalogsUseCase;
  updateShalomClave: UpdateShalomClaveUseCase;
  olvaPrefill: OlvaPrefillUseCase;
  olvaExtension: OlvaExtensionUseCase;
  deliveryEvidence: DeliveryEvidenceUseCase;
  courierSession: CourierSessionUseCase;
}
