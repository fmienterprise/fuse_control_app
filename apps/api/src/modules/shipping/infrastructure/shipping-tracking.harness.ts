import { ShippingController, OlvaTrackingPort } from './shipping.controller';
import { TrackShipmentUseCase } from '../application/track-shipment.use-case';
import { UpdateShalomClaveUseCase } from '../application/update-shalom-clave.use-case';
import { ListShipmentsUseCase } from '../application/list-shipments.use-case';
import { OlvaExtensionUseCase } from '../application/olva-extension.use-case';
import { PrismaShippingDataAdapter } from './prisma-shipping-data.adapter';

/**
 * Arnés compartido de los specs de seguimiento (T19/T26/S33/S35 y T29):
 * construye el controlador delgado con los casos de uso reales sobre los
 * mismos dobles de Prisma/puertos que usaban los specs originales.
 */
export const TEST_SETTINGS = {
  shalomProductId: () => null as string | null,
  shalomOriginAgencyId: () => 532,
  senderDocument: () => null as string | null,
  senderPhone: () => null as string | null,
  shopifyConfigured: () => false,
};

/** Controlador de tracking a partir de la fila devuelta por $queryRaw. */
export function makeTrackingController(
  row: Record<string, unknown> | null,
  port: OlvaTrackingPort,
  portal?: any,
): { controller: ShippingController; prisma: any } {
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue(row ? [row] : []),
  };
  return {
    controller: makeTrackingControllerWithPrisma(prisma, port, portal),
    prisma,
  };
}

/** Controlador de tracking sobre un doble de Prisma ya construido. */
export function makeTrackingControllerWithPrisma(
  prisma: any,
  port: OlvaTrackingPort,
  portal?: any,
): ShippingController {
  const shalomPortal = portal ?? { fetchInTransitTracking: jest.fn().mockResolvedValue(null) };
  return new ShippingController(
    {
      trackShipment: new TrackShipmentUseCase(
        new PrismaShippingDataAdapter(prisma),
        port,
        shalomPortal as any,
      ),
    } as any,
    {} as any,
    {} as any,
  );
}

/** Controlador para el flujo T29 de cambio de clave Shalom. */
export function makeClaveController(
  row: Record<string, unknown> | null,
  updatePickupCodeMock?: jest.Mock,
): {
  controller: ShippingController;
  prisma: any;
  shalomPort: any;
  audit: any;
} {
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue(row ? [row] : []),
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  const shalomPort = {
    getProductCatalog: jest.fn(),
    getAgencyRestrictions: jest.fn(),
    updatePickupCode: updatePickupCodeMock ?? jest.fn().mockResolvedValue(true),
  };
  const audit = { write: jest.fn().mockResolvedValue(undefined) };
  const controller = new ShippingController(
    {
      updateShalomClave: new UpdateShalomClaveUseCase(
        new PrismaShippingDataAdapter(prisma),
        shalomPort as any,
        TEST_SETTINGS as any,
        audit,
      ),
    } as any,
    {} as any,
    {} as any,
  );
  return { controller, prisma, shalomPort, audit };
}

/** Controlador para el listado con filtro (?orderNumber=) del S33. */
export function makeListShipmentsController(
  mapper: any,
  packageFit: any,
  prisma: any,
): ShippingController {
  return new ShippingController(
    {
      listShipments: new ListShipmentsUseCase(
        mapper as any,
        packageFit as any,
        new PrismaShippingDataAdapter(prisma),
        TEST_SETTINGS as any,
      ),
    } as any,
    {} as any,
    {} as any,
  );
}

/** Controlador para persistir el snapshot Olva desde la extensión (S35). */
export function makeOlvaSnapshotController(prisma: any, audit: any): ShippingController {
  return new ShippingController(
    {
      olvaExtension: new OlvaExtensionUseCase(new PrismaShippingDataAdapter(prisma), audit),
    } as any,
    {} as any,
    {} as any,
  );
}
