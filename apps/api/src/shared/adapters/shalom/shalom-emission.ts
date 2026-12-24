/**
 * Emisión de guías Shalom (G-06): destinatario → catálogo → tarifa →
 * `POST /envia_ya/service_order/save` (prepagado, sin datos inventados),
 * catálogo de productos, restricciones por agencia y emisión masiva.
 * El adaptador `ShalomShippingAdapter` delega aquí sin cambiar su API.
 */
import { Logger } from '@nestjs/common';
import { CreateShipmentInput, CreateShipmentResult } from '../../ports/shipping.port';
import { ShalomHttpClient } from './shalom-http.client';
import {
  resolveSenderIdentity,
  senderConfigErrorMessage,
} from '../../config/fuse-sender-identity';
import { describeShape, findFieldBy, unwrapData } from './shalom-response';
import {
  SHALOM_DEFAULT_SWORN_DECLARATION,
  normalizePeruMobilePhone,
  resolveShalomPin,
  resolveShalomSwornDeclaration,
} from './shalom-portal-rules';
import {
  SHALOM_PACKAGE,
  ShalomPackage,
  ShalomProductSelection,
  allowedCategoryIds,
  checkAgencyPackageRestriction,
  extractProductList,
  orientPackageToLimits,
  selectShalomProduct,
} from './shalom-category';

interface EmissionCtx {
  httpClient: ShalomHttpClient;
  logger: Logger;
  dbg: (step: string, info: Record<string, unknown>) => void;
}

/** T18d — log de diagnóstico de forma (opt-in: SHALOM_EMISSION_DEBUG=1). */
const makeCtx = (httpClient: ShalomHttpClient, logger: Logger): EmissionCtx => ({
  httpClient,
  logger,
  dbg: (step, info) => {
    if (process.env.SHALOM_EMISSION_DEBUG !== '1') return;
    logger.log(`[SHALOM][DIAG] ${step} ${JSON.stringify(info)}`);
  },
});

/** Catálogo /envia_ya/products en crudo (lista plana, sea cual sea el envoltorio). */
export async function getShalomProductCatalog(
  httpClient: ShalomHttpClient,
  logger: Logger,
): Promise<{ success: boolean; products: any[]; message?: string }> {
  const ctx = makeCtx(httpClient, logger);
  try {
    const res = await ctx.httpClient.post<any>('/envia_ya/products', {});
    const list = extractProductList(res);
    ctx.dbg('envia_ya/products', {
      success: res?.success,
      message: String(res?.message ?? ''),
      data: describeShape(list),
    });
    return {
      success: Boolean(res?.success) && list.length > 0,
      products: list,
      ...(res?.success === false
        ? { message: String(res?.message ?? res?.error ?? '') }
        : {}),
    };
  } catch (err: any) {
    return { success: false, products: [], message: err.message };
  }
}

function fail(error: string): CreateShipmentResult {
  return { success: false, trackingNumber: '', guideNumber: '', costPen: 0, error };
}

/**
 * Emisión REAL — pro.shalom.pe POST /api/v1/envia_ya/service_order/save
 * (flujo "Envía Ya" del portal; payload mapeado del bundle del portal:
 * destinatario_uuid obligatorio, tipo_producto = id del catálogo del
 * servidor y costo = tarifa real de la courier).
 *
 * RÉGIMEN DE PAGO PREPAGADO (regla FUSE 21/11/2026):
 *   tipo_pago = 'REMITENTE' → el remitente (empresa) paga el flete;
 *   servicio_cobranza = false → NUNCA cobro en destino.
 */
