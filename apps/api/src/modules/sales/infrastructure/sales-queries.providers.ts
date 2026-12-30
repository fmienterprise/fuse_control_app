import { Provider } from '@nestjs/common';
import { SALES_DATA_PORT } from '../application/ports/sales-data.port';
import {
  SALES_SHIPPING_VARIANT_CONFIG_PORT,
  SalesShippingZone,
} from '../application/ports/sales-shipping-variant.port';
import { PrismaSalesQueriesAdapter } from './prisma-sales-queries.adapter';
import { SalesOrderLookupService } from '../application/use-cases/sales-queries/sales-order-lookup.service';
import { BsaleVoidGuardService } from '../application/use-cases/sales-queries/bsale-void-guard.service';
import { GetSalesOrdersUseCase } from '../application/use-cases/sales-queries/get-orders.query';
import { GetSalesReviewQueueUseCase } from '../application/use-cases/sales-queries/get-review-queue.query';
import { GetSalesReviewQueueCountUseCase } from '../application/use-cases/sales-queries/get-review-queue-count.query';
import { GetSalesOrderDetailUseCase } from '../application/use-cases/sales-queries/get-order-detail.query';
import { BsaleDocumentReadsUseCase } from '../application/use-cases/sales-queries/bsale-document-queries.use-case';
import { ResolveSalesReviewUseCase } from '../application/use-cases/sales-queries/resolve-review.use-case';
import { ReissueSalesOrderUseCase } from '../application/use-cases/sales-queries/reissue-after-void.use-case';
import { ConvertSalesOrderToShippingUseCase } from '../application/use-cases/sales-queries/convert-to-shipping.use-case';
import { ConvertSalesOrderToPickupUseCase } from '../application/use-cases/sales-queries/convert-to-pickup.use-case';
import { UpdateSalesCustomerAndEmitUseCase } from '../application/use-cases/sales-queries/update-customer-and-emit.use-case';
import { ChangeSalesCustomerDocumentUseCase } from '../application/use-cases/sales-queries/change-customer-document.use-case';
import { UpdateSalesCustomerUseCase } from '../application/use-cases/sales-queries/update-customer.use-case';

/**
 * G-03 — bindings de los puertos y casos de uso de las rutas de `sales`
 * (`sales-queries`). El módulo (`sales.module.ts`) los agrega a su arreglo
 * `providers` con `...SALES_QUERIES_PROVIDERS`: el adaptador de datos se
 * resuelve con el `PrismaService` YA registrado en el propio módulo, y la
 * variante de flete se resuelve por PETICIÓN (misma semántica de entorno
 * que el controlador original: la variable se lee en cada invocación).
 */
export const SALES_QUERIES_PROVIDERS: Provider[] = [
  { provide: SALES_DATA_PORT, useClass: PrismaSalesQueriesAdapter },
  {
    provide: SALES_SHIPPING_VARIANT_CONFIG_PORT,
    useFactory: () => ({
      resolveShippingVariantId(zone: SalesShippingZone): number {
        return zone === 'provincia'
          ? Number(process.env.BSALE_SHIPPING_VARIANT_PROV || 454)
          : Number(process.env.BSALE_SHIPPING_VARIANT_LIMA || 453);
      },
    }),
  },
  SalesOrderLookupService,
  BsaleVoidGuardService,
  GetSalesOrdersUseCase,
  GetSalesReviewQueueUseCase,
  GetSalesReviewQueueCountUseCase,
  GetSalesOrderDetailUseCase,
  BsaleDocumentReadsUseCase,
  ResolveSalesReviewUseCase,
  ReissueSalesOrderUseCase,
  ConvertSalesOrderToShippingUseCase,
  ConvertSalesOrderToPickupUseCase,
  UpdateSalesCustomerAndEmitUseCase,
  ChangeSalesCustomerDocumentUseCase,
  UpdateSalesCustomerUseCase,
];
