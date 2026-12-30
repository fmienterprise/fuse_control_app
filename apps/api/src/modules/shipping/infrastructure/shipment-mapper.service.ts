import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import {
  ORDER_DESTINATION_SOURCE,
  OrderDestination,
  OrderDestinationSource,
} from '../flow-actions/emission-details.provider';
import { resolveBsaleAddress } from '../../../shared/adapters/bsale/bsale-address';
import { isOperationalPickup } from '../../../shared/utils/bsale-document-type';
import { courierDisplayName } from '../domain/courier-display';
// F5 hallazgo #3 — el umbral de envío gratis y las tarifas estándar viven en
// el dominio (fuente única); el front los consume desde el DTO de ventas.
import {
  isFreeShippingOrder,
  LIMA_FREIGHT_PEN,
  PROVINCIA_FREIGHT_PEN,
} from '../domain/free-shipping';

export { courierDisplayName };

import {
  FUSE_OLVA_ORIGIN,
  FUSE_STORE_ORIGIN,
  ShalomAgency,
  assignShalomAgencyId,
  countShalomDestinationAgencies,
  findNearestShalomAgencyByCoords,
  loadShalomAgencies,
  resolveShalomOriginAgencyId,
} from './shipment-mapper.shalom-agencies';
import { resolveShalomAgencyId } from './shipment-mapper.shalom-destination';
import {
  assignCarrier,
  detectCarrierFromFreeText,
  extractShalomAgencyHint,
  resolveShipmentOriginLabel,
} from './shipment-mapper.carrier';

// Re-export byte-compatible: ningún consumidor cambia su import (G-06).
export {
  FUSE_OLVA_ORIGIN,
  FUSE_ORIGIN_AGENCY_ID,
  SHALOM_ORIGIN_AGENCIES,
  ShalomAgency,
  ShalomDestinationInput,
  assignShalomAgencyId,
  countShalomDestinationAgencies,
  findNearestShalomAgencyByCoords,
  loadShalomAgencies,
  resolveShalomOriginAgencyId,
} from './shipment-mapper.shalom-agencies';
export { resolveShalomAgencyId } from './shipment-mapper.shalom-destination';
export {
  CarrierResolutionOrder,
  assignCarrier,
  detectCarrierFromFreeText,
  extractShalomAgencyHint,
  modalityCarrier,
  resolveShipmentOriginLabel,
} from './shipment-mapper.carrier';

/** Elección de entrega P2/P3 (§4.1) proyectada desde el satélite tipado. */
export interface DeliveryChoice {
  deliveryMode: string | null;
  courier: 'shalom' | 'olva' | null;
  branchId: string | null;
  branchName: string | null;
  branchAddress: string | null;
  branchDepartment: string | null;
  conflict: boolean;
  branchFound: boolean | null;
}

@Injectable()
export class ShipmentMapperService {
  private readonly logger = new Logger(ShipmentMapperService.name);

  constructor(
    private readonly prisma: PrismaService,
    /** Fuente del destino REAL por pedido (T23). Sin ella → «Destino: pendiente». */
    @Optional()
    @Inject(ORDER_DESTINATION_SOURCE)
    private readonly destinationSource?: OrderDestinationSource,
  ) {}

  /**
   * T23 — destino real de un lote de pedidos (UNA sola consulta a la fuente).
   * Cualquier fallo → mapa vacío: el listado muestra «Destino: pendiente»
   * en lugar de un destino inventado por posición de lista.
   */
  private async loadRealDestinations(
    orderNumbers: string[],
  ): Promise<Record<string, OrderDestination>> {
    try {
      return (await this.destinationSource?.getDestinations(orderNumbers)) ?? {};
    } catch (err: any) {
      this.logger.warn(`[SHIPMENTS] Destino real no disponible: ${err.message}`);
      return {}; 
    }
  }