export async function emitShalomShipment(
  httpClient: ShalomHttpClient,
  logger: Logger,
  input: CreateShipmentInput,
): Promise<CreateShipmentResult> {
  const ctx = makeCtx(httpClient, logger);
  // Remitente REAL (FUSE_SENDER_*): guard ANTES de la primera llamada al
  // portal — sin configurar no se busca ni siquiera el destinatario
  // (cero llamadas a la courier con un remitente inventado).
  const sender = resolveSenderIdentity();
  if (!sender.identity) {
    return fail(senderConfigErrorMessage(sender.missing));
  }
  try {
    ctx.logger.log(
      `[SHALOM] Emitiendo guía para ${input.receiverFullName} (DNI ${input.receiverDocument}) → Agencia ${input.destinationAgencyId}`,
    );

    // 1) Destinatario: el portal exige `destinatario_uuid` (search → save)
    const recipient = await resolveRecipientUuid(ctx, input);
    if (!recipient.uuid) {
      return fail(
        recipient.error ||
          `SHALOM_RECIPIENT_REQUIRED: no se pudo resolver el destinatario ${input.receiverDocument}`,
      );
    }

    // 2) Catálogo real de productos: `tipo_producto` es un id del servidor.
    //    Regla REAL del portal (assets/FormEnvio): la categoría DEBE contener
    //    el paquete Y estar en la lista que las agencias de origen/destino
    //    admiten (restricciones-categorias) — si no, el portal responde
    //    «Supera las dimensiones de la categoría de la agencia».
    const restrictions = await getShalomAgencyRestrictions(ctx.httpClient, ctx.logger);
    const selection = await resolveProduct(ctx, input, restrictions);
    if ('error' in selection) {
      return fail(
        selection.error ||
          'SHALOM_PRODUCTS_UNAVAILABLE: el catálogo /envia_ya/products no devolvió productos válidos',
      );
    }
    const product = selection.product;

    // 3) Tarifa real: `costo` = flete que cobra la courier (prepagado)
    const price = await resolveTariff(ctx, input, product);
    if (!(price > 0)) {
      return fail(
        `SHALOM_TARIFF_UNAVAILABLE: sin tarifa para ${input.originAgencyId}→${input.destinationAgencyId}`,
      );
    }

    const pkg = input.package ?? SHALOM_PACKAGE;
    ctx.logger.log(
      `[SHALOM] Bulto del envío: ${pkg.width} × ${pkg.height} × ${pkg.length} cm / ${pkg.weight} kg → categoría «${product.title}» (tipo ${product.id})`,
    );
    // El bulto se declara GIRADO a la categoría elegida cuando hace falta
    // (mismas medidas, otro eje): el portal valida por eje y con la
    // orientación natural respondía «Supera las dimensiones de la
    // categoría de la agencia».
    const oriented = selection.limits
      ? orientPackageToLimits(pkg, selection.limits)
      : { width: pkg.width, height: pkg.height, length: pkg.length };
    // PIN de recojo: si el de origen incumple la regla se regenera (nunca
    // se envía al portal un PIN inválido)
    const pickupPin = resolveShalomPin(input.pickupCode);
    const payload: Record<string, any> = {
      origen: input.originAgencyId,
      destino: input.destinationAgencyId,
      tipo_pago: input.paymentType === 'DESTINO' ? 'DESTINO' : 'REMITENTE',
      tipo_producto: product.id,
      tipo_producto_json: {
        value: price,
        name: product.title,
        detalle: product.content || product.title,
      },
      cantidad: input.packageCount,
      peso: pkg.weight, // KILOGRAMOS
      // T20 — el portal espera METROS en la guía (igual que la tarifa):
      // con los cm tal cual (8/30/25) respondía
      // «El ancho no puede ser mayor a 1.5m.» y la emisión se caía.
      alto: oriented.height / 100,
      largo: oriented.length / 100,
      ancho: oriented.width / 100,
      costo: price,
      destinatario_uuid: recipient.uuid,
      destinatario_doc: input.receiverDocument,
      destinatario_nombre: input.receiverFullName,
      destinatario_telefono: normalizePeruMobilePhone(input.receiverPhone),
      remitente_telefono: normalizePeruMobilePhone(sender.identity.phone),
      remitente_documento: sender.identity.document,
      remitente_nombre: sender.identity.name,
      remitente_apellido_paterno: sender.identity.lastName,
      remitente_apellido_materno: sender.identity.middleName,
      garantia: 0,
      garantia_costo: 0,
      garantia_monto: 0,
      garantia_porcentaje: 0,
      contact_extra_uuid: null,
      contacto_doc: '',
      grrs: '[]',
      clave: pickupPin,
      aereo: 0,
      servicio_cobranza: false,
      servicio_cobranza_costo: 0,
      // Required by Shalom Pro when neither sender nor receiver has an 11-digit RUC
      declaracion_jurada: resolveShalomSwornDeclaration(
        sender.identity.document,
        input.receiverDocument,
      ),
    };
    // Solo presente en pago en destino — fuera del flujo prepagado FUSE
    if (input.paymentType && input.paymentType !== 'REMITENTE') {
      payload.payment_type = input.paymentType;
    }

    let response = await ctx.httpClient.post<any>('/envia_ya/service_order/save', payload);
    ctx.dbg('envia_ya/service_order/save', {
      success: response?.success,
      message: String(response?.message ?? response?.error ?? ''),
      data: describeShape(response?.data ?? null),
    });

    // Fallback when FUSE_SENDER_DOCUMENT is an 11-digit RUC but the active
    // pro.shalom.pe session still requires a sworn declaration (e.g. DNI account).
    if (
      !response?.success &&
      !payload.declaracion_jurada &&
      /declaraci[oó]n\s+jurada/i.test(String(response?.message ?? response?.error ?? ''))
    ) {
      payload.declaracion_jurada = SHALOM_DEFAULT_SWORN_DECLARATION;
      ctx.logger.warn(
        `[SHALOM] El portal exigió declaración jurada; reintentando con «${SHALOM_DEFAULT_SWORN_DECLARATION}».`,
      );
      response = await ctx.httpClient.post<any>('/envia_ya/service_order/save', payload);
      ctx.dbg('envia_ya/service_order/save (retry sworn declaration)', {
        success: response?.success,
        message: String(response?.message ?? response?.error ?? ''),
        data: describeShape(response?.data ?? null),
      });
    }

    if (response?.success) {
      // Forma real (T18d): envuelta en una o dos capas {success, data}.
      const d = unwrapData(response.data ?? response);
      // Forma documentada en bruno/spec: { tracking_number, guide_number, cost }
      // Forma real del portal: { guia, codigo, serie, ose_id, precio }
      const guideNumber = String(
        d?.guide_number ??
          d?.guia ??
          d?.numero_guia ??
          d?.nro_guia ??
          findFieldBy(d, /^(guia|guide_number|numero_guia|nro_guia)$/i) ??
          '',
      );
      const code =
        d?.security_code ??
        d?.codigo ??
        findFieldBy(d, /^(security_code|codigo)$/i);
      if (!guideNumber) {
        // Sin número de guía NO hay éxito (jamás se persiste una guía vacía)
        ctx.dbg('service_order/save → SIN guía en la respuesta', {
          data: describeShape(d),
          message: String(d?.message ?? response?.message ?? ''),
        });
        return fail(
          String(
            d?.message ??
              response?.message ??
              'SHALOM_GUIDE_MISSING: la courier no devolvió número de guía',
          ),
        );
      }
      return {
        success: true,
        trackingNumber: String(d?.tracking_number ?? d?.guia ?? guideNumber),
        guideNumber,
        costPen: Number(d?.precio ?? d?.cost ?? 0),
        voucherUrl: d?.voucher_url,
        labelUrl: d?.label_url,
        securityCode: String(code || pickupPin || ''),
        oseId: d?.ose_id ? Number(d.ose_id) : undefined,
        series: String(d?.series ?? d?.serie ?? ''),
      };
    }

    return fail(
      response?.message || response?.error || 'Error al emitir guía en Shalom',
    );
  } catch (err: any) {
    ctx.logger.error(`[SHALOM] Error emitiendo guía: ${err.message}`);
    return fail(err.message);
  }
}

