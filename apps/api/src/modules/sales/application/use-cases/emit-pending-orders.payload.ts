/**
 * Cálculo del payload de emisión a BSale — módulo extraído de
 * `emit-pending-orders.use-case.ts` (G-06): funciones puras de shaping
 * (comment T24, dynamicAttributes §7.8, fechas paid_at) y la clase
 * `EmissionPayloadBuilder`, que arma el documento y el contacto real SIN
 * tocar BSale. El caso de uso delega aquí; la superficie pública no cambia.
 */
import { Logger } from '@nestjs/common';
import {
  BsaleDocumentType,
  ShippingServiceVariant,
  validateCustomerDocument,
} from '@fuse/shared-types';
import { BsaleSalesDocumentInput } from '../../../../shared/ports/erp.port';
import {
  BsaleEmissionProfile,
} from '../../../../shared/adapters/bsale/bsale-emission-profile';
import { fuseLimaDate } from '../../../../shared/adapters/bsale/bsale-erp.adapter';
import { CatalogDiscoveryPort } from '../ports/catalog-discovery.port';
import {
  OrderDestination,
  OrderDestinationSource,
} from '../../../shipping/flow-actions/emission-details.provider';
import { TaxAndRoundingCalculator } from '../../domain/tax-and-rounding-calculator';
import {
  ComputedLineValue,
  EmissionDataError,
  EmissionLine,
  EmissionOrder,
  EMITTABLE_STATES,
  IEmissionJournalRepository,
} from './emit-pending-orders.contracts';

/**
 * T24 — Observaciones del pedido para el `comment` de CREACIÓN del documento
 * (RES-CLI-002: es el único instante en que BSale acepta escribirlo; los
 * documentos emitidos no son editables).
 *
 * Formato: «OBSERVACIONES: <texto> — <autor> <dd/mm/yyyy> · <texto> — …».
 * El adaptador acota el resultado a 255 caracteres antes del POST.
 */
export function buildEmissionObservationComment(
  observations: Array<{ text: string; authorName: string; createdAt: Date }>,
): string {
  const entries = observations.map((obs) => {
    const created = new Date(obs.createdAt);
    const when = Number.isNaN(created.getTime()) ? '' : ` ${fuseLimaDate(created)}`;
    return `${obs.text} — ${obs.authorName}${when}`;
  });
  return `OBSERVACIONES: ${entries.join(' · ')}`;
}

const DNI_RUC_PATTERN = /^\d{8}$|^\d{11}$/;

/** Distritos genéricos: por sí solos NO determinan el distrito (regla §7.8). */
const GENERIC_DISTRICTS = new Set(['LIMA', 'LIMA Y CALLAO', 'LIMA (PROVINCIA)', 'CALLAO']);

function cleanAttributeText(value?: string | null): string {
  return String(value ?? '').trim();
}

