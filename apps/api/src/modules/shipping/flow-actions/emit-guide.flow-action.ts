import { BadRequestException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import {
  CreateShipmentInput,
  CreateShipmentResult,
} from '../../../shared/ports/shipping.port';
import {
  OlvaCreateShipmentResult,
  OlvaEmissionDetails,
} from '../../../shared/adapters/olva/olva-shipping.adapter';
import { AuditLogWriter } from '../../../shared/infrastructure/audit-log.writer';
import {
  assignCarrier,
  assignShalomAgencyId,
  countShalomDestinationAgencies,
  extractShalomAgencyHint,
  findNearestShalomAgencyByCoords,
  loadShalomAgencies,
  resolveShalomAgencyId,
  resolveShalomOriginAgencyId,
} from '../infrastructure/shipment-mapper.service';
import { resolveShalomPackageForTier } from '../../../shared/adapters/shalom/shalom-package-tiers';
import {
  EMISSION_DETAILS_PROVIDER,
  EmissionDeliveryDetails,
  EmissionDetailsProvider,
} from './emission-details.provider';
import {
  isSenderConfigError,
  resolveSenderIdentity,
  senderConfigErrorMessage,
} from '../../../shared/config/fuse-sender-identity';
import {
  isValidShalomPin,
  normalizePeruMobilePhone,
} from '../../../shared/adapters/shalom/shalom-shipping.adapter';
import { findOrderInWindow, loadPersistedCarrier, loadPersistedDeliveryMode, loadPersistedGuideState, loadQuoteBulto, persistGuideRecord } from './guide-persistence';
import { loadFullFlowOrder } from './flow-audit-snapshot';
import { writeTypedState, TypedWriteRequest } from '../../sales/application/dual-write-orders.service';
import { assertNotFraudHeld } from './fraud-hold';

/** Subconjunto del adaptador Olva que usa este flujo (fácil de mockear). */
export interface OlvaEmissionPort {
  createShipmentWithDetails(
    input: CreateShipmentInput,
    details: OlvaEmissionDetails,
  ): Promise<OlvaCreateShipmentResult>;
}

/** Subconjunto del adaptador Shalom que usa este flujo. */
export interface ShalomEmissionPort {
  createShipment(input: CreateShipmentInput): Promise<CreateShipmentResult>;
}

const CONTENT_DESCRIPTION = 'Prendas de vestir FUSE (ropa y accesorios)';

/** Respuesta de POST /api/shipping/shipments/:orderNumber/emit-guide. */
export interface EmitGuideResult {
  success: boolean;
  carrier?: 'shalom' | 'olva';
  guideNumber?: string;
  securityCode?: string;
  /** Clave manual de 4 dígitos registrada al emitir (solo Shalom). */
  shalomClave?: string | null;
  documentUrl?: string;
  costPen?: number;
  emissionSource?: string;
  paymentMode?: string;
  /** true si la guía quedó en orders_journal (shipping_*) */
  persisted?: boolean;
  warning?: string;
  orderNumber?: string;
  error?: string;
}

/**
 * POST /api/shipping/shipments/:orderNumber/emit-guide
 *
 * Emisión REAL de guía contra la courier resuelta por la regla T19b (la MISMA
 * que usa GET /shipping/shipments): la courier persistida en el pedido (la que
 * se cotizó) → la que pide el request → la modalidad real. Nunca la posición
 * de la lista; si el request pide otra courier que la persistida → 400.
 * Régimen de pago PREPAGADO obligatorio:
 *   - Olva  → who_pays = STORE  (nunca DESTINATION)
 *   - Shalom → tipo_pago = REMITENTE (flete pagado por la empresa)
 * Si la courier rechaza, se devuelve su error crudo: jamás se inventa una
 * guía ni un PIN.
 */
@Injectable()
export class EmitGuideFlowAction {
  private readonly logger = new Logger(EmitGuideFlowAction.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject('OLVA_EMISSION_PORT') private readonly olva: OlvaEmissionPort,
    @Inject('SHALOM_EMISSION_PORT') private readonly shalom: ShalomEmissionPort,
    @Inject(EMISSION_DETAILS_PROVIDER)
    private readonly detailsProvider: EmissionDetailsProvider,
    private readonly audit: AuditLogWriter,
  ) {}

  /**
   * T60 (R2.14) — el override de dirección (`emit-guide.flow-action.ts:201`)
   * pasaba el cliente RAÍZ en autocommit: el `SELECT … FOR UPDATE` de la
   * relectura de `writeTypedState` se liberaba al terminar el statement. Ahora
   * corre dentro de UNA `$transaction` (mismo guard que
   * `runWithTransactionalAudit`): el bloqueo por pedido se retiene hasta el
   * commit. Sin `$transaction` (dobles de test) se ejecuta directo — mismo
   * comportamiento y mismos errores de siempre.
   */
  private async writeTypedStateTx(orderId: string, req: TypedWriteRequest): Promise<void> {
    const prisma = this.prisma as any;
    if (typeof prisma?.$transaction === 'function') {
      await prisma.$transaction((tx: any) => writeTypedState(tx, orderId, req));
      return;
    }
    await writeTypedState(this.prisma, orderId, req);
  }

  async execute(
    orderNumber: string,
    user?: AuthUser,
    requestedCarrier?: string | null,
    override?: {
      ubigeoId?: string;
      cargoFlag?: string;
      originAgencyId?: number;
      destinationAgencyId?: number;
      destinationAddress?: string;
      shalomClave?: string;
      payAtDestination?: boolean;
    },
  ): Promise<EmitGuideResult> {
    const { order } = await findOrderInWindow(this.prisma, orderNumber);
    // HU-007 CA-5 — guard duro ANTES de cualquier llamada externa: un pedido
    // en retención por contracargo no emite guía (400 con mensaje de negocio).
    await assertNotFraudHeld(this.prisma, order.id);
    // T37 / TK08-1118 — defensa en backend: un pedido ya despachado
    // (DISPATCHED / DELIVERED_STORE) o con correlativo de despacho BSale (DC01)
    // JAMÁS re-emite guía: 400 honesto ANTES de tocar la courier.
    const flow = await loadFullFlowOrder(this.prisma, order.id);
    if (
      flow.shipping_flow_state === 'DISPATCHED' ||
      flow.shipping_flow_state === 'DELIVERED_STORE' ||
      Boolean(flow.shipping_dispatch_serial)
    ) {
      const closedFor = [
        flow.shipping_flow_state ? `flujo ${flow.shipping_flow_state}` : null,
        flow.shipping_dispatch_serial
          ? `despacho BSale ${flow.shipping_dispatch_serial}`
          : null,
      ]
        .filter(Boolean)
        .join(' · ');
      throw new BadRequestException(
        `ORDER_ALREADY_DISPATCHED: el pedido ${orderNumber} ya está cerrado para emisión de guías (${closedFor}). ` +
          'La guía emitida sigue siendo la vigente; para corregir el envío usa el flujo de reversa.',
      );
    }
    // T19b — courier del pedido primero (lo cotizó el operador con este
    // courier); el pedido explícito del request solo aplica si coincide
    // (conflicto → BadRequestException 400 dentro de assignCarrier).
    const persistedCarrier = await loadPersistedCarrier(this.prisma, order.id);
    // Portado de main 91033bf: la modalidad operativa persistida manda sobre
    // la del request (un RT 49/51 cambiado a envío ya no clasifica recojo).
    const persistedDeliveryMode =
      (await loadPersistedDeliveryMode(this.prisma, order.id)) ?? order.delivery_mode ?? null;
    const carrier = assignCarrier(
      {
        ...order,
        shipping_carrier: persistedCarrier,
        delivery_mode: persistedDeliveryMode,
      },
      requestedCarrier,
    );

    // Bulto POR ENVÍO (T26): la caja que se declara a la courier sale de la
    // tier COTIZADA del pedido (quote_bulto → «Caja M» → 20×25×15 cm/0.8 kg).
    // Sin tier → undefined: el adaptador cae en su constante actual.
    const quoteBulto = await loadQuoteBulto(this.prisma, order.id);
    const shipmentPackage = resolveShalomPackageForTier(quoteBulto);

    if (carrier === 'recojo') {
      throw new BadRequestException(
        `${orderNumber} es recojo en tienda: no lleva guía de courier.`,
      );
    }

    // Remitente REAL (FUSE_SENDER_*): guard ANTES de cualquier llamada externa
    // (courier ni Shopify). Sin config completa NO se emite — jamás un remitente
    // de relleno (incidente guía real 46003610-26: FUSE APPAREL / RUC de dev).
    const { identity: sender, missing: senderMissing } = resolveSenderIdentity();
    if (!sender) {
      throw new BadRequestException(senderConfigErrorMessage(senderMissing));
    }

    // Dirección real del destinatario (fuente: Shopify). Para Olva es
    // obligatoria; para Shalom (entrega en agencia) es complementaria.
    let delivery: EmissionDeliveryDetails | null = null;
    try {
      delivery = await this.detailsProvider.getDetails(order);
    } catch (err: any) {
      if (carrier === 'olva') {
        return { success: false, carrier, error: err.message };
      }
      this.logger.warn(
        `[${carrier.toUpperCase()}] Detalles de entrega no disponibles para ${orderNumber}: ${err.message}`,
      );
    }

    const overrideUbigeoId = String(override?.ubigeoId ?? '').trim();
    const overrideCargoFlag = String(override?.cargoFlag ?? '').trim();
    const overrideAddress = String(override?.destinationAddress ?? '').trim();
    if (overrideAddress && carrier === 'olva') {
      try {
        // Escritura 100% tipada (§4.2): `customer_address` es columna
        // dropeada; la dirección corregida vive en `destination.address`.
        await this.writeTypedStateTx(order.id, {
          groups: ['destination'],
          values: { destination: { address: overrideAddress } },
        });
      } catch {
        // Columna opcional en esquemas antiguos
      }
    }
    let persistedCustomerPhone: string | null = null;
    let persistedCustomerAddress: string | null = null;
    let persistedCustomerDistrict: string | null = null;
    let persistedCustomerProvince: string | null = null;
    try {
      // Teléfono: keep-list — se sigue escribiendo/leyendo en `orders_journal`
      // (y es la única fuente VIVA: update-customer lo edita ahí).
      // Dirección/distrito/provincia: §4.2 — salen del satélite tipado (la
      // verdad viva desde la Fase 4; las columnas dropeadas ya no se leen).
      const phoneRows: any[] = await this.prisma.$queryRaw`
        SELECT customer_phone
          FROM orders_journal
         WHERE id = ${order.id}::uuid
      `;
      const rawPhone = String(phoneRows?.[0]?.customer_phone ?? '').trim();
      const journal = await this.prisma.orderJournal.findFirst({
        where: { id: order.id },
        select: { salesId: true },
      });
      const typed = journal
        ? await this.prisma.order.findUnique({
            where: { salesId: journal.salesId },
            select: { shipment: { select: { destination: true } } },
          })
        : null;
      const destination: any = typed?.shipment?.destination ?? null;
      const rawAddr = String(destination?.address ?? '').trim();
      const rawDist = String(destination?.district ?? '').trim();
      const rawProv = String(destination?.province ?? '').trim();
      if (rawPhone) persistedCustomerPhone = rawPhone;
      if (rawAddr) persistedCustomerAddress = rawAddr;
      if (rawDist) persistedCustomerDistrict = rawDist;
      if (rawProv) persistedCustomerProvince = rawProv;
    } catch {
      persistedCustomerPhone = null;
    }
    const effectiveReceiverPhone =
      normalizePeruMobilePhone(persistedCustomerPhone) ||
      normalizePeruMobilePhone(delivery?.receiverPhone) ||
      '';

    const effectiveStreet = overrideAddress || persistedCustomerAddress || delivery?.street || '';
    const effectiveCity = persistedCustomerDistrict || delivery?.city || '';
    const effectiveProvince = persistedCustomerProvince || delivery?.province || '';
    const details: OlvaEmissionDetails | null =
      delivery || (carrier === 'olva' && effectiveStreet && overrideUbigeoId)
        ? {
            destination: {
              street: effectiveStreet,
              reference: delivery?.reference || '',
              ...(delivery?.addressCard ? { addressCard: delivery.addressCard } : {}),
              ...(typeof delivery?.latitude === 'number'
                ? { latitude: delivery.latitude }
                : {}),
              ...(typeof delivery?.longitude === 'number'
                ? { longitude: delivery.longitude }
                : {}),
              deliveryType: delivery?.deliveryType || 'D',
              ...(overrideUbigeoId
              ? { ubigeoId: overrideUbigeoId }
              : delivery?.ubigeoId
                ? { ubigeoId: delivery.ubigeoId }
                : {}),
            ...(overrideCargoFlag || delivery?.cargoFlag
              ? { cargoFlag: overrideCargoFlag || delivery?.cargoFlag }
              : overrideUbigeoId
                ? { cargoFlag: '1' }
                : {}),
            ...(delivery?.polygon ? { polygon: delivery.polygon } : {}),
            // T28 — ciudad/provincia REALES: con ellas el registro resuelve el
            // ubigeo desde su catálogo si la geocodificación no lo devuelve.
            ...(effectiveCity ? { city: effectiveCity } : {}),
            ...(effectiveProvince ? { province: effectiveProvince } : {}),
          },
          ...(effectiveReceiverPhone ? { receiverPhone: effectiveReceiverPhone } : {}),
          ...(delivery?.receiverEmail ? { receiverEmail: delivery.receiverEmail } : {}),
          // REGLA FUSE: Olva = envío a DOMICILIO → NO EXISTEN PIN. Este
          // `details` viaja SOLO al adaptador Olva, por eso NUNCA se incluye
          // `pin` (ni updatePin en el registro, ni securityCode de vuelta).
          // Régimen PREPAGADO obligatorio (regla FUSE 21/11/2026)
          paymentModality: 'STORE',
        }
      : null;

    // --- CLAVE MANUAL PARA SHALOM ------------------------------------------
    // La clave es obligatoria al emitir Shalom: el operador la ingresa manualmente
    // en el panel. No se deriva del DNI ni se inventa.
    const shalomClave = String(override?.shalomClave ?? '').trim();
    if (carrier === 'shalom') {
      if (!shalomClave) {
        throw new BadRequestException(
          `SHALOM_CLAVE_REQUIRED: la clave de 4 dígitos es obligatoria para emitir la guía de ${orderNumber}. ` +
          'Es la clave que el operador registra manualmente en Shalom (distinta del código de guía). ' +
          'Teclea la clave en el panel antes de confirmar la emisión.',
        );
      }
      if (!isValidShalomPin(shalomClave)) {
        throw new BadRequestException(
          `SHALOM_CLAVE_INVALID: la clave «${shalomClave}» no cumple la regla de Shalom ` +
          '(4 dígitos, no todos iguales, no consecutivos, no año 1900-2100).',
        );
      }
    }
    // pickupCode es el código de recojo EN AGENCIA (concepto Shalom): para
    // Olva (domicilio) no existe, así que jamás se manda en su emisión.
    const pickupCode =
      carrier === 'shalom' ? shalomClave : undefined;

    // --- ORIGEN y DESTINO Shalom -------------------------------------------
    // Origen: si viene en el request (532 MegaPlaza Independencia o 588 Calle A
    // con Av. Industrial), se valida como entero positivo y se envía; si no,
    // default 532 (override por SHALOM_ORIGIN_AGENCY_ID).
    if (override?.originAgencyId !== undefined && override?.originAgencyId !== null) {
      if (
        typeof override.originAgencyId !== 'number' ||
        !Number.isInteger(override.originAgencyId) ||
        override.originAgencyId <= 0
      ) {
        throw new BadRequestException(
          'SHALOM_INVALID_ORIGIN_AGENCY: originAgencyId debe ser un entero positivo.',
        );
      }
    }
    const originAgencyId = override?.originAgencyId || resolveShalomOriginAgencyId();

    // Destino: se resuelve con el CATÁLOGO REAL de agencias a partir de la
    // dirección real de la orden (referencia Shalom explícita → distrito →
    // provincia). NUNCA por índice de lista. Si la ciudad tiene múltiples
    // sedes Shalom sin confirmación explícita (override ni hint unívoco), no
    // se cae al fallback por coordenadas y la emisión falla honestamente con 400.
    const shalomAgencyHint =
      carrier === 'shalom'
        ? extractShalomAgencyHint(delivery?.reference, delivery?.street, delivery?.addressCard)
        : null;
    const destinationCandidates = [shalomAgencyHint, delivery?.city, delivery?.province]
      .map((value) => String(value ?? '').trim())
      .filter(Boolean);
    const isAmbiguousShalomCity =
      carrier === 'shalom' &&
      countShalomDestinationAgencies(delivery?.city || delivery?.province) > 1;
    const overrideAgencyId =
      typeof override?.destinationAgencyId === 'number' &&
      Number.isInteger(override.destinationAgencyId) &&
      override.destinationAgencyId > 0
        ? override.destinationAgencyId
        : null;

    if (carrier === 'shalom' && overrideAgencyId !== null) {
      const valid = loadShalomAgencies().some(
        (a) => a.id === overrideAgencyId && a.isDestination === true,
      );
      if (!valid) {
        throw new BadRequestException(
          `SHALOM_INVALID_DESTINATION_AGENCY: la agencia Shalom #${overrideAgencyId} no existe o no admite entregas destino.`,
        );
      }
    }

    const destinationAgencyId =
      (carrier === 'shalom' && overrideAgencyId !== null ? overrideAgencyId : null) ??
      (carrier === 'shalom'
        ? resolveShalomAgencyId({
            agencyHint: shalomAgencyHint,
            street: effectiveStreet,
            city: effectiveCity,
            province: effectiveProvince,
            deliveryAddress: delivery?.addressCard,
          })
        : destinationCandidates
            .map((text) => assignShalomAgencyId(text))
            .find((id) => id !== null) ?? null) ??
      (!isAmbiguousShalomCity &&
      typeof delivery?.latitude === 'number' &&
      typeof delivery?.longitude === 'number'
        ? findNearestShalomAgencyByCoords(
            delivery.latitude,
            delivery.longitude,
            25,
            delivery.province ?? null,
          )?.id ?? null
        : null);

    if (carrier === 'shalom' && destinationAgencyId === null) {
      throw new BadRequestException(
        `No se encontró una agencia Shalom para el destino ${
          destinationCandidates.join(' · ') ||
          '(la orden no tiene dirección de envío)'
        }. Sin una agencia Shalom válida no se emite la guía: FUSE no adivina el destino. ` +
          `Revisa la dirección real de la orden en Shopify o registra la guía manualmente.`,
      );
    }

    const input: CreateShipmentInput = {
      senderDocument: sender.document,
      senderPhone: sender.phone,
      receiverDocument: order.customerDniRuc,
      receiverFullName: order.customerName,
      receiverPhone: effectiveReceiverPhone,
      originAgencyId,
      // Olva no usa este id en su flujo real (resuelve el destino con la
      // dirección/ubigeo reales): se pasa 0 cuando Shalom no lo resuelve.
      destinationAgencyId: destinationAgencyId ?? 0,
      contentDescription: CONTENT_DESCRIPTION,
      declaredValuePen: Number(order.grossTotalPen) || 0,
      packageCount: 1,
      serviceType: 'EXPRESS',
      // Flete: REMITENTE (pagado en web/tienda) o DESTINO (cliente paga al recoger en agencia)
      paymentType: override?.payAtDestination ? 'DESTINO' : 'REMITENTE',
      insurance: false,
      ...(pickupCode ? { pickupCode } : {}),
      // Caja real de ESTE envío (null cuando no hay tier cotizada)
      ...(shipmentPackage ? { package: shipmentPackage } : {}),
    };

    // UNA guía por pedido. Sin este freno, un doble clic en «Confirmar» (o dos
    // pestañas abiertas sobre el mismo pedido) deja DOS guías reales en la
    // courier: dos envíos facturables para un solo pedido. Se corta ANTES de
    // tocar la courier, con un error explícito (fail closed).
    const persistedGuide = await loadPersistedGuideState(this.prisma, order.id);
    if (persistedGuide.guideNumber) {
      throw new BadRequestException(
        `GUIDE_ALREADY_EMITTED: el pedido ${orderNumber} ya tiene la guía ${persistedGuide.guideNumber} (${persistedGuide.carrier ?? carrier}). No se emite una segunda guía: anula la anterior en la courier o registra la nueva por el canal manual.`,
      );
    }

    let result: OlvaCreateShipmentResult;
    if (carrier === 'olva') {
      if (!details) {
        return {
          success: false,
          carrier,
          error:
            'OLVA_DETAILS_UNAVAILABLE: sin dirección real del destinatario no se emite la guía a domicilio.',
        };
      }
      result = await this.olva.createShipmentWithDetails(input, details);
    } else {
      result = (await this.shalom.createShipment(
        input,
      )) as OlvaCreateShipmentResult;
    }

    if (!result.success) {
      const error = result.error || 'La courier no devolvió una emisión exitosa';
      // T21 — sin categoría utilizable para la ruta: 400 honesto que nombra el
      // paquete vs. los límites del catálogo y lo que las agencias admiten
      // (nunca se elige una categoría que el portal rechazará).
      if (
        error.startsWith('SHALOM_PACKAGE_EXCEEDS_CATALOG') ||
        error.startsWith('SHALOM_CATEGORY_NOT_ALLOWED') ||
        // Celular del destinatario con formato que el registro de Olva no
        // acepta: 400 honesto con el nombre de la variable, sin crear carrito.
        error.startsWith('OLVA_RECEIVER_PHONE_INVALID') ||
        // Remitente sin configurar: mismo patrón de 400 honesto (el adaptador
        // lo devuelve cuando alguien lo invoca fuera de este flujo).
        isSenderConfigError(error)
      ) {
        throw new BadRequestException(error);
      }
      // Sin persistir, sin inventar guía: el operador usa el registro manual.
      return { success: false, carrier, error };
    }

    let saved: Awaited<ReturnType<typeof persistGuideRecord>> = null;
    let persisted = true;
    let persistWarning: string | undefined;
    try {
      // OSE id real (Shalom lo devuelve en envia_ya/service_order/save): se
      // persiste para volver a pedir el rótulo/ticket con un token fresco.
      const oseId = result.oseId ?? null;
      // Documento de la courier: en Shalom se guarda la DESCARGA PROXIADA por
      // nuestra API (nunca la URL firmada con token: caduca y expondría el
      // token en la base y en pantalla). Olva conserva su PDF/data-URI real.
      const documentUrl =
        carrier === 'shalom'
          ? oseId
            ? `/api/shipping/shipments/${orderNumber}/courier-document`
            : (result.documentUrl ?? result.labelUrl ?? null)
          : (result.documentUrl ?? null);
      saved = await persistGuideRecord(this.prisma, {
        orderId: order.id,
        carrier,
        guideNumber: result.guideNumber,
        // Olva = domicilio → SIN PIN: shipping_security_code queda NULL aunque
        // la respuesta traiga un securityCode (el mapper jamás lo expondría).
        securityCode: carrier === 'olva' ? null : (result.securityCode ?? null),
        shalomClave:
          carrier === 'olva' ? null : ((result as any).shalomClave ?? shalomClave),
        documentUrl,
        source: 'courier_api',
        oseId,
      });
    } catch (err: any) {
      // La courier YA emitió: jamás se pierde la guía por un fallo local.
      persisted = false;
      persistWarning = `GUIDE_NOT_PERSISTED: ${err.message}`;
      this.logger.error(
        `[${carrier.toUpperCase()}] Guía ${result.guideNumber} emitida pero no persistida para ${orderNumber}: ${err.message}`,
      );
    }

    await this.audit.write({
      userId: user?.id ?? null,
      actorRole: user?.role || 'UNKNOWN',
      actionCode: 'GUIDE_EMITTED',
      targetRef: order.id,
      payloadDiff: {
        orderNumber,
        carrier,
        guideNumber: result.guideNumber,
        costPen: result.costPen,
        paymentMode: 'PREPAID',
        emissionSource: 'courier_api',
      },
    });

    this.logger.log(
      `[${carrier.toUpperCase()}] Guía ${result.guideNumber} emitida para ${orderNumber} por ${user?.email || 'sistema'}`,
    );

    return {
      success: true,
      carrier,
      guideNumber: saved?.shipping_guide_number ?? result.guideNumber,
      securityCode:
        carrier === 'olva'
          ? undefined
          : (saved?.shipping_security_code ?? result.securityCode ?? undefined),
      documentUrl: saved?.shipping_document_url ?? result.documentUrl ?? undefined,
      shalomClave:
        carrier === 'olva'
          ? undefined
          : (saved?.shipping_shalom_clave ?? (result as any).shalomClave ?? shalomClave ?? undefined),
      costPen: result.costPen,
      emissionSource: saved?.shipping_emission_source || 'courier_api',
      paymentMode: 'PREPAID',
      persisted: persisted,
      ...(persistWarning ? { warning: persistWarning } : {}),
      orderNumber,
    };
  }
}