  /**
   * Mapea órdenes reales del journal a su envío (courier, guía, timeline).
   * Lógica compartida: la usa GET /api/shipping/shipments y el historial
   * de la venta (GET /api/sales/orders/:orderId/history).
   */
  /**
   * Fase 3 (T5/S2) — inverso de `mapCourierCodes` (dual-write-orders.service):
   * el modelo tipado consolida `shipping_security_code` + `shipping_shalom_clave`
   * en `courierVerificationCode`/`pickupPin` (mismo orden de ramas que allí).
   */
  private static inverseCourierCodes(shipment: any): {
    security: string | null;
    clave: string | null;
  } {
    const cvc = shipment?.courierVerificationCode ?? null;
    const pin = shipment?.pickupPin ?? null;
    const carrier = shipment?.carrier ?? null;
    if (cvc !== null) return { security: cvc, clave: pin };
    if (pin === null) return { security: null, clave: null };
    if (carrier === 'shalom') return { security: null, clave: pin };
    if (/^[0-9]{4}$/.test(String(pin))) return { security: pin, clave: null };
    return { security: null, clave: pin };
  }

  /**
   * Fase 3 (T5/S2) — guías reales, couriers persistidos, contacto/dirección y
   * retención por contracargo salen del modelo tipado `orders` +
   * `order_shipments` (JSONB destination/quote) en UNA sola lectura por lote,
   * cruzada por `salesId` → id legado (el id de `orders` es un uuid nuevo).
   * Sin SQL contra columnas invisibles.
   */
  private async loadTypedShipmentMaps(orders: any[]): Promise<{
    guides: Map<string, any>;
    carriers: Map<string, string>;
    contacts: Map<
      string,
      {
        address: string | null;
        district: string | null;
        province: string | null;
        phone: string | null;
        carrierHint: string | null;
      }
    >;
    fraudHolds: Map<string, { held: boolean; reason: string | null }>;
  }> {
    const empty = {
      guides: new Map<string, any>(),
      carriers: new Map<string, string>(),
      contacts: new Map<string, any>(),
      fraudHolds: new Map<string, { held: boolean; reason: string | null }>(),
    };
    try {
      const prisma = this.prisma as any;
      const salesIds: string[] = orders
        .map((order) => order?.salesId)
        .filter((salesId) => Boolean(salesId));
      if (salesIds.length === 0 || typeof prisma.order?.findMany !== 'function') return empty;
      const rows = await prisma.order.findMany({
        where: { salesId: { in: salesIds } },
        select: {
          salesId: true,
          isFraudHeld: true,
          fraudHoldMeta: true,
          customerPhone: true,
          shipment: {
            select: {
              flowState: true,
              carrier: true,
              guideNumber: true,
              courierVerificationCode: true,
              pickupPin: true,
              destination: true,
              quote: true,
            },
          },
        },
      });
      const idBySalesId = new Map<string, string>(
        orders.map((order) => [String(order.salesId), order.id]),
      );
      for (const row of rows ?? []) {
        const legacyId = idBySalesId.get(String(row?.salesId));
        if (!legacyId) continue;
        const shipment = row.shipment ?? null;
        const destination = shipment?.destination ?? null;
        const quote = shipment?.quote ?? null;
        if (shipment?.guideNumber != null) {
          const codes = ShipmentMapperService.inverseCourierCodes(shipment);
          empty.guides.set(legacyId, {
            shipping_carrier: shipment.carrier ?? null,
            shipping_guide_number: shipment.guideNumber,
            shipping_security_code: codes.security,
            shipping_flow_state: shipment.flowState ?? null,
          });
        }
        if (shipment?.carrier != null) empty.carriers.set(legacyId, shipment.carrier);
        const contact = {
          address: destination?.address ?? null,
          district: destination?.district ?? null,
          province: destination?.province ?? null,
          phone: row.customerPhone ?? null,
          carrierHint: quote?.carrierHint ?? null,
        };
        if (
          contact.address != null ||
          contact.district != null ||
          contact.province != null ||
          contact.phone != null ||
          contact.carrierHint != null
        ) {
          empty.contacts.set(legacyId, contact);
        }
        const meta = row.fraudHoldMeta ?? null;
        empty.fraudHolds.set(legacyId, {
          held: row.isFraudHeld === true,
          reason: meta?.reason ?? null,
        });
      }
      return empty;
    } catch {
      return empty;
    }
  }

