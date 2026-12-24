/**
 * Emisión de guías Olva (G-06): ruta legacy `POST /shipments` y flujo
 * PREPAGADO del registro oficial (carrito → origen → quién paga → ítem →
 * pago → preventa → rótulo), con las reglas FUSE de remitente REAL y
 * política anti-DESTINATION. El adaptador delega sin cambiar su API.
 */
import { Logger } from '@nestjs/common';
import { CreateShipmentInput, CreateShipmentResult } from '../../ports/shipping.port';
import {
  OlvaPaymentModality,
  OlvaRegistryOrigin,
  OlvaRegistryPort,
} from './olva-registry.client';
import { OlvaHttpClient, parseRemitoAnio } from './olva-tracking';
import {
  OLVA_RECEIVER_PHONE_INVALID,
  normalizeOlvaMobilePhone,
} from './olva-phone';
import {
  resolveSenderIdentity,
  senderConfigErrorMessage,
} from '../../config/fuse-sender-identity';
import { DocumentStoragePort } from '../../ports/document-storage.port';
import {
  assertNoDataUri,
  buildShippingDocReference,
} from '../../infrastructure/document-storage.service';

/**
 * Enmascara un documento para poder mencionarlo en un log SIN exponer PII:
 * el log conserva la trazabilidad (últimos 2 dígitos) sin el dato completo.
 */
function maskDocument(value: string): string {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length >= 2 ? `***${digits.slice(-2)}` : '***';
}

export interface OlvaCreateShipmentResult extends CreateShipmentResult {
  /** PDF del rótulo/voucher en data-URI (o URL si la courier lo devuelve como enlace) */
  documentUrl?: string;
  /** Sede Olva de origen usada en la emisión (trazabilidad interna del registro) */
  originHeadquarterId?: string;
  /** Etiqueta de origen visible en FUSE Control (siempre OLVA LIMA (Independencia) para el origen por defecto, jamás LURIN) */
  originLabel?: string;
  /** Modalidad de pago usada — siempre PREPAGADA (STORE/ONLINE), jamás DESTINATION */
  paymentModality?: OlvaPaymentModality;
  /** Costo del flete calculado por la courier (S/) */
  freightPen?: number;
}

/**
 * Detalles extendidos de emisión que el puerto canónico no modela
 * (dirección real del destinatario, sede de origen, modalidad de pago…).
 */
export interface OlvaEmissionDetails {
  /**
   * El remitente NO se pasa por aquí: identidad REAL SOLO desde FUSE_SENDER_*
   * (ver shared/config/fuse-sender-identity) — nunca un nombre/RUC/teléfono
   * de relleno.
   */
  destination?: {
    ubigeoId?: string; // si falta, se resuelve vía geocodificación del registro
    street: string;
    reference: string;
    addressCard?: string;
    latitude?: number;
    longitude?: number;
    deliveryType?: 'D' | 'O';
    cargoFlag?: string;
    polygon?: string;
    officeId?: string;
    /** T28 — distrito/provincia REALES de la orden: con ellos el registro
     *  resuelve el ubigeo desde su catálogo cuando la geocodificación no
     *  lo devuelve (nunca se inventa un destino). */
    city?: string;
    province?: string;
  };
  originHeadquarter?: OlvaRegistryOrigin;
  /** PREPAGADO por defecto. DESTINATION está prohibido por regla FUSE. */
  paymentModality?: OlvaPaymentModality;
  /** Teléfono del destinatario si el emisor lo conoce (no está en el puerto canónico) */
  receiverPhone?: string;
  articleId?: number;
  weightKg?: number;
  dimensionsCm?: { width: number; height: number; length: number };
  pin?: string;
  receiverEmail?: string;
}

/**
 * Etiqueta de origen visible en FUSE Control para despachos Olva (S4).
 * Operaciones registra y despacha en Independencia (ubigeo 150112 — OLVA LIMA).
 * Nunca se expone «LURIN» como origen en la UI ni en metadatos visibles de FUSE.
 */
export const OLVA_ORIGIN_DISPLAY_LABEL = 'OLVA LIMA (Independencia)';

