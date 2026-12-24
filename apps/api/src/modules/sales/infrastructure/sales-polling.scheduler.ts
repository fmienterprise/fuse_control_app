import { Injectable, Logger, Optional } from '@nestjs/common';
import { resolveCustomerDocumentFromShopify } from '@fuse/shared-types';
import { Cron } from '@nestjs/schedule';
import { IngestPaidOrderUseCase } from '../application/use-cases/ingest-paid-order.use-case';
import { DualWriteOrdersService } from '../application/dual-write-orders.service';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import { DefaultShopifyGraphqlClient } from '../../../shared/adapters/shopify/shopify-oauth-graphql.client';
import {
  mapDiscountUpdates,
  sumGraphqlDiscountAllocations,
} from '../domain/discount-allocations';
import { resolveCustomerDeliveryChoice } from '../domain/customer-delivery-choice';

@Injectable()
export class SalesPollingScheduler {
  private readonly logger = new Logger(SalesPollingScheduler.name);
  private readonly shopifyClient = new DefaultShopifyGraphqlClient({
    apiVersion: '2026-10',
  });
  private isPolling = false;
  private backfillDone = false;
  private discountBackfillDone = false;

  constructor(
    private readonly ingestUseCase: IngestPaidOrderUseCase,
    private readonly prisma: PrismaService,
    /** Fase 2 (T4) — espejo orders/order_shipments (opcional: tests legados sin él). */
    @Optional() private readonly dualWrite?: DualWriteOrdersService,
  ) {}

  // Consulta automática periódica cada 60 segundos
  @Cron('*/60 * * * * *')
  async handleCron() {
    await this.pollRecentOrders();
  }

  private async resolveShopifyToken(shop?: string): Promise<string | null> {
    if (!shop) return null;
    return this.shopifyClient.tryGetAccessToken({
      shop,
      allowAdminToken: false,
      onOAuthHttpError: (status) =>
        this.logger.error(`[SALES POLLER] Fallo de autenticación OAuth Shopify: ${status}`),
      onError: (err) =>
        this.logger.error(`[SALES POLLER] Error obteniendo token: ${err.message}`),
    });
  }

  /**
   * Atributos de carrito (`note_attributes`: delivery_mode, courier,
   * instagram_user…) vía REST Admin. La GraphQL 2026-10 eliminó
   * `Order.noteAttributes`: con ese campo la query del ciclo devolvía
   * `errors` y cero órdenes en silencio (ninguna orden Shopify se ingesta
   * desde el deploy que lo introdujo; verificado en vivo 2026-12-15).
   * Solo se llama para órdenes que van a ingerirse.
   */
  private async fetchNoteAttributes(
    shop: string,
    token: string,
    numericOrderId: string,
  ): Promise<Array<{ name: string; value: string }> | null> {
    try {
      const res = await fetch(
        `https://${shop}/admin/api/2026-10/orders/${numericOrderId}.json`,
        { headers: { 'X-Shopify-Access-Token': token } },
      );
      if (!res.ok) return null;
      const body: any = await res.json();
      const attrs = Array.isArray(body?.order?.note_attributes)
        ? body.order.note_attributes
        : [];
      const mapped = attrs
        .map((a: any) => ({
          name: String(a?.name ?? '').trim(),
          value: String(a?.value ?? ''),
        }))
        .filter((a: { name: string }) => a.name.length > 0);
      return mapped.length > 0 ? mapped : null;
    } catch {
      return null;
    }
  }