  /**
   * Petición P2/P3 — elección de entrega (§4.1) desde el satélite tipado
   * (contract §4.2: `delivery_*` son dropeadas; mismo filtro `delivery_mode
   * IS NOT NULL`, misma forma; `branch.found` NULL → false, matiz aceptado).
   */
  private async loadDeliveryChoices(orderNumber?: string): Promise<
    Map<string, DeliveryChoice>
  > {
    try {
      const prisma = this.prisma as any;
      if (
        typeof prisma?.orderJournal?.findMany !== 'function' ||
        typeof prisma?.order?.findMany !== 'function'
      ) return new Map();
      // T45 (BURRADA #1): con `orderNumber` (la cadena del historial ya lo
      // resuelve) la lectura se acota al UN pedido — mismo `where` OR que el
      // adaptador de datos; SIN él conserva la lista completa SIN CAMBIO
      // (los listados de ventas/envíos dependen de todas las filas).
      const target = String(orderNumber ?? '').trim();
      const journals: any[] = await prisma.orderJournal.findMany({
        ...(target
          ? { where: { OR: [{ orderNumber: target }, { bsaleSerialNumber: target }] } }
          : {}),
        select: { id: true, salesId: true },
      });
      const salesIds = (journals ?? []).map((row) => row?.salesId).filter(Boolean);
      const typedRows: any[] =
        salesIds.length > 0
          ? await prisma.order.findMany({
              where: { salesId: { in: salesIds } },
              select: { salesId: true, shipment: { select: { deliveryMode: true, destination: true, quote: true } } },
            })
          : [];
      const idBySalesId = new Map(
        (journals ?? []).map((row) => [String(row?.salesId), String(row?.id)]),
      );
      const out = new Map<string, DeliveryChoice>();
      for (const row of typedRows ?? []) {
        const legacyId = idBySalesId.get(String(row?.salesId));
        const shipment = row?.shipment ?? null;
        if (!legacyId || !shipment?.deliveryMode) continue;
        const branch = (shipment.destination as any)?.branch ?? null;
        const quote: any = shipment.quote ?? null;
        const courier = quote?.courier;
        out.set(legacyId, {
          deliveryMode: shipment.deliveryMode,
          courier: courier === 'shalom' || courier === 'olva' ? courier : null,
          branchId: branch?.id ?? null,
          branchName: branch?.name ?? null,
          branchAddress: branch?.address ?? null,
          branchDepartment: branch?.department ?? null,
          conflict: quote?.choiceConflict === true,
          branchFound: branch?.found ?? null,
        });
      }
      return out;
    } catch {
      return new Map();
    }
  }