/**
 * Sede por defecto para flete PREPAGADO (`STORE`) en el registro oficial Olva:
 * bajo el capó se conserva `headquarterId: '133'` porque en Lima Metropolitana
 * la API del registro solo habilita `STORE` ("Pago en tienda") en la sede 133;
 * la Sede Lima (`43`) solo ofrece `ONLINE` (tarjeta) o `DESTINATION` (prohibido
 * por regla FUSE).
 *
 * Para la UI y metadatos de FUSE Control siempre se expone
 * `OLVA_ORIGIN_DISPLAY_LABEL` (`OLVA LIMA (Independencia)`), jamás `LURIN`.
 */
const DEFAULT_PREPAID_ORIGIN: OlvaRegistryOrigin = {
  headquarterId: '133',
  ubigeoId: '1410',
  headquarterName: 'SEDE LURIN - AGENTE PUNTA HERMOSA',
  address: 'JR BOLOGNESI NRO 398',
  ubigeo: 'LIMA - LIMA - LURIN',
  name: 'LURIN',
  showInsuranceOption: true,
};

/**
 * Resuelve la etiqueta de origen visible para FUSE Control a partir de la sede
 * de origen usada en la emisión. Cuando se usa el origen por defecto (o una
 * sede técnica de Lurín exigida por `STORE`), siempre devuelve
 * `OLVA LIMA (Independencia)` para que la UI jamás muestre `LURIN`.
 */
export function resolveOlvaOriginDisplayLabel(origin?: OlvaRegistryOrigin): string {
  if (!origin) return OLVA_ORIGIN_DISPLAY_LABEL;
  const isTechnicalLurinOrigin =
    origin.headquarterId === DEFAULT_PREPAID_ORIGIN.headquarterId ||
    /\bLURIN\b/i.test(`${origin.name ?? ''} ${origin.headquarterName ?? ''} ${origin.ubigeo ?? ''}`);
  if (isTechnicalLurinOrigin) {
    return OLVA_ORIGIN_DISPLAY_LABEL;
  }
  return origin.headquarterName?.trim() || origin.name?.trim() || OLVA_ORIGIN_DISPLAY_LABEL;
}

const DEFAULT_ARTICLE_ID = 227; // ROPA Y ACCESORIOS (catálogo oficial Olva)