function normalizeDistrict(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * §7.8 — `dynamicAttributes` de los documentos de venta 49/50.
 *
 * Códigos EXACTOS de `web_sale_attributes.py` (contrato §7.8):
 *   49 recojo → 106 NRO DE CELULAR · 107 DNI · 108 OBSERVACIONES
 *   50 envío  → 95 OBSERVACIONES · 96 CELULAR · 97 DIRECCION · 99 CIUDAD
 *      (93 CANAL DE VENTA · 94 USUARIO DE REDES se omiten: FUSE no tiene esos
 *       datos reales del pedido y jamás se inventan. 92 AGENCIA solo viaja con
 *       la elección REAL del cliente — petición P5.2: agencia elegida en la
 *       pantalla intermedia (atributos P2 / Address2 estricto P3) —; el
 *       backfill por operador en BSale queda como respaldo, no se pisa.)
 *
 * Regla de honestidad (directiva «cero datos fabricados»): un atributo SIN
 * dato real queda AUSENTE — no viaja con cadena vacía ni con un valor
 * derivado de otro campo. Sin NINGÚN atributo real la clave no se agrega al
 * payload, por eso la paridad dorada sigue intacta.
 */
export function buildBsaleDynamicAttributes(input: {
  /** Clasificación FUSE del pedido: 49 (recojo) o 50 (envío). */
  documentTypeId: number;
  customerPhone?: string | null;
  customerAddress?: string | null;
  customerDistrict?: string | null;
  customerDniRuc?: string | null;
  /** Observaciones del pedido YA compuestas y acotadas (comment de creación). */
  observationComment?: string | null;
  /**
   * Petición P5.2 — elección de entrega del cliente (pantalla intermedia):
   * solo con modo/courier reales viaja el atributo 92 AGENCIA al doc 50.
   */
  deliveryMode?: string | null;
  deliveryCourier?: string | null;
  deliveryBranchId?: string | null;
  deliveryBranchName?: string | null;
}): Array<{ dynamicAttributeId: number; description: string }> {
  const phone = cleanAttributeText(input.customerPhone);
  const address = cleanAttributeText(input.customerAddress);
  const district = cleanAttributeText(input.customerDistrict);
  const dni = cleanAttributeText(input.customerDniRuc);
  const observations = cleanAttributeText(input.observationComment);
  const deliveryMode = cleanAttributeText(input.deliveryMode).toLowerCase();
  const deliveryCourierRaw = cleanAttributeText(input.deliveryCourier).toLowerCase();
  const deliveryCourier =
    deliveryCourierRaw === 'shalom' || deliveryCourierRaw === 'olva' ? deliveryCourierRaw : null;
  const deliveryBranchId = cleanAttributeText(input.deliveryBranchId);
  const deliveryBranchName = cleanAttributeText(input.deliveryBranchName);

  const entries: Array<[number, string]> = [];
  if (input.documentTypeId === BsaleDocumentType.RECOJO_LIMA_NORTE) {
    if (phone) entries.push([106, phone]);
    if (validateCustomerDocument(dni).valid) entries.push([107, dni]);
    if (observations) entries.push([108, observations]);
  } else if (input.documentTypeId === BsaleDocumentType.ENVIO) {
    // P5.2 — 92 AGENCIA con la elección del cliente: agencia elegida o
    // domicilio del courier elegido. Sin elección real → ausente (jamás
    // derivado del hint legado ni del método de shipping).
    if (deliveryCourier && deliveryMode === 'courier_branch' && (deliveryBranchId || deliveryBranchName)) {
      entries.push([
        92,
        `${deliveryCourier.toUpperCase()} - AGENCIA${deliveryBranchId ? ` ${deliveryBranchId}` : ''}${
          deliveryBranchName ? ` - ${deliveryBranchName}` : ''
        }`,
      ]);
    } else if (deliveryCourier && deliveryMode === 'home_delivery') {
      entries.push([92, `${deliveryCourier.toUpperCase()} - DOMICILIO`]);
    }
    if (observations) entries.push([95, observations]);
    if (phone) entries.push([96, phone]);
    if (address) entries.push([97, address]);
    if (district && !GENERIC_DISTRICTS.has(normalizeDistrict(district))) {
      entries.push([99, district]);
    }
  }

  // Orden ASCENDENTE de id (igual que `configuration()` ordena en el script)
  return entries
    .sort(([a], [b]) => a - b)
    .map(([dynamicAttributeId, description]) => ({ dynamicAttributeId, description }));
}

/**
 * shopify_sale.py: emissionDate = medianoche UTC de la fecha de paid_at
 * convertida a Lima (UTC-5); recordDate = paid_at en unix. Nunca "ahora".
 */
function emissionTimestampFromPaidAt(paidAt: any): number {
  const paid = new Date(paidAt);
  if (Number.isNaN(paid.getTime())) {
    throw new EmissionDataError(
      'PAID_AT_INVALID',
      `paidAt inválido (${String(paidAt)}): no se puede calcular emissionDate/recordDate.`,
    );
  }
  const lima = new Date(paid.getTime() - 5 * 3600 * 1000);
  return Math.floor(
    Date.UTC(lima.getUTCFullYear(), lima.getUTCMonth(), lima.getUTCDate()) / 1000,
  );
}

export class EmissionPayloadBuilder {
  constructor(
    private readonly calculator: TaxAndRoundingCalculator,
    private readonly repo: IEmissionJournalRepository,
    private readonly logger: Logger,
    private readonly catalogDiscovery?: CatalogDiscoveryPort,
    private readonly contactSource?: OrderDestinationSource,
  ) {}
  /**
   * T24 — Observaciones del pedido para el `comment` de CREACIÓN.
   * Mejor-esfuerzo por diseño: un fallo de lectura NUNCA bloquea ni tumba la
   * emisión confirmada (se emite sin comment y se deja constancia en el log).
   */
  async readEmissionComment(order: EmissionOrder): Promise<string | undefined> {
    try {
      const observations = await this.repo.listObservations(order.id);
      if (!observations?.length) return undefined;
      return buildEmissionObservationComment(observations);
    } catch (err: any) {
      this.logger.error(
        `[EMIT] No se pudieron leer las observaciones de ${order.orderNumber} (${String(
          err?.message || err,
        )}): se emite sin comment.`,
      );
      return undefined;
    }
  }

  /**
   * §7.8 — Contacto REAL del pedido (teléfono · dirección · distrito) hacia
   * las columnas añadidas con SQL plano (customer_phone/customer_address/
   * customer_district), usando la MISMA fuente batch del listado
   * (`OrderDestinationSource.getDestinations` → Shopify Admin API).
   *
   * · Solo consulta pedidos emitibles que les falte algún campo.
   * · Solo llena lo vacío (COALESCE en la persistencia): nunca pisa un valor
   *   real guardado y una cadena vacía sigue siendo NULL.
   * · Fuente caída o sin datos → no se persiste NADA (cero datos fabricados)
   *   y la emisión continúa: el atributo correspondiente queda ausente.
   */
  async fillMissingContacts(orders: EmissionOrder[]): Promise<void> {
    if (!this.contactSource) return;

    const missing = (value?: string | null) => !String(value ?? '').trim();
    const pending = orders.filter(
      (order) =>
        !order.bsaleDocumentId &&
        EMITTABLE_STATES.includes(order.state) &&
        (missing(order.customerPhone) ||
          missing(order.customerAddress) ||
          missing(order.customerDistrict)),
    );
    if (pending.length === 0) return;

    let destinations: Record<string, OrderDestination> = {};
    try {
      destinations =
        (await this.contactSource.getDestinations(pending.map((o) => o.orderNumber))) ?? {};
    } catch (err: any) {
      this.logger.warn(
        `[EMIT] Contacto real de Shopify no disponible (${String(
          err?.message || err,
        )}); se emite sin dynamicAttributes de contacto.`,
      );
      return;
    }

    for (const order of pending) {
      const dest = destinations[order.orderNumber] ?? {};
      const source = {
        phone: String(dest.phone ?? '').trim() || null,
        address: String(dest.address ?? '').trim() || null,
        district: String(dest.city ?? '').trim() || null,
      };
      if (!source.phone && !source.address && !source.district) continue; // sin datos reales

      const next = {
        customerPhone: String(order.customerPhone ?? '').trim() || source.phone,
        customerAddress: String(order.customerAddress ?? '').trim() || source.address,
        customerDistrict: String(order.customerDistrict ?? '').trim() || source.district,
      };
      // Reflejo en memoria: la emisión de ESTA corrida usa lo recién llenado.
      order.customerPhone = next.customerPhone;
      order.customerAddress = next.customerAddress;
      order.customerDistrict = next.customerDistrict;

      try {
        await this.repo.saveContactFields(order.id, next);
      } catch (err: any) {
        // La persistencia es best-effort: el payload de esta corrida ya tiene
        // los valores reales aunque el journal no se actualice.
        this.logger.warn(
          `[EMIT] Contacto de ${order.orderNumber} no persistido (${String(
            err?.message || err,
          )}); el atributo viaja igual en esta emisión.`,
        );
      }
    }
  }

  /**
   * Construye el payload canónico SIN tocar BSale:
   * - resuelve las variantes por SKU en la capa de mapeo (refresco de
   *   catálogo + reintento único si falta; nunca inventa ids),
   * - calcula cada línea con TaxAndRoundingCalculator (matemática del script),
   * - agrega el flete 453/454 —descubierto por nombre de producto cuando es
   *   posible— cuando el total de Shopify lo incluye,
   * - fechas emissionDate/recordDate exactas de paidAt (shopify_sale.py),
   * - exige que el total emitible sea EXACTAMENTE el total cobrado.
   */
  async buildPayload(
    order: EmissionOrder,
    profile: BsaleEmissionProfile,
    officeStockMap: Map<number, number> | null = null,
  ): Promise<{
    documentTypeId: number;
    details: BsaleSalesDocumentInput['details'];
    computed: ComputedLineValue[];
    totalAmountPen: number;
    emissionDate: number;
    paymentRecordDate: number;
  }> {
    if (
      order.documentTypeId !== BsaleDocumentType.RECOJO_LIMA_NORTE &&
      order.documentTypeId !== BsaleDocumentType.ENVIO
    ) {
      throw new EmissionDataError(
        'DOCUMENT_TYPE_INVALID',
        `Tipo de documento ${order.documentTypeId} fuera del alcance FUSE (49/50).`,
      );
    }
    // Clasificación FUSE → id real descubierto en la instancia
    const documentTypeId =
      order.documentTypeId === BsaleDocumentType.RECOJO_LIMA_NORTE
        ? profile.docTypeRecojo
        : profile.docTypeEnvio;
    if (!order.lines?.length) {
      throw new EmissionDataError('ORDER_WITHOUT_LINES', 'El pedido no tiene líneas para emitir.');
    }

    // Fechas del script: emissionDate (medianoche UTC de paid_at en Lima) y
    // recordDate = paid_at en unix. Nunca "ahora".
    const emissionDate = emissionTimestampFromPaidAt(order.paidAt);
    const paymentRecordDate = Math.floor(new Date(order.paidAt).getTime() / 1000);

    const shopifyVariantIds = Array.from(new Set(order.lines.map((l) => l.shopifyVariantId)));
    let mapping = await this.repo.resolveBsaleVariantIds(shopifyVariantIds);

    // Resolución por SKU a través de la capa de mapeo: si algo falta, se
    // refresca el catálogo desde la instancia configurada y se reintenta UNA
    // vez; si sigue faltando → revisión honesta (nunca se inventa un id).
    const unresolved = (line: EmissionLine) =>
      !line.isShippingService && !(Number(mapping?.[line.shopifyVariantId]) > 0);
    if (order.lines.some(unresolved) && this.catalogDiscovery) {
      try {
        await this.catalogDiscovery.refreshVariantMappings();
        mapping = await this.repo.resolveBsaleVariantIds(shopifyVariantIds);
      } catch (err: any) {
        this.logger.warn(
          `[EMIT] Refresco de catálogo falló (${String(err?.message || err)}); ` +
            'se resuelve con el mapeo vigente.',
        );
      }
    }

    const details: BsaleSalesDocumentInput['details'] = [];
    const computed: ComputedLineValue[] = [];
    const resolvedLines: Array<{
      lineId: string;
      shopifyVariantId: string;
      bsaleVariantId: number;
      quantity: number;
    }> = [];
    let totalCents = 0;

    for (const line of order.lines) {
      // Línea sintética de flete: no es producto (sin mapping usable) y su
      // monto ya viene en grossTotalPen; el flete se agrega una sola vez
      // desde shippingServiceVariantId (abajo), no desde el journal.
      if (line.isShippingService) continue;
      const bsaleVariantId =
        Number(mapping?.[line.shopifyVariantId]) > 0
          ? Number(mapping[line.shopifyVariantId])
          : Number(line.bsaleVariantId) || 0;
      if (!bsaleVariantId) {
        throw new EmissionDataError(
          'VARIANT_MAPPING_MISSING',
          `Sin equivalencia usable en variant_mappings para la variante Shopify ${line.shopifyVariantId} ` +
            '(refresco de catálogo ejecutado; la instancia no ofrece un mapeo por SKU).',
        );
      }

      resolvedLines.push({
        lineId: line.id,
        shopifyVariantId: line.shopifyVariantId,
        bsaleVariantId,
        quantity: Number(line.quantity),
      });

      const amounts = this.calculator.calculateLineAmounts({
        unitPrice: String(line.shopifyUnitPricePen),
        quantity: Number(line.quantity),
        allocatedDiscount: String(line.allocatedDiscountPen ?? 0),
      });

      details.push({
        variantId: bsaleVariantId,
        quantity: Number(line.quantity),
        netUnitValue: amounts.netUnitValue,
        discount: amounts.discountPercent,
        taxId: profile.taxId,
      });
      computed.push({
        lineId: line.id,
        netUnitValue: amounts.netUnitValue,
        discountPercent: amounts.discountPercent,
      });
      totalCents += Math.round(amounts.finalTotalPen * 100);
    }

    // Freno de stock en BSale (a menos que un operador haya aprobado explícitamente
    // la emisión tras confirmar stock físico desde /sales/review).
    const stockOverrideApproved = order.reviewContext?.stockOverrideApproved === true;
    if (officeStockMap !== null && !stockOverrideApproved) {
      const requiredByVariant = new Map<number, number>();
      for (const rl of resolvedLines) {
        if (rl.bsaleVariantId === 453 || rl.bsaleVariantId === 454) continue;
        requiredByVariant.set(
          rl.bsaleVariantId,
          (requiredByVariant.get(rl.bsaleVariantId) ?? 0) + rl.quantity,
        );
      }
      const shortages = resolvedLines
        .filter((rl) => rl.bsaleVariantId !== 453 && rl.bsaleVariantId !== 454)
        .filter((rl) => {
          const available = officeStockMap.get(rl.bsaleVariantId) ?? 0;
          const required = requiredByVariant.get(rl.bsaleVariantId) ?? rl.quantity;
          return available < required;
        })
        .map((rl) => ({
          lineId: rl.lineId,
          shopifyVariantId: rl.shopifyVariantId,
          bsaleVariantId: rl.bsaleVariantId,
          requiredQty: rl.quantity,
          bsaleAvailable: officeStockMap.get(rl.bsaleVariantId) ?? 0,
        }));

      if (shortages.length > 0) {
        const detail = shortages
          .map(
            (s) =>
              `variante BSale ${s.bsaleVariantId} (pedido ${s.requiredQty}, disponible ${s.bsaleAvailable})`,
          )
          .join('; ');
        throw new EmissionDataError(
          'INSUFFICIENT_BSALE_STOCK',
          `Stock insuficiente en BSale (oficina ${profile.officeId}): ${detail}. Resuelve en /sales/review (confirmar físico, cambiar talla o cancelar).`,
          { shortages, officeId: profile.officeId },
        );
      }
    }

    // Flete: el total de Shopify ya lo incluye, las líneas del journal no.
    const grossTotalCents = Math.round(Number(order.grossTotalPen) * 100);
    const freightCents = grossTotalCents - totalCents;
    if (order.documentTypeId === BsaleDocumentType.ENVIO && freightCents > 0) {
      const shipVariantId = await this.resolveShippingVariant(order);
      const freightAmounts = this.calculator.calculateLineAmounts({
        unitPrice: (freightCents / 100).toFixed(2),
        quantity: 1,
        allocatedDiscount: 0,
      });
      details.push({
        variantId: shipVariantId,
        quantity: 1,
        netUnitValue: freightAmounts.netUnitValue,
        discount: freightAmounts.discountPercent,
        taxId: profile.taxId,
      });
      totalCents += Math.round(freightAmounts.finalTotalPen * 100);
    }

    // Invariante de exactitud: el documento debe representar el total cobrado.
    // Los descuentos de checkout no están repartidos en order_lines
    // (allocatedDiscountPen = 0): en ese caso NO se crea ni se compensa nada.
    if (totalCents !== grossTotalCents) {
      throw new EmissionDataError(
        'ORDER_TOTAL_NOT_REPRESENTABLE',
        `El total emitible S/ ${(totalCents / 100).toFixed(2)} no representa el total cobrado por Shopify ` +
          `S/ ${(grossTotalCents / 100).toFixed(2)} (los descuentos de checkout no están repartidos en order_lines).`,
      );
    }

    return {
      documentTypeId,
      details,
      computed,
      totalAmountPen: totalCents / 100,
      emissionDate,
      paymentRecordDate,
    };
  }

  /**
   * Variante de flete: descubierta por NOMBRE de producto en la instancia
   * (shopify_sale.py valida "ENVIO LIMA"/"ENVIO PROVINCIA", stockControl 0);
   * si la instancia no lo tiene de forma unívoca se cae al id configurado en
   * el pedido (453/454) y si no existe ninguno → error honesto sin POST.
   */
  private async resolveShippingVariant(order: EmissionOrder): Promise<number> {
    const stored = Number(order.shippingServiceVariantId);
    if (!stored) {
      throw new EmissionDataError(
        'SHIPPING_VARIANT_MISSING',
        'El pedido es Tipo 50 pero no tiene variante de servicio de flete configurada.',
      );
    }
    if (this.catalogDiscovery) {
      try {
        const kind = stored === ShippingServiceVariant.PROVINCIA ? 'PROVINCIA' : 'LIMA';
        const discovered = await this.catalogDiscovery.resolveShippingServiceVariant(kind);
        if (discovered) return discovered;
      } catch (err: any) {
        this.logger.warn(
          `[EMIT] No se pudo descubrir el flete ${stored === ShippingServiceVariant.PROVINCIA ? 'PROVINCIA' : 'LIMA'} ` +
            `(${String(err?.message || err)}); se usa el id del pedido.`,
        );
      }
    }
    return stored;
  }
}