  // Polling de órdenes pagadas recientes
  async pollRecentOrders(): Promise<{ totalFetched: number; newOrdersIngested: number }> {
    if (this.isPolling) {
      return { totalFetched: 0, newOrdersIngested: 0 };
    }

    this.isPolling = true;
    const shop = process.env.SHOPIFY_SHOP_DOMAIN;
    let newOrdersIngested = 0;
    let totalFetched = 0;

    try {
      const token = await this.resolveShopifyToken(shop);
      if (!token || !shop) {
        return { totalFetched: 0, newOrdersIngested: 0 };
      }

      const query = `
        query GetRecentPaidOrders {
          orders(first: 20, reverse: true) {
            nodes {
              id
              name
              createdAt
              note
              displayFinancialStatus
              cancelledAt
              closedAt
              totalPriceSet {
                shopMoney {
                  amount
                }
              }
              shippingAddress {
                firstName
                lastName
                company
                address1
                address2
                city
                province
              }
              billingAddress {
                firstName
                lastName
                company
              }
              shippingLine {
                title
                code
                carrierIdentifier
                deliveryCategory
                originalPriceSet {
                  shopMoney {
                    amount
                  }
                }
              }
              fulfillmentOrders(first: 1) {
                nodes {
                  deliveryMethod {
                    methodType
                    presentedName
                  }
                }
              }
              lineItems(first: 10) {
                nodes {
                  id
                  name
                  quantity
                  variant {
                    id
                    sku
                  }
                  originalUnitPriceSet {
                    shopMoney {
                      amount
                    }
                  }
                  discountAllocations {
                    allocatedAmount {
                      amount
                    }
                  }
                  image {
                    url
                  }
                }
              }
            }
          }
        }
      `;

      const gqlRes = await this.shopifyClient.requestGraphql(query, undefined, {
        shop,
        token,
        apiVersion: '2026-10',
      });

      if (!gqlRes.ok) {
        return { totalFetched: 0, newOrdersIngested: 0 };
      }

      const data = gqlRes.body;
      const orders = data.data?.orders?.nodes || [];
      totalFetched = orders.length;

      for (const order of orders) {
        // Solo órdenes pagadas, no canceladas y NO archivadas (closedAt).
        // Sin el filtro de archivadas, una orden archivada se reingresaba
        // en FUSE aunque se hubiera borrado manualmente.
        if (
          order.displayFinancialStatus !== 'PAID' ||
          order.cancelledAt !== null ||
          order.closedAt != null
        ) {
          continue;
        }

        const rawNumericId = order.id.replace('gid://shopify/Order/', '');

        // Método de entrega real del fulfillment order (card «Retiro» del
        // checkout): PICK_UP = retiro en sucursal. Es la señal autoritativa;
        // el título/código de la línea puede ser solo la dirección.
        const deliveryMethodType =
          order.fulfillmentOrders?.nodes?.[0]?.deliveryMethod?.methodType ?? null;
        const isPickupMethod =
          deliveryMethodType === 'PICK_UP' || deliveryMethodType === 'PICKUP';

        // Revisar si ya existe en la base de datos
        const existing = await this.prisma.orderJournal.findUnique({
          where: { shopifyOrderId: rawNumericId },
        });

        // P2/P3: la elección del cliente (atributos > Address2) define la
        // modalidad objetivo; la señal PICK_UP también corrige a recojo.
        const choiceResolution = resolveCustomerDeliveryChoice({
          noteAttributes: order.noteAttributes,
          address2: order.shippingAddress?.address2 ?? null,
        });
        const targetDocumentTypeId = choiceResolution.choice
          ? choiceResolution.choice.deliveryMode === 'store_pickup'
            ? 49
            : 50
          : isPickupMethod
            ? 49
            : null;

        // Ya registrada: se salta, SALVO que la modalidad objetivo difiera de
        // la fila y esta siga sin emitir; en ese caso pasa por la ingesta para
        // corregirla (la corrección misma también se guarda en el caso de uso).
        const needsModalityCorrection =
          existing != null &&
          targetDocumentTypeId !== null &&
          Number(existing.documentTypeId) !== targetDocumentTypeId &&
          existing.bsaleDocumentId == null &&
          !existing.bsaleSerialNumber;
        if (existing && !needsModalityCorrection) {
          continue;
        }

        // Atributos de carrito (P2/P3/IG + customer_document_type/number): se piden
        // por REST antes de resolver documento cuando la orden va a ingerirse.
        let noteAttributes = (order as any).noteAttributes ?? null;
        if (!noteAttributes && (!existing || needsModalityCorrection)) {
          noteAttributes = await this.fetchNoteAttributes(shop, token, rawNumericId);
        }

        // Resolver documento desde note_attributes con respaldo en company
        const company =
          order.shippingAddress?.company || order.billingAddress?.company || '';
        const resolvedDoc = resolveCustomerDocumentFromShopify({
          noteAttributes,
          company,
        });
        const customerDniRuc = resolvedDoc.documentNumber ?? '';

        const customerName = [
          order.shippingAddress?.firstName || order.billingAddress?.firstName,
          order.shippingAddress?.lastName || order.billingAddress?.lastName,
        ]
          .filter(Boolean)
          .join(' ');

        const shippingTitle = order.shippingLine?.title || 'ENVIO LIMA';
        const shippingPrice = order.shippingLine?.originalPriceSet?.shopMoney?.amount || '0.00';

        const lineItems = (order.lineItems?.nodes || []).map((li: any) => ({
          shopifyVariantId: li.variant?.id ? li.variant.id.replace('gid://shopify/ProductVariant/', '') : '',
          bsaleVariantId: 0,
          quantity: li.quantity,
          unitPricePen: li.originalUnitPriceSet?.shopMoney?.amount || '0.00',
          discountPen: sumGraphqlDiscountAllocations(li).toFixed(2),
          // Imagen real del producto (GraphQL image.url de la línea/variante)
          imageUrl: li.image?.url || null,
        }));

        const result = await this.ingestUseCase.execute({
          shopifyOrderId: rawNumericId,
          orderNumber: order.name,
          financialStatus: 'paid',
          customerDocumentType: resolvedDoc.documentType,
          customerDocumentNumber: resolvedDoc.documentNumber,
          cancelledAt: null,
          closedAt: order.closedAt ?? null,
          totalPricePen: order.totalPriceSet?.shopMoney?.amount || '0.00',
          customerDniRuc,
          customerName: customerName || 'CLIENTE FUSE',
          shippingTitle,
          shippingCode:
            [order.shippingLine?.code, order.shippingLine?.carrierIdentifier]
              .filter(Boolean)
              .join(' ') || null,
          deliveryMethodType,
          noteAttributes,
          customerAddress2: order.shippingAddress?.address2 ?? null,
          customerDistrict: order.shippingAddress?.city ?? null,
          customerProvince: order.shippingAddress?.province ?? null,
          shippingPricePen: shippingPrice,
          // Fecha de compra real de Shopify (campo createdAt del GraphQL)
          shopifyCreatedAt: order.createdAt || null,
          shopifyNote: order.note || null,
          lineItems,
        });

        if (result.success && !result.isDuplicate) {
          newOrdersIngested++;
          this.logger.log(
            `[SALES POLLER] ✓ Nueva orden detectada e importada en vivo: ${order.name} (S/ ${order.totalPriceSet?.shopMoney?.amount}, Cliente: ${customerName}, DNI: ${customerDniRuc || 'sin DNI'})`,
          );
        }
      }

      // Backfill S1: completar datos legacy de Shopify en un solo pase por proceso
      // (fecha de compra real + imagen de línea). Lo nuevo ya trae ambos al ingerirse;
      // las filas #SIM/inyectadas por scripts no tienen contraparte en Shopify y
      // conservan sus valores nulos. Nunca se crea un segundo ciclo: todo comparte
      // el guard backfillDone.
      try {
        if (!this.backfillDone) {
          const missing = await this.prisma.orderJournal.count({
            where: { shopifyCreatedAt: null },
          });
          const missingImages = await this.prisma.orderLine.count({
            where: { imageUrl: null },
          });
          // Consultas GraphQL acotadas por ventana de fechas (sin depender de pageInfo)
          const windows = [
            'created_at:<2026-11-11',
            'created_at:>=2026-11-11 AND created_at:<2026-11-16',
            'created_at:>=2026-11-16',
          ];

          if (missing > 0) {
            let pages = 0;
            let filled = 0;
            for (const w of windows) {
              const backfillRes = await this.shopifyClient.requestGraphql(
                `{ orders(first: 100, query: "${w}") { nodes { id createdAt } } }`,
                undefined,
                { shop, token, apiVersion: '2026-10' },
              );
              if (!backfillRes.ok) {
                this.logger.warn(
                  `[SALES POLLER] Backfill GraphQL HTTP ${backfillRes.status} en ventana «${w}»`,
                );
                continue;
              }
              const bd = backfillRes.body;
              if (bd.errors) {
                this.logger.warn(
                  `[SALES POLLER] Backfill GraphQL errors en «${w}»: ${JSON.stringify(bd.errors).slice(0, 200)}`,
                );
                continue;
              }
              const backfillNodes = bd.data?.orders?.nodes || [];
              for (const bo of backfillNodes) {
                const backfillId = String(bo.id).replace('gid://shopify/Order/', '');
                const r = await this.prisma.orderJournal.updateMany({
                  where: { shopifyOrderId: backfillId, shopifyCreatedAt: null },
                  data: { shopifyCreatedAt: new Date(bo.createdAt) },
                });
                filled += r.count;
                if (r.count > 0) {
                  // Fase 2 (T4) — dual-write: shopifyCreatedAt → orders.source_created_at.
                  const legacy = await this.prisma.orderJournal.findUnique({
                    where: { shopifyOrderId: backfillId },
                    select: { id: true },
                  });
                  if (legacy?.id) await this.dualWrite?.syncOrder(legacy.id);
                }
              }
              pages++;
            }
            if (filled > 0) {
              this.logger.log(
                `[SALES POLLER] ✓ Backfill shopifyCreatedAt: ${filled} registros legacy completados`,
              );
            } else {
              this.logger.log(
                `[SALES POLLER] Backfill shopifyCreatedAt: 0 completados (${pages} páginas consultadas, ${missing} pendientes)`,
              );
            }
          }

          // Backfill S1b: imagen real del producto por línea (image { url } de cada
          // lineItem). Se cruza por shopifyOrderId → id del journal → shopifyVariantId
          // y solo toca filas con imageUrl IS NULL (idempotente).
          if (missingImages > 0) {
            let imagePages = 0;
            let imageLines = 0;
            for (const w of windows) {
              const imgRes = await this.shopifyClient.requestGraphql(
                `{ orders(first: 100, query: "${w}") { nodes { id lineItems(first: 10) { nodes { variant { id } image { url } } } } } }`,
                undefined,
                { shop, token, apiVersion: '2026-10' },
              );
              if (!imgRes.ok) {
                this.logger.warn(
                  `[SALES POLLER] Backfill imágenes GraphQL HTTP ${imgRes.status} en ventana «${w}»`,
                );
                continue;
              }
              const imgData = imgRes.body;
              if (imgData.errors) {
                this.logger.warn(
                  `[SALES POLLER] Backfill imágenes GraphQL errors en «${w}»: ${JSON.stringify(imgData.errors).slice(0, 200)}`,
                );
                continue;
              }
              const imgOrders = imgData.data?.orders?.nodes || [];
              for (const io of imgOrders) {
                const imgShopifyId = String(io.id).replace('gid://shopify/Order/', '');
                const journal = await this.prisma.orderJournal.findUnique({
                  where: { shopifyOrderId: imgShopifyId },
                  select: { id: true },
                });
                if (!journal) continue;
                for (const li of io.lineItems?.nodes || []) {
                  const variantId = li.variant?.id
                    ? String(li.variant.id).replace('gid://shopify/ProductVariant/', '')
                    : '';
                  const imageUrl = li.image?.url || null;
                  if (!variantId || !imageUrl) continue;
                  const r = await this.prisma.orderLine.updateMany({
                    where: {
                      orderJournalId: journal.id,
                      shopifyVariantId: variantId,
                      imageUrl: null,
                    },
                    data: { imageUrl },
                  });
                  imageLines += r.count;
                }
              }
              imagePages++;
            }
            this.logger.log(
              `[SALES POLLER] ✓ Backfill imágenes: ${imageLines} líneas actualizadas (${imagePages} ventanas consultadas, ${missingImages} pendientes)`,
            );
          }

          this.backfillDone = true;
        }

        // ── Backfill S1c (HU-004): descuentos reales de checkout ──
        if (!this.discountBackfillDone) {
          await this.backfillDiscounts(token, shop);
          this.discountBackfillDone = true;
        }
      } catch (bfErr: any) {
        this.logger.warn(`[SALES POLLER] Backfill shopifyCreatedAt/imágenes falló: ${bfErr.message}`);
      }
    } catch (err: any) {
      this.logger.error(`[SALES POLLER] Error en ciclo de polling: ${err.message}`);
    } finally {
      this.isPolling = false;
    }

    return { totalFetched, newOrdersIngested };
  }