/** Destinatario: search (¿ya existe?) → save (lo crea) → uuid. */
async function resolveRecipientUuid(ctx: EmissionCtx,
  input: CreateShipmentInput,
): Promise<{ uuid?: string; error?: string }> {
  try {
    const search = await ctx.httpClient.post<any>('/service-orders/recipients/search', {
      document: input.receiverDocument,
    });
    ctx.dbg('service-orders/recipients/search', {
      success: search?.success,
      message: String(search?.message ?? ''),
      data: describeShape(search?.data ?? null),
    });
    // Forma real (T18d): data.data.uuid (doble envoltura)
    const searchPayload = unwrapData(search?.data ?? search);
    const found =
      searchPayload?.uuid ||
      (Array.isArray(searchPayload) ? searchPayload[0]?.uuid : undefined);
    if (found) return { uuid: String(found) };

    const [first, ...rest] = input.receiverFullName.trim().split(/\s+/);
    const save = await ctx.httpClient.post<any>('/service-orders/recipients/save', {
      document: input.receiverDocument,
      first_name: first || input.receiverFullName,
      last_name: rest[0] || '',
      surname: rest.slice(1).join(' '),
      email: '',
      phone: normalizePeruMobilePhone(input.receiverPhone),
    });
    ctx.dbg('service-orders/recipients/save', {
      success: save?.success,
      message: String(save?.message ?? ''),
      data: describeShape(save?.data ?? null),
    });
    const savePayload = unwrapData(save?.data ?? save);
    const uuid = savePayload?.uuid;
    if (uuid) return { uuid: String(uuid) };
    return {
      error:
        save?.message ||
        search?.message ||
        `SHALOM_RECIPIENT_REQUIRED: el destinatario ${input.receiverDocument} no tiene uuid en Shalom`,
    };
  } catch (err: any) {
    return { error: err.message };
  }
}