export async function emitOlvaShipment(
  httpClient: OlvaHttpClient | undefined,
  registry: OlvaRegistryPort | undefined,
  logger: Logger,
  input: CreateShipmentInput,
): Promise<CreateShipmentResult> {
  // Ruta real preferida: registro oficial de envíos Olva (flujo de carrito).
  if (registry) {
    // El registro tiene su PROPIO guard de remitente (createShipmentWithDetails).
    return emitOlvaShipmentWithDetails(registry, logger, input, {});
  }
  if (!httpClient) {
    return {
      success: false,
      trackingNumber: '',
      guideNumber: '',
      costPen: 0,
      error:
        'OLVA_CLIENT_UNAVAILABLE: no hay cliente de emisión configurado. No se fabrican guías (0 datos mockeados).',
    };
  }
  // Remitente REAL (FUSE_SENDER_*): guard ANTES de la primera petición —
  // sin configurar NO se llama a la courier (cero remitente inventado).
  const { identity: senderIdentity, missing: senderMissing } = resolveSenderIdentity();
  if (!senderIdentity) {
    return {
      success: false,
      trackingNumber: '',
      guideNumber: '',
      costPen: 0,
      error: senderConfigErrorMessage(senderMissing),
    };
  }
  try {
    logger.log(
      `[OLVA] Emitiendo guía → Agencia ${input.destinationAgencyId}`,
    );

    // Régimen de pago PREPAGADO (regla FUSE 21/11/2026): el flete ya lo cobró
    // la tienda online y lo paga la empresa en la courier. Jamás DESTINATION.
    if ((input.paymentType || 'PREPAID') === 'DESTINATION') {
      return {
        success: false,
        trackingNumber: '',
        guideNumber: '',
        costPen: 0,
        error:
          'FUSE_PREPAID_POLICY: payment_mode DESTINATION prohibido — el flete está prepagado en la tienda online y lo paga la empresa en la courier.',
      };
    }

    const payload = {
      carrier: 'olva',
      origin_agency_id: String(input.originAgencyId),
      destination_agency_id: String(input.destinationAgencyId),
      sender: {
        // Identidad SOLO de FUSE_SENDER_* (nunca del input del caller)
        document_number: senderIdentity.document,
        phone: senderIdentity.phone,
      },
      recipient: {
        document_number: input.receiverDocument,
        name: input.receiverFullName,
        phone: input.receiverPhone,
      },
      packages: [
        {
          content_description: input.contentDescription,
          declared_value_pen: input.declaredValuePen,
          packages: input.packageCount,
        },
      ],
      payment_mode: input.paymentType || 'PREPAID',
      pickup_code: input.pickupCode,
    };

    const response = await httpClient.post<any>('/shipments', payload);

    if (response?.success) {
      const rawGuide = response.guide_number || response.tracking_number || response.data?.guide_number;
      // Sin número de guía devuelto NO hay nada que registrar: jamás se
      // completa un Remito-Año con dígitos aleatorios (era una guía falsa).
      if (!rawGuide) {
        return {
          success: false,
          trackingNumber: '',
          guideNumber: '',
          costPen: 0,
          error:
            'OLVA_NO_GUIDE_NUMBER: la courier confirmó la emisión pero NO devolvió el número de guía: ' +
            'no se registra una guía inventada. Revisa la extranet de Olva antes de reintentar (la emisión pudo quedar hecha).',
        };
      }

      const rawCost = response.cost ?? response.costPen ?? response.data?.cost;
      const cost = Number(rawCost);
      // Sin costo devuelto NO se guarda precio: nunca S/ 16.00 de relleno.
      if (!Number.isFinite(cost) || cost < 0) {
        return {
          success: false,
          trackingNumber: '',
          guideNumber: '',
          costPen: 0,
          error:
            `OLVA_NO_COST: la courier no devolvió el costo del flete de la guía ${rawGuide}: ` +
            'no se guarda un precio inventado. Consulta el costo real en la extranet de Olva.',
        };
      }

      const { remito, anio } = parseRemitoAnio(String(rawGuide));
      const formattedGuide = `${remito}-${anio.slice(-2)}`;

      return {
        success: true,
        trackingNumber: response.tracking_number || formattedGuide,
        guideNumber: response.guide_number || formattedGuide,
        costPen: cost,
        voucherUrl: response.voucher_url || response.voucherUrl || response.data?.voucher_url,
        labelUrl: response.label_url || response.labelUrl || response.data?.label_url,
        securityCode: input.pickupCode || response.security_code || response.data?.security_code,
        oseId: response.ose_id ? Number(response.ose_id) : undefined,
        series: response.series || anio.slice(-2),
      };
    }

    return {
      success: false,
      trackingNumber: '',
      guideNumber: '',
      costPen: 0,
      error: response?.message || response?.error || 'Error al emitir guía en Olva Courier',
    };
  } catch (err: any) {
    logger.error(`[OLVA] Error emitiendo guía: ${err.message}`);
    return {
      success: false,
      trackingNumber: '',
      guideNumber: '',
      costPen: 0,
      error: err.message,
    };
  }
}

/**
 * Emisión REAL contra el registro oficial de envíos Olva
 * (service-registro-envios-prod.olvacourier.com).
 *
 * Régimen de pago: siempre PREPAGADO (`STORE` = el remitente paga el flete
 * al entregar el paquete en la tienda/agente de origen, u `ONLINE`).
 * `DESTINATION` está PROHIBIDO: el flete ya se cobró al cliente en la tienda
 * online y el equipo de Samir lo paga en la courier — el destinatario nunca
 * paga al recibir (corrección FUSE 21/11/2026).
 */
