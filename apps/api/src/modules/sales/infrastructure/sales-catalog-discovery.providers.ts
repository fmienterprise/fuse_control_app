import { Provider } from '@nestjs/common';
import { SALES_CATALOG_DISCOVERY_PORT } from '../application/ports/catalog-discovery.port';
import { BsaleCatalogDiscoveryService } from '../../catalog-mapping/infrastructure/bsale-catalog-discovery.service';

/**
 * G-03 — la emisión se inyecta por PUERTO: el token resuelve al servicio
 * real de `catalog-mapping` (ya exportado por CatalogMappingModule, que
 * sales.module importa). `useExisting` reutiliza MISMA instancia — sin
 * adaptador nuevo, sin segundo estado de TTL/throttle del catálogo.
 */
export const salesCatalogDiscoveryProviders: Provider[] = [
  {
    provide: SALES_CATALOG_DISCOVERY_PORT,
    useExisting: BsaleCatalogDiscoveryService,
  },
];