  /**
   * T28 — eventos de COURIER reales (audit_logs): la ÚNICA fuente del
   * timeline del listado. Sin emisión real → sin eventos (vacío honesto):
   * el timeline viejo era un guión de 6 pasos inventado («DNI Validado en
   * Padrón Nacional», «Guía Shalom Pro Emitida»…) para pedidos sin guía.
   *
   * T45 (revisión): acotado a los `targetRef` (ids de las órdenes) que se
   * van a devolver — la ventana global LIMIT ASC perdía los eventos de las
   * órdenes más recientes una vez audit_logs superaba el límite (regresión
   * de corrección: el burrada era rendimiento, no los datos). Con el `IN`
   * parametrizado cada pedido recibe TODOS sus eventos (pocos) y la lectura
   * queda acotada al resultado actual (≤200 pedidos); cero pedidos → cero
   * consulta. Por eso NO se re-aplica un LIMIT global sobre el conjunto.
   */
  private async loadRealGuideEvents(targetRefs: string[]): Promise<
    Map<string, Array<{ actionCode: string; createdAt: Date; guideNumber: string | null }>>
  > {
    const refs = [
      ...new Set(
        (targetRefs ?? []).map((ref) => String(ref)).filter(Boolean),
      ),
    ];
    if (refs.length === 0) return new Map();
    try {
      const rows: any[] = await this.prisma.$queryRaw`
        SELECT "targetRef", "actionCode", "createdAt",
               "payloadDiff"->>'guideNumber' AS "guideNumber"
          FROM audit_logs
         WHERE "actionCode" IN ('GUIDE_EMITTED', 'GUIDE_REGISTERED_MANUALLY')
           AND "targetRef" IN (${Prisma.join(refs)})
         ORDER BY "createdAt" ASC
      `;
      const map = new Map<
        string,
        Array<{ actionCode: string; createdAt: Date; guideNumber: string | null }>
      >();
      for (const row of rows ?? []) {
        const list = map.get(row.targetRef) ?? [];
        list.push({
          actionCode: String(row.actionCode),
          createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt),
          guideNumber: row.guideNumber ?? null,
        });
        map.set(row.targetRef, list);
      }
      return map;
    } catch (err: any) {
      this.logger.warn(`[SHIPMENTS] Timeline courier real no disponible: ${err.message}`);
      return new Map();
    }
  }

  async listShipments(orderNumber?: string) {
    // 1. Consultar órdenes reales desde la base de datos PostgreSQL
    const rawDbOrders = await this.prisma.orderJournal.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const targetOrderNumber = String(orderNumber ?? '').trim();
    let scopedOrders = rawDbOrders;
    if (targetOrderNumber) {
      const matches = rawDbOrders.filter(
        (o: any) =>
          o.orderNumber === targetOrderNumber || o.bsaleSerialNumber === targetOrderNumber,
      );
      if (matches.length > 0) {
        scopedOrders = matches;
      } else {
        let direct: any = null;
        const oj = this.prisma.orderJournal as any;
        if (typeof oj.findFirst === 'function') {
          direct =
            (await oj.findFirst({
              where: { orderNumber: targetOrderNumber },
              orderBy: { createdAt: 'desc' },
            })) ??
            (await oj.findFirst({
              where: { bsaleSerialNumber: targetOrderNumber },
              orderBy: { createdAt: 'desc' },
            }));
        }
        scopedOrders = direct ? [direct] : [];
      }
      if (scopedOrders.length === 0) {
        return { total: 0, items: [] };
      }
    }
    const parseOrderNum = (num: unknown): number => {
      const n = Number(String(num ?? '').replace(/\D/g, ''));
      return Number.isFinite(n) && n > 0 ? n : 0;
    };
    const dbOrders = [...scopedOrders].sort((a: any, b: any) => {
      const na = parseOrderNum(a.orderNumber);
      const nb = parseOrderNum(b.orderNumber);
      if (na !== nb) return nb - na;
      const ta = new Date(a.shopifyCreatedAt || a.paidAt || a.createdAt || 0).getTime();
      const tb = new Date(b.shopifyCreatedAt || b.paidAt || b.createdAt || 0).getTime();
      return tb - ta;
    });
    // Fase 3 (T5/S2) — guías, couriers, contacto y retención: UNA lectura
    // tipada por lote (orders + order_shipments) cruzada por salesId.
    const typedMaps = await this.loadTypedShipmentMaps(dbOrders);
    const realGuides = typedMaps.guides;
    // Couriers elegidos/confirmados en el pedido (T19b: la resolución es la
    // MISMA que usan emit-guide/register-guide — el listado nunca contradice a
    // las acciones de guía)
    const persistedCarriers = typedMaps.carriers;
    // HU-007 CA-5 — retención por contracargo (modelo tipado isFraudHeld):
    // el listado muestra el estado RETENIDO real, no un estado local de UI.
    const fraudHolds = typedMaps.fraudHolds;
    // Petición P2/P3 — elección de entrega del cliente (atributos/Address2):
    // permanece en el legado: §4.1 `branch.found` (NULL → false) no es
    // invertible desde el tipado y el front distingue `=== false`.
    const deliveryChoices = await this.loadDeliveryChoices(targetOrderNumber);
    // Contacto/dirección real persistida en BD como respaldo ante fallas de Shopify.
    const persistedContacts = typedMaps.contacts;
    // T28 — eventos de courier REALES (audit_logs): único timeline posible,
    // acotado a los ids de las órdenes de ESTE listado (T45).
    const guideEvents = await this.loadRealGuideEvents(
      dbOrders.map((order) => order.id),
    );
    // T23 — destino REAL de todos los pedidos del listado (dirección de la
    // orden). Sin destino real → «Destino: pendiente» (cero destinos deducidos).
    const destinations = await this.loadRealDestinations(
      dbOrders.map((o) => o.orderNumber),
    );

    // 2. Mapear cada orden real con su transportista asignado (Shalom vs Olva vs Recojo)
    const shipments = dbOrders.map((order) => {
      const isProvincia = order.shippingServiceVariantId === 454;
      const isLimaEnvio = order.shippingServiceVariantId === 453;
      const deliveryChoice = deliveryChoices.get(order.id) ?? null;
      const isRecojo = isOperationalPickup(order.documentTypeId, deliveryChoice?.deliveryMode);

      const destinationInfo = destinations[order.orderNumber] ?? {};
      const persistedContact = persistedContacts.get(order.id);
      const rawAddress = String(persistedContact?.address || destinationInfo.address || '').trim();
      const rawDistrict = String(persistedContact?.district || destinationInfo.city || '').trim();
      // BSale rows may already store the attributes reversed. Resolve them at
      // read time so existing orders benefit without a database backfill.
      const bsaleAddress =
        String(order.source ?? '').toUpperCase() === 'BSALE'
          ? resolveBsaleAddress({ address: rawAddress, district: rawDistrict })
          : null;
      const bsaleDeliveryAddress = bsaleAddress?.deliveryAddress ?? null;
      const streetAddress = bsaleAddress ? (bsaleAddress.street ?? '') : rawAddress;
      const city = bsaleAddress ? (bsaleAddress.district ?? '') : rawDistrict;
      const province = bsaleAddress
        ? (bsaleAddress.province ?? persistedContact?.province ?? '')
        : String(persistedContact?.province || destinationInfo.province || '').trim();
      const hasCustomerCoords =
        typeof destinationInfo.latitude === 'number' &&
        typeof destinationInfo.longitude === 'number' &&
        Number.isFinite(destinationInfo.latitude) &&
        Number.isFinite(destinationInfo.longitude);

      // Elección del cliente en la pantalla intermedia (P2 atributos >
      // P3 Address2 estricto), persistida en la ingesta: manda sobre el hint
      // legado. Sin elección → hint de siempre (AGENCIA BSale/texto libre).
      const customerCarrierHint = persistedContact?.carrierHint || null;
      const preferredCarrier =
        deliveryChoice?.courier ??
        detectCarrierFromFreeText(customerCarrierHint, rawAddress, bsaleDeliveryAddress);

      // Asignación de Courier: la elegida en la cotización → elección del cliente/hint persistido
      // → método real de Shopify → variante 453/454.
      const realGuide = realGuides.get(order.id);
      const hasRealGuide = Boolean(realGuide?.shipping_guide_number);
      const persistedCarrier = persistedCarriers.get(order.id) ?? null;
      const carrier = assignCarrier({
        ...order,
        delivery_mode: deliveryChoice?.deliveryMode ?? null,
        shipping_carrier: persistedCarrier ?? (!isRecojo ? preferredCarrier : null),
        shippingTitle: destinationInfo.shippingTitle ?? null,
      });

      const shalomAgencyHint =
        !isRecojo && carrier === 'shalom'
          ? extractShalomAgencyHint(customerCarrierHint, rawAddress, bsaleDeliveryAddress)
          : null;

      // Teléfono REAL de la orden (editado/persistido en FUSE > Shopify). Sin él → null:
      // FUSE jamás deriva un número del DNI.
      const phone = String(persistedContact?.phone || destinationInfo.phone || '').trim();

      const shalomLocationLabel = city || province;
      const shalomAgencyCount =
        !isRecojo && carrier === 'shalom'
          ? countShalomDestinationAgencies(shalomLocationLabel)
          : 0;

      let realAgency: ShalomAgency | null = null;
      if (!isRecojo) {
        const realAgencyId =
          carrier === 'shalom'
            ? resolveShalomAgencyId({
                agencyHint: shalomAgencyHint,
                street: streetAddress || rawAddress,
                city,
                province,
                deliveryAddress: bsaleDeliveryAddress,
              })
            : (shalomAgencyHint ? assignShalomAgencyId(shalomAgencyHint) : null) ??
              (city ? assignShalomAgencyId(city) : null) ??
              (province ? assignShalomAgencyId(province) : null);
        realAgency =
          realAgencyId !== null
            ? loadShalomAgencies().find((a) => a.id === realAgencyId) ?? null
            : hasCustomerCoords && !(carrier === 'shalom' && shalomAgencyCount > 1)
              ? findNearestShalomAgencyByCoords(
                  destinationInfo.latitude as number,
                  destinationInfo.longitude as number,
                  25,
                  province || null,
                )
              : null;
      }

      // P2.3 — precarga de la agencia elegida por el cliente (Shalom): si el
      // catálogo la resuelve, manda sobre la deducida por ciudad/coordenadas.
      // Si no existe (branchFound=false) NO se pisa nada: la elección queda
      // visible para el operador vía los campos delivery* del retorno.
      if (
        !isRecojo &&
        carrier === 'shalom' &&
        deliveryChoice?.deliveryMode === 'courier_branch' &&
        deliveryChoice.branchId
      ) {
        const chosen = loadShalomAgencies().find(
          (a) => String(a.id) === String(deliveryChoice.branchId),
        );
        if (chosen) realAgency = chosen;
      }

      const locationLine = [city, province && province !== city ? province : null]
        .filter(Boolean)
        .join(' · ');
      const homeDestination =
        bsaleDeliveryAddress || [streetAddress, locationLine].filter(Boolean).join(' · ');

      const isOlvaBranch =
        carrier === 'olva' && deliveryChoice?.deliveryMode === 'courier_branch';
      const olvaBranchLabel =
        isOlvaBranch && deliveryChoice?.branchName
          ? `${deliveryChoice.branchName}${deliveryChoice.branchId ? ` (oficina ${deliveryChoice.branchId})` : ''}`
          : null;

      const destination = isRecojo
        ? 'Tienda FUSE · Los Olivos (Oficina 3)'
        : carrier === 'shalom' && realAgency
          ? `${realAgency.name} · ${city || province || realAgency.district} (agencia ${realAgency.id})`
          : carrier === 'shalom' && shalomAgencyCount > 1
            ? `Sede por confirmar · ${shalomLocationLabel} (${shalomAgencyCount} sedes Shalom)`
            : olvaBranchLabel || homeDestination || 'Destino: pendiente';

      // Estado REAL — solo el flujo real manda:
      //   · sin guía emitida (envío) → PENDIENTE honesto («por emitir»),
      //     aunque la venta esté COMPLETED: el listado jamás pinta pasos de
      //     courier que no ocurrieron (bug T28: #1731 salía ENTREGADO con la
      //     guía «#103141731» inventada);
      //   · retención de pago (estado fiscal real) → RETENIDO (no se oculta);
      //   · con GUÍA REAL emitida → «GUÍA EMITIDA» (o EN TRÁNSITO si el flujo
      //     real ya despachó): la venta NUNCA declara una entrega de courier
      //     que solo la courier puede confirmar (el estado real está en el
      //     seguimiento de la courier, no en el estado fiscal de la venta);
      //   · recojo en tienda → el estado de la venta (el mostrador es el flujo).
      let status: 'pending' | 'in_transit' | 'delivered' | 'held' = 'pending';
      let statusLabel = 'PENDIENTE';
      let step = 2;
      const flowState = String(realGuide?.shipping_flow_state ?? '').trim();
      const fraudHold = fraudHolds.get(order.id) ?? { held: false, reason: null };

      if (fraudHold.held) {
        // Retención por contracargo (HU-007 CA-5): manda sobre cualquier otro
        // estado — no se emite guía ni se despacha hasta liberarla.
        status = 'held';
        statusLabel = 'RETENIDO';
        step = 6;
      } else if (order.state === 'RECONCILING' || order.state === 'REVIEW_REQUIRED') {
        status = 'held';
        statusLabel = 'RETENIDO';
        step = 6;
      } else if (isRecojo) {
        if (order.state === 'COMPLETED') {
          status = 'delivered';
          statusLabel = 'ENTREGADO';
          step = 6;
        } else if (order.state === 'RECEIVED') {
          status = 'pending';
          statusLabel = 'PENDIENTE';
          step = 2;
        } else {
          status = 'in_transit';
          statusLabel = 'EN TRÁNSITO';
          step = 5;
        }
      } else if (hasRealGuide) {
        status = 'in_transit';
        statusLabel = flowState === 'DISPATCHED' ? 'EN TRÁNSITO' : 'GUÍA EMITIDA';
        step = flowState === 'DISPATCHED' ? 5 : 3;
      }

      // Tarifas oficiales de los 4 métodos de envío configurados en Shopify.
      // F5 hallazgo #3: umbral y tarifas salen del dominio (fuente única).
      const isFreeByThreshold = isFreeShippingOrder(order.grossTotalPen);
      let freightPen = LIMA_FREIGHT_PEN;
      let packageType = 'Caja/Paquete XS';

      if (isRecojo) {
        freightPen = 0.0;
        packageType = 'Recojo en Tienda FUSE (Gratis)';
      } else if (isLimaEnvio) {
        freightPen = isFreeByThreshold ? 0.0 : LIMA_FREIGHT_PEN;
        packageType = `Lima y Callao (${carrier === 'olva' ? 'Olva' : 'Shalom'})${isFreeByThreshold ? ' · Gratis' : ''}`;
      } else if (isProvincia) {
        freightPen = isFreeByThreshold ? 0.0 : PROVINCIA_FREIGHT_PEN;
        packageType = `Envío Provincia (${carrier === 'olva' ? 'Olva' : 'Shalom'})${isFreeByThreshold ? ' · Gratis' : ''}`;
      }

      // PIN de recojo — SOLO datos reales y SOLO donde EXISTE:
      //   · guía emitida → el PIN que Shalom devolvió (nunca derivado);
      //   · recojo en tienda → clave de presentación por DNI (dato real del
      //     cliente; es la convención del mostrador, no un dato de courier);
      //   · envío sin guía → null: «PIN: se genera con la guía»;
      //   · OLVA a domicilio → SIEMPRE null: no existe PIN en domicilio,
      //     ni aunque una fila vieja guarde un security_code;
      //   · OLVA Tienda / Agente (delivery_mode = 'courier_branch') → SÍ
      //     conserva su clave real de recojo (4 dígitos).
      const cleanDoc = (order.customerDniRuc || '').replace(/\D/g, '');
      const securityCodeRaw: string | null = hasRealGuide
        ? realGuide.shipping_security_code || null
        : isRecojo
          ? cleanDoc.slice(-4) || null
          : null;
      const securityCode: string | null =
        carrier === 'olva' && !isOlvaBranch ? null : securityCodeRaw;

      // Número de guía — SOLO el real. Sin guía → null (la tarjeta muestra
      // «Guía: pendiente de emisión»). El formato derivado del NÚMERO DEL
      // PEDIDO era datos falsos (bug T28: #1731 → «#103141731» de Shalom y
      // «01431731-26» de Olva, guías que nunca existieron).
      const guideNumber: string | null = hasRealGuide
        ? realGuide.shipping_guide_number
        : isRecojo
          ? `REC-${order.orderNumber.replace(/\D/g, '')}`
          : null;

      // ETA — la única real es la de la courier (endpoint de seguimiento);
      // el listado jamás pinta una hora inventada («Mañana 08:30 AM»).
      const eta: string | null = isRecojo ? 'Disponible en Tienda' : null;

      const carrierLabel = isRecojo ? 'Tienda FUSE' : courierDisplayName(carrier);

      // Timeline — SOLO eventos reales de la guía QUE ESTÁ PERSISTIDA
      // (emisión/registro auditados con ese mismo número). Las emisiones
      // anteriores que ya no son la guía del pedido no se pintan: serían
      // pasos de otra guía. Sin emisión real → vacío honesto: cero pasos
      // de courier fabricados.
      const timeline = (guideEvents.get(order.id) ?? [])
        .filter((ev) => Boolean(guideNumber) && ev.guideNumber === guideNumber)
        .map((ev, index) => ({
          step: String(index + 1),
          title:
            ev.actionCode === 'GUIDE_REGISTERED_MANUALLY'
              ? 'Guía registrada manualmente'
              : `Guía ${carrierLabel} emitida`,
          detail: `Guía ${guideNumber}${securityCode ? ` · PIN ${securityCode}` : ''}`,
          time: ev.createdAt.toLocaleTimeString('es-PE', {
            hour: '2-digit',
            minute: '2-digit',
          }),
          state: 'completed' as const,
        }));

      return {
        id: order.id,
        carrier,
        orderNumber: order.orderNumber,
        guideNumber,
        securityCode,
        customerName: order.customerName,
        customerDoc: `DNI: ${order.customerDniRuc}`,
        customerPhone: phone || null,
        origin: resolveShipmentOriginLabel(carrier),
        originAgencyId: resolveShalomOriginAgencyId(),
        originUbigeo: carrier === 'olva' ? FUSE_OLVA_ORIGIN.ubigeo : null,
        originCoords:
          carrier === 'olva' ? FUSE_OLVA_ORIGIN.coords : FUSE_STORE_ORIGIN.coords,
        destination,
        destinationAddress: bsaleDeliveryAddress || streetAddress || null,
        destinationDistrict: city || null,
        destinationProvince: province || null,
        customerCarrierHint,
        preferredCarrier,
        // Petición P2/P3 — elección del cliente (precarga editable + avisos).
        deliveryMode: deliveryChoice?.deliveryMode ?? null,
        deliveryCourier: deliveryChoice?.courier ?? null,
        deliveryBranchId: deliveryChoice?.branchId ?? null,
        deliveryBranchName: deliveryChoice?.branchName ?? null,
        deliveryBranchAddress: deliveryChoice?.branchAddress ?? null,
        deliveryBranchDepartment: deliveryChoice?.branchDepartment ?? null,
        deliveryChoiceConflict: deliveryChoice?.conflict ?? false,
        deliveryBranchFound: deliveryChoice?.branchFound ?? null,
        shalomAgencyHint,
        // El id de agencia solo aplica a envíos SHALOM (entrega en agencia):
        // en Olva (domicilio) es 0, la ciudad real es el destino.
        destinationAgencyId: carrier === 'shalom' ? realAgency?.id ?? 0 : 0,
        destCoords: isRecojo
          ? FUSE_STORE_ORIGIN.coords
          : carrier === 'shalom' &&
              typeof realAgency?.lat === 'number' &&
              typeof realAgency?.lng === 'number'
            ? [realAgency.lat, realAgency.lng]
            : hasCustomerCoords
              ? [destinationInfo.latitude as number, destinationInfo.longitude as number]
              : typeof realAgency?.lat === 'number' && typeof realAgency?.lng === 'number'
                ? [realAgency.lat, realAgency.lng]
                : FUSE_STORE_ORIGIN.coords,
        status,
        statusLabel,
        /** HU-007 CA-5 — retención por contracargo real persistida en BD. */
        fraudHold: fraudHold.held,
        fraudHoldReason: fraudHold.reason,
        eta,
        currentStep: step,
        packageType,
        amountPen: freightPen,
        orderTotalPen: Number(order.grossTotalPen) || 0.0,
        weightKg: isRecojo ? 0.0 : 0.6,
        timeline,
        createdAt: order.createdAt.toISOString(),
        updatedAt: order.updatedAt.toISOString(),
      };
    });

    return {
      total: shipments.length,
      items: shipments,
    };
  }
}