export async function emitOlvaShipmentWithDetails(
  registry: OlvaRegistryPort | undefined,
  logger: Logger,
  input: CreateShipmentInput,
  details: OlvaEmissionDetails,
  /** Fase 1 (DB-02): storage de rótulos; sin él no se persiste ningún PDF. */
  docs?: DocumentStoragePort,
): Promise<OlvaCreateShipmentResult> {
  const paymentModality: OlvaPaymentModality = details.paymentModality || 'STORE';
  if (paymentModality === 'DESTINATION') {
    const msg =
      'FUSE_PREPAID_POLICY: paymentMode DESTINATION prohibido — el flete está prepagado en la tienda online y lo paga la empresa en la courier; el destinatario nunca paga.';
    logger.error(`[OLVA] ${msg}`);
    return {
      success: false,
      trackingNumber: '',
      guideNumber: '',
      costPen: 0,
      error: msg,
    };
  }
  if (!registry) {
    return {
      success: false,
      trackingNumber: '',
      guideNumber: '',
      costPen: 0,
      error: 'OLVA_REGISTRY_UNAVAILABLE: cliente del registro oficial no inyectado.',
    };
  }

  let cartId = '';
  try {
    const [firstNames, ...rest] = input.receiverFullName.trim().split(/\s+/);
    const lastName = rest.join(' ') || '';

    // Celular del destinatario: el registro de Olva exige nueve dígitos
    // que empiecen por 9. Se normaliza y valida ANTES de crear el carrito
    // (si no, el portal responde 422 después de haber creado el carrito).
    const receiverPhone = normalizeOlvaMobilePhone(
      input.receiverPhone ?? (details as { receiverPhone?: string }).receiverPhone,
    );
    if (!receiverPhone) {
      return {
        success: false,
        trackingNumber: '',
        guideNumber: '',
        costPen: 0,
        error: `${OLVA_RECEIVER_PHONE_INVALID}: el celular del destinatario debe tener nueve dígitos y comenzar con 9 (el registro de Olva no acepta otro formato).`,
      };
    }

    // Remitente REAL (FUSE_SENDER_*): guard ANTES del primer call al
    // registro oficial (cero llamadas con un remitente inventado).
    const { identity: senderIdentity, missing } = resolveSenderIdentity();
    if (!senderIdentity) {
      throw new Error(senderConfigErrorMessage(missing));
    }
    const sender = {
      // Tipo de documento DERIVADO del documento real configurado (nunca inventado)
      documentType: /^\d{8}$/.test(senderIdentity.document) ? 'DNI' : 'RUC',
      documentNumber: senderIdentity.document,
      firstNames: senderIdentity.name,
      lastName: senderIdentity.lastName,
      phone: senderIdentity.phone,
    };

    logger.log(
      `[OLVA][registry] Emitiendo guía PREPAGADA (${paymentModality}) · documento ${maskDocument(input.receiverDocument)}`,
    );

    // 1) Carrito con el remitente
    const cart = await registry.createCart(sender);
    cartId = String(cart.session_id || '');
    if (!cartId) throw new Error('OLVA_REGISTRY: respuesta de carrito sin session_id');

    // 2) Sede de origen (habilita la modalidad de pago prepagada)
    await registry.setOrigin(cartId, details.originHeadquarter || DEFAULT_PREPAID_ORIGIN);

    // 3) Quién paga el flete — PREPAGADO (nunca DESTINATION)
    await registry.setWhoPays(cartId, paymentModality);

    // 4) Ítem: destinatario + destino + contenido
    let destination = details.destination;
    if (!destination || !destination.street) {
      throw new Error(
        'OLVA_DESTINATION_REQUIRED: falta la dirección real del destinatario para entrega a domicilio.',
      );
    }
    const cleanReference = sanitizeOlvaReference(destination.reference, destination.city);
    if (cleanReference.length < 3) {
      throw new Error(
        'OLVA_REFERENCE_REQUIRED: la entrega a domicilio requiere una referencia de al menos tres caracteres (dirección2 o distrito reales de la orden).',
      );
    }
    destination = { ...destination, reference: cleanReference };
    if (!destination.ubigeoId) {
      const resolved = await registry.resolveDestination(
        destination.street,
        destination.reference,
        {
          city: destination.city,
          province: destination.province,
          addressCard: destination.addressCard,
          latitude: destination.latitude,
          longitude: destination.longitude,
        },
      );
      destination = { ...destination, ...resolved };
    }

    const item: any = {
      whoReceive: {
        documentType: /^\d{8}$/.test(input.receiverDocument) ? 'DNI' : 'CE',
        documentNumber: input.receiverDocument,
        firstNames: firstNames || input.receiverFullName,
        lastName,
        phone: receiverPhone,
      },
      destination: {
        ubigeoId: destination.ubigeoId!,
        street: destination.street,
        reference: destination.reference,
        addressCard: destination.addressCard,
        latitude: destination.latitude,
        longitude: destination.longitude,
        deliveryType: destination.deliveryType || 'D',
        cargoFlag: destination.cargoFlag,
        polygon: destination.polygon,
        officeId: destination.officeId,
      },
      whatSend: {
        shipmentType: 2,
        weight: details.weightKg ?? 0.8,
        fragile: false,
        height: details.dimensionsCm?.height ?? 8,
        width: details.dimensionsCm?.width ?? 25,
        length: details.dimensionsCm?.length ?? 30,
        articleId: details.articleId ?? DEFAULT_ARTICLE_ID,
        declaredValue: input.declaredValuePen,
        sizeId: null,
        customSize: true,
        insuranceAccepted: false,
      },
    };
    await registry.addItem(cartId, item);

    // 5) PIN de recojo (best-effort: el portal lo exige solo en entrega a
    //    oficina; en domicilio el endpoint puede no estar habilitado)
    let pinStored = false;
    if (details.pin) {
      try {
        await registry.updatePin(cartId, details.pin);
        pinStored = true;
      } catch (err: any) {
        logger.warn(`[OLVA][registry] PIN no persistido por la courier: ${err.message}`);
      }
    }

    // 6) Pago offline = el remitente (empresa) paga en la courier (PREPAGADO)
    await registry.createOfflinePayment(cartId);

    // 7) Estado del carrito → orden de preventa / guía
    let cartAfter = await registry.getCart(cartId);
    let presale: any = cartAfter?.data?.presale_result;
    if (!presale) {
      try {
        await registry.generatePresale(cartId);
        cartAfter = await registry.getCart(cartId);
        presale = cartAfter?.data?.presale_result;
      } catch (err: any) {
        logger.warn(`[OLVA][registry] presale/generate: ${err.message}`);
      }
    }

    const pr = presale || {};
    // El registro publica el Remito-Año en `remitos` ("46003608-26--");
    // nroPedidoPreventa es el interno de preventa, NO la guía.
    const remito = String(pr.remitos ?? '')
      .split('--')
      .map((s) => s.trim())
      .filter(Boolean)[0];
    const guideNumber = String(
      pr.guia ||
        pr.numero_guia ||
        pr.tracking_number ||
        remito ||
        pr.nroPedidoPreventa ||
        cartAfter?.data?.nroPedidoPreventa ||
        '',
    );
    if (!guideNumber) {
      return {
        success: false,
        trackingNumber: '',
        guideNumber: '',
        costPen: 0,
        paymentModality,
        originHeadquarterId:
          details.originHeadquarter?.headquarterId || DEFAULT_PREPAID_ORIGIN.headquarterId,
        originLabel: resolveOlvaOriginDisplayLabel(details.originHeadquarter),
        error: `OLVA_NO_GUIDE: la courier no devolvió número de guía tras la emisión (cart ${cartId}). Respuesta: ${JSON.stringify(pr).slice(0, 300)}`,
      };
    }

    // 8) Documento (rótulo PDF) — Fase 1 (DB-02): el binario vive en el
    // storage y la columna solo recibe la referencia `shipping-docs/{key}`;
    // jamás se construye un data: URI para persistir.
    let documentUrl: string | undefined;
    try {
      const label = await registry.downloadLabel(cartId);
      if (label?.pdf_base64) {
        if (docs) {
          try {
            const stored = await docs.savePdf(
              guideNumber,
              Buffer.from(label.pdf_base64, 'base64'),
            );
            documentUrl = buildShippingDocReference(stored.storageKey);
            assertNoDataUri(documentUrl, 'shipping_document_url');
          } catch (err: any) {
            logger.error(`[OLVA][registry] rótulo no persistido (storage): ${err.message}`);
          }
        } else {
          logger.error(
            '[OLVA][registry] DOCUMENT_STORAGE_UNAVAILABLE: rótulo PDF descartado (sin storage inyectado); ' +
              'no se persiste data: URI en la base.',
          );
        }
      } else if (label && (label as any).url) {
        documentUrl = String((label as any).url);
        assertNoDataUri(documentUrl, 'shipping_document_url');
      }
    } catch (err: any) {
      logger.warn(`[OLVA][registry] rótulo no disponible: ${err.message}`);
    }

    const costPen = Number(cartAfter?.data?.pricing?.total ?? 0);
    const securityCode =
      (pinStored && details.pin) || cartAfter?.data?.pin || pr.pin
        ? String(details.pin || cartAfter?.data?.pin || pr.pin)
        : undefined;

    return {
      success: true,
      trackingNumber: guideNumber,
      guideNumber,
      costPen,
      securityCode,
      documentUrl,
      paymentModality,
      originHeadquarterId:
        details.originHeadquarter?.headquarterId || DEFAULT_PREPAID_ORIGIN.headquarterId,
      originLabel: resolveOlvaOriginDisplayLabel(details.originHeadquarter),
      freightPen: costPen,
    };
  } catch (err: any) {
    logger.error(`[OLVA][registry] Error emitiendo guía: ${err.message}`);
    return {
      success: false,
      trackingNumber: '',
      guideNumber: '',
      costPen: 0,
      paymentModality,
      error: err.message,
      ...(err.status ? { oseId: undefined } : {}),
    };
  }
}