/**
 * Restricciones POR AGENCIA del portal
 * (`GET /envia_ya/service_order/restricciones-categorias`): forma real
 * `{ [idAgencia]: { envia, recibe, paquetes: { envia, recibe }, dimensiones } }`.
 * Sin lectura honesta → null (la selección no se filtra y el portal decide).
 */
export async function getShalomAgencyRestrictions(
  httpClient: ShalomHttpClient,
  logger: Logger,
): Promise<Record<string, any> | null> {
  const ctx = makeCtx(httpClient, logger);
  try {
    const res = await ctx.httpClient.get<any>('/envia_ya/service_order/restricciones-categorias');
    // El portal envuelve esta respuesta en {valor, msn, data:{…}} (además del
    // {success,data} habitual): se desenvuelve hasta el mapa por agencia.
    let data: any = res?.data ?? res;
    for (let i = 0; i < 4; i++) {
      if (
        data &&
        typeof data === 'object' &&
        !Array.isArray(data) &&
        data.data &&
        typeof data.data === 'object' &&
        ('valor' in data || 'msn' in data || 'success' in data || 'message' in data)
      ) {
        data = data.data;
      } else {
        break;
      }
    }
    ctx.dbg('envia_ya/service_order/restricciones-categorias', {
      success: res?.success,
      message: String(res?.message ?? ''),
      data: describeShape(data),
    });
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      return data as Record<string, any>;
    }
    if (Array.isArray(data)) {
      // Forma lista: se indexa por el id de sucursal (ter_id/id).
      const byId: Record<string, any> = {};
      for (const entry of data) {
        const id = Number(entry?.ter_id ?? entry?.id);
        if (Number.isFinite(id)) byId[String(id)] = entry;
      }
      return Object.keys(byId).length > 0 ? byId : null;
    }
    return null;
  } catch (err: any) {
    ctx.dbg('restricciones-categorias → sin datos', { error: err.message });
    return null;
  }
}

/**
 * Catálogo /envia_ya/products → la categoría más pequeña cuyos límites
 * CONTIENEN el paquete FUSE real (25 × 8 × 30 cm / 0.8 kg) y que las
 * agencias de la ruta admiten (restricciones del portal).
 *
 * Nunca hace caer en una categoría que el portal rechazaría: sin candidato
 * → error honesto con el paquete vs. los límites y lo que la ruta admite.
 * Override explícito del operador: SHALOM_PRODUCT_ID (solo si ese id existe
 * en el catálogo Y la ruta lo admite).
 */
async function resolveProduct(ctx: EmissionCtx,
  input?: {
    originAgencyId?: number;
    destinationAgencyId?: number;
    /** Bulto por envío (tier cotizada); sin él → la constante actual. */
    package?: ShalomPackage;
  },
  restrictions?: Record<string, any> | null,
): Promise<ShalomProductSelection> {
  try {
    const catalog = await getShalomProductCatalog(ctx.httpClient, ctx.logger);
    if (catalog.products.length === 0) {
      return {
        product: null,
        error:
          'SHALOM_PRODUCTS_UNAVAILABLE: el catálogo /envia_ya/products no devolvió productos válidos' +
          (catalog.message ? ` (${catalog.message})` : ''),
      };
    }
    const pkg = input?.package ?? SHALOM_PACKAGE;
    const originId = Number(input?.originAgencyId);
    const destinationId = Number(input?.destinationAgencyId);
    const route =
      restrictions && Number.isFinite(originId) && Number.isFinite(destinationId)
        ? allowedCategoryIds(restrictions, originId, destinationId)
        : null;

    const selection = selectShalomProduct(
      catalog.products,
      pkg,
      process.env.SHALOM_PRODUCT_ID,
      restrictions && route
        ? {
            allowedIds: route.ids,
            agencyCheck: (product, limits) => {
              const dimsM = limits
                ? {
                    width: limits.widthCm / 100,
                    height: limits.heightCm / 100,
                    length: limits.lengthCm / 100,
                  }
                : { width: pkg.width / 100, height: pkg.height / 100, length: pkg.length / 100 };
              // Como el portal: para una categoría del catálogo el peso
              // evaluado es el TOPE de la categoría; sin medidas (rara) el del paquete.
              const weightKg = limits ? limits.weightKg : pkg.weight;
              const originVerdict = checkAgencyPackageRestriction(
                restrictions,
                originId,
                'origen',
                dimsM,
                weightKg,
              );
              if (!originVerdict.ok) return originVerdict;
              return checkAgencyPackageRestriction(
                restrictions,
                destinationId,
                'destino',
                dimsM,
                weightKg,
              );
            },
          }
        : undefined,
    );
    if (!('error' in selection)) {
      ctx.dbg('envia_ya/products → elegido', {
        id: selection.product.id,
        title: selection.product.title,
        limits: selection.limits,
        method: selection.method,
      });
    }
    return selection;
  } catch (err: any) {
    return {
      product: null,
      error: `SHALOM_PRODUCTS_UNAVAILABLE: no se pudo leer el catálogo /envia_ya/products (${err.message})`,
    };
  }
}