  /**
   * Backfill S1c (HU-004): descuentos de checkout reales de Shopify hacia
   * order_lines."allocatedDiscountPen". Solo toca líneas cuyo descuento local
   * es 0 y solo cuando Shopify reporta un descuento > 0. Cruce por
   * shopifyOrderId + variante + cantidad (ver domain/discount-allocations).
   * Corre una vez por proceso (discountBackfillDone).
   */
  private async backfillDiscounts(token: string, shop: string): Promise<void> {
    const windows = [
      'created_at:<2026-11-11',
      'created_at:>=2026-11-11 AND created_at:<2026-11-16',
      'created_at:>=2026-11-16',
    ];

    const pending = await this.prisma.orderLine.count({
      where: { allocatedDiscountPen: 0 },
    });
    if (pending === 0) {
      this.logger.log('[SALES POLLER] Backfill descuentos: 0 líneas pendientes.');
      return;
    }

    let updated = 0;
    let pages = 0;

    for (const w of windows) {
      const res = await this.shopifyClient.requestGraphql(
        `{ orders(first: 100, query: "${w}") { nodes { id lineItems(first: 10) { nodes { variant { id } quantity discountAllocations { allocatedAmount { amount } } } } } } }`,
        undefined,
        { shop, token, apiVersion: '2026-10' },
      );
      if (!res.ok) {
        this.logger.warn(
          `[SALES POLLER] Backfill descuentos GraphQL HTTP ${res.status} en ventana «${w}»`,
        );
        continue;
      }
      const data = res.body;
      if (data.errors) {
        this.logger.warn(
          `[SALES POLLER] Backfill descuentos GraphQL errors en «${w}»: ${JSON.stringify(data.errors).slice(0, 200)}`,
        );
        continue;
      }

      const shopifyOrders = data.data?.orders?.nodes || [];
      if (!shopifyOrders.length) continue;

      const shopifyOrderIds = shopifyOrders.map((o: any) =>
        String(o.id).replace('gid://shopify/Order/', ''),
      );
      const localLines = await this.prisma.orderLine.findMany({
        where: {
          allocatedDiscountPen: 0,
          order: { shopifyOrderId: { in: shopifyOrderIds } },
        },
        select: {
          id: true,
          allocatedDiscountPen: true,
          shopifyVariantId: true,
          quantity: true,
          order: { select: { shopifyOrderId: true } },
        },
      });

      const updates = mapDiscountUpdates(
        shopifyOrders,
        localLines.map((line) => ({
          lineId: line.id,
          shopifyOrderId: line.order.shopifyOrderId,
          shopifyVariantId: line.shopifyVariantId,
          quantity: line.quantity,
          allocatedDiscountPen: String(line.allocatedDiscountPen),
        })),
      );

      for (const update of updates) {
        await this.prisma.orderLine.update({
          where: { id: update.lineId },
          data: { allocatedDiscountPen: update.discountPen },
        });
        updated++;
      }
      pages++;
    }

    this.logger.log(
      `[SALES POLLER] ✓ Backfill descuentos: ${updated} líneas actualizadas de ${pending} sin descuento (${pages} ventanas consultadas).`,
    );
  }
}