export async function emitOlvaShipmentBulk(
  httpClient: OlvaHttpClient | undefined,
  registry: OlvaRegistryPort | undefined,
  logger: Logger,
  orders: CreateShipmentInput[],
): Promise<{
  success: boolean;
  total: number;
  successful: number;
  failed: number;
  orders: Array<{
    index: number;
    success: boolean;
    guideNumber?: string;
    trackingNumber?: string;
    securityCode?: string;
    oseId?: number;
    error?: string;
  }>;
}> {
  const results: Array<{
    index: number;
    success: boolean;
    guideNumber?: string;
    trackingNumber?: string;
    securityCode?: string;
    oseId?: number;
    error?: string;
  }> = [];

  for (let i = 0; i < orders.length; i++) {
    const res = await emitOlvaShipment(httpClient, registry, logger, orders[i]);
    results.push({
      index: i,
      success: res.success,
      guideNumber: res.guideNumber,
      trackingNumber: res.trackingNumber,
      securityCode: res.securityCode,
      oseId: res.oseId,
      error: res.error,
    });
  }

  const successful = results.filter((r) => r.success).length;

  return {
    success: successful === orders.length,
    total: orders.length,
    successful,
    failed: orders.length - successful,
    orders: results,
  };
}

/**
 * Sanitizes Shopify address2 strings before printing them in Olva's REFERENCIA
 * label field. When checkout metadata is present (e.g.
 * "OLVA - DOMICILIO | -12.102668,-77.001574 | @user San borja"), keeps only the
 * clean coordinates; otherwise strips carrier prefixes and social handles and
 * falls back to the city/district when fewer than 3 characters remain.
 */
export function sanitizeOlvaReference(
  rawReference?: string | null,
  fallbackCity?: string | null,
): string {
  const raw = String(rawReference || '').trim();
  const city = String(fallbackCity || '').trim();
  if (!raw) return city;

  const coordMatch = raw.match(/(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/);
  const hasCheckoutNoise = /\bOLVA\b|\bSHALOM\b|\||@\w+/i.test(raw);
  if (coordMatch && hasCheckoutNoise) {
    return `${coordMatch[1]},${coordMatch[2]}`;
  }

  if (hasCheckoutNoise) {
    const cleaned = raw
      .split('|')
      .map((part) =>
        part
          .replace(/^\s*(?:OLVA|SHALOM)\s*[-:]\s*(?:DOMICILIO|AGENCIA|OFICINA)?\s*/i, '')
          .replace(/@[\w.]+/g, '')
          .replace(/\s+/g, ' ')
          .trim(),
      )
      .filter((part) => part.length >= 3)
      .join(' ')
      .trim();

    if (cleaned.length >= 3) return cleaned;
    return city;
  }

  return raw;
}