/** Clave de tarifa del catálogo según el título del producto. */
function tariffKeyFor(title: string): string {
  const t = String(title || '').toLowerCase();
  if (t.includes('sobre')) return 'sobre';
  const m = t.match(/\b(xs|s|m|l)\b/);
  if (m) return `cajapaquete${m[1]}`;
  return 'cajapaquetexs';
}

/** Tarifa real del destino (la cobra la courier: flete prepagado). */
async function resolveTariff(ctx: EmissionCtx,
  input: CreateShipmentInput,
  product: { id: number; title: string },
): Promise<number> {
  try {
    const pkg = input.package ?? SHALOM_PACKAGE;
    // T18d — el portal espera METROS (rechaza >1.5m: «El ancho no puede
    // ser mayor a 1.5m.»); el paquete FUSE está en cm → /100.
    const req = {
      origin: input.originAgencyId,
      destiny: input.destinationAgencyId,
      width: pkg.width / 100,
      height: pkg.height / 100,
      length: pkg.length / 100,
      weight: pkg.weight,
    };
    const res = await ctx.httpClient.post<any>('/envia_ya/tariff/calculate', req);
    const data = unwrapData(res?.data ?? res);
    ctx.dbg('envia_ya/tariff/calculate', {
      request: req,
      success: res?.success,
      message: String(res?.message ?? ''),
      data: describeShape(data),
      price: Number((data as any)?.price ?? (data as any)?.costo ?? 0),
      tariff: (data as any)?.tariff,
    });
    if (!data) return 0;
    const price = Number((data as any).price ?? (data as any).costo ?? 0);
    const tariff = (data as any).tariff;
    if (tariff && typeof tariff === 'object') {
      const preferred = Number((tariff as any)[tariffKeyFor(product.title)]);
      if (preferred > 0) return preferred;
      for (const key of [
        'cajapaquetexs',
        'cajapaquetexxs',
        'cajapaquetes',
        'cajapaquetem',
        'cajapaquetel',
        'sobre',
      ]) {
        const v = Number((tariff as any)[key]);
        if (v > 0) return v;
      }
    }
    return price;
  } catch {
    return 0;
  }
}

export async function emitShalomShipmentBulk(
  httpClient: ShalomHttpClient,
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
  const ctx = makeCtx(httpClient, logger);
  try {
    // Mismo guard de remitente que createShipment: sin config NO se llama
    // al portal (cero peticiones, cero guías de relleno).
    const { identity: senderIdentity, missing } = resolveSenderIdentity();
    if (!senderIdentity) {
      const error = senderConfigErrorMessage(missing);
      return {
        success: false,
        total: orders.length,
        successful: 0,
        failed: orders.length,
        orders: orders.map((_, index) => ({ index, success: false, error })),
      };
    }
    const payload = { orders: orders.map(o => ({
      sender_document: senderIdentity.document,
      sender_phone: senderIdentity.phone,
      receiver_document: o.receiverDocument,
      receiver_name: o.receiverFullName,
      receiver_phone: o.receiverPhone,
      origin_agency_id: o.originAgencyId,
      destination_agency_id: o.destinationAgencyId,
      content: o.contentDescription,
      declared_value: o.declaredValuePen,
      packages: o.packageCount,
      service_type: o.serviceType || 'EXPRESS',
      payment_type: o.paymentType || 'CONTRAENTREGA',
      insurance: o.insurance ?? true,
      pickup_code: o.pickupCode,
    })) };

    const response = await ctx.httpClient.post<any>('/account/register-bulk', payload);

    if (!response.success || !response.data) {
      return { success: false, total: orders.length, successful: 0, failed: orders.length, orders: [] };
    }

    return {
      success: true,
      total: response.data.total,
      successful: response.data.successful,
      failed: response.data.failed,
      orders: response.data.orders.map((o: any, i: number) => ({
        index: i,
        success: o.success,
        guideNumber: o.guide_number,
        trackingNumber: o.tracking_number,
        securityCode: o.security_code,
        oseId: o.ose_id,
        error: o.error,
      })),
    };
  } catch (err: any) {
    ctx.logger.error(`[SHALOM] Error en emisión masiva: ${err.message}`);
    return { success: false, total: orders.length, successful: 0, failed: orders.length, orders: [] };
  }
}
