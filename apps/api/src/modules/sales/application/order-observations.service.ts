import { validateCustomerDocument } from '@fuse/shared-types';
import {
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { AuthUser, UserRole } from '@fuse/shared-types';
import { IErpPort, ERP_PORT } from '../../../shared/ports/erp.port';
import { classifyObservationKind } from '../domain/observation-kind.classifier';
import { AUDIT_LOG_PORT, IAuditLogPort } from './ports/audit-log.port';

// —— Puertos de la aplicación (G-03) ————————————————————————————————
// Este servicio solo conoce estas interfaces y tokens: los adaptadores de
// `sales/infrastructure/` delegan en PrismaService, AuditLogWriter y
// ShipmentMapperService con comportamiento byte-idéntico.

/** Fila de `order_journals` que consume este servicio. */
export interface OrderJournalReadRow {
  id: string;
  orderNumber?: string | null;
  bsaleDocumentId?: number | null;
  customerDniRuc?: string | null;
  createdAt: Date;
}

/** Fila de `order_observations` que consume este servicio. */
export interface OrderObservationReadRow {
  id: string;
  text: string;
  kind: string;
  authorName: string;
  createdAt: Date;
}

/** Entrada de `audit_logs` (con el usuario de sesión) para el historial. */
export interface OrderAuditTrailRow {
  actionCode: string;
  actorRole?: string | null;
  payloadDiff?: unknown;
  createdAt: Date;
  user?: { fullName?: string | null } | null;
}

export interface CreateOrderObservationInput {
  orderId: string;
  authorName: string;
  authorRole: string;
  text: string;
  kind: string;
}

/**
 * Lectura de pedidos, observaciones y auditoría que usa el servicio
 * (anti-corruption layer sobre Prisma: mismas filas, mismo orden, mismo límite).
 */
export interface IOrderJournalReadPort {
  findOrderById(id: string): Promise<OrderJournalReadRow | null>;
  /** Observaciones del pedido, más recientes primero (listado e historial). */
  listObservations(orderId: string): Promise<OrderObservationReadRow[]>;
  /** TODAS las observaciones del pedido (barrido de ecos de la importación). */
  listAllObservations(orderId: string): Promise<OrderObservationReadRow[]>;
  createObservation(data: CreateOrderObservationInput): Promise<OrderObservationReadRow>;
  findObservation(where: {
    id: string;
    orderId: string;
  }): Promise<OrderObservationReadRow | null>;
  findObservationByContent(where: {
    orderId: string;
    kind: string;
    text: string;
  }): Promise<OrderObservationReadRow | null>;
  deleteObservation(id: string): Promise<OrderObservationReadRow>;
  /** Traza de auditoría del pedido (`audit_logs.targetRef`), más reciente primero. */
  listAuditTrail(targetRef: string, limit: number): Promise<OrderAuditTrailRow[]>;
}

export const ORDER_JOURNAL_READ_PORT = Symbol('IOrderJournalReadPort');

/** Elemento del panel de envíos que consume el historial fusionado. */
export interface ShipmentListItemRead {
  orderNumber: string;
  updatedAt: string;
  carrier?: string | null;
  timeline?: Array<{ title: string; detail?: string | null }>;
}

export interface ShippingQueryPort {
  listShipments(orderNumber?: string): Promise<{
    total?: number;
    items: ShipmentListItemRead[];
  }>;
}

export const SHIPPING_QUERY_PORT = Symbol('IShippingQueryPort');

export interface ObservationDto {
  id: string;
  text: string;
  kind: string;
  authorName: string;
  createdAt: Date;
}

export interface HistoryEventDto {
  when: string; // ISO
  what: string;
  who: string;
  source: 'Sistema' | 'Courier' | 'Usuario' | 'BSale';
}

/** Resultado de la importación de notas leídas DESDE BSale (HU-009 CA-1). */
export interface BsaleNoteImportResult {
  /** Notas NUEVAS creadas en FUSE (nunca eco de lo ya local). */
  imported: Array<{ id: string; text: string; kind: string; createdAt: Date | string }>;
  /** Candidatas leídas que ya existían localmente (se descartaron). */
  skipped: number;
  /** De dónde salió cada lectura real. */
  sources: { documentComment: boolean; documentAttributes: boolean; clientNote: boolean };
  /** Identificadores BSale leídos (null cuando esa fuente no aplica). */
  bsale: { documentId: number | null; clientId: number | null };
}

const HISTORY_PAGE_SIZE = 50;

/** Autor visible de las notas importadas DESDE BSale (HU-009 CA-1). */
export const BSALE_OBSERVATION_AUTHOR = 'Nota en BSale';
/** Autor y tipo de las notas que nacen en Shopify (S6). */
export const SHOPIFY_OBSERVATION_AUTHOR = 'Shopify';
export const SHOPIFY_OBSERVATION_KIND = 'NOTA_SHOPIFY';
/** DNI (8) o RUC (11) — misma regla que usa el adaptador BSale. */
const DNI_RUC_PATTERN = /^\d{8}$|^\d{11}$/;

/**
 * T28 — texto de negocio para los códigos de auditoría que NO traen `text`.
 * El historial NUNCA expone códigos técnicos (contrato T19e: «cero jerga
 * técnica en la UI renderizada»): la emisión/registro de guía y los eventos
 * de BSale se narran en español llano con sus datos reales.
 */
const BULTO_LABELS: Record<string, string> = {
  sobre: 'Sobre',
  caja_xs: 'Caja XS',
  caja_s: 'Caja S',
  caja_m: 'Caja M',
};

const ZONA_LABELS: Record<string, string> = {
  lima: 'Lima / Callao',
  provincia: 'Provincia',
};

const prettifyBusinessText = (text: string): string =>
  text
    .replace(/\bcaja_xs\b/gi, 'Caja XS')
    .replace(/\bcaja_s\b/gi, 'Caja S')
    .replace(/\bcaja_m\b/gi, 'Caja M')
    .replace(/·\s*sobre\s*·/gi, '· Sobre ·')
    .replace(/·\s*lima\s*·/gi, '· Lima / Callao ·')
    .replace(/·\s*provincia\s*·/gi, '· Provincia ·');

const AUDIT_TEXT_BY_CODE: Record<string, (p: Record<string, unknown>) => string> = {
  GUIDE_EMITTED: (p) =>
    `Guía emitida${p.guideNumber ? ` — guía ${p.guideNumber}` : ''}${
      p.carrier === 'olva'
        ? ' · Olva Courier'
        : p.carrier === 'shalom'
          ? ' · Shalom Pro'
          : ''
    }`,
  GUIDE_REGISTERED_MANUALLY: (p) =>
    `Guía registrada manualmente${p.guideNumber ? ` — guía ${p.guideNumber}` : ''}`,
  QUOTE_CONFIRMED: (p) => {
    const bulto = BULTO_LABELS[String(p.bulto || '').toLowerCase()] || String(p.bulto || '');
    const zona = ZONA_LABELS[String(p.zona || '').toLowerCase()] || String(p.zona || '');
    const parts = [bulto, zona, p.tariffPen ? String(p.tariffPen) : ''].filter(Boolean);
    return `Cotización confirmada${parts.length ? ` — ${parts.join(' · ')}` : ''}`;
  },
  ORDER_PREPARED: () => 'Pedido alistado en almacén',
  ORDER_DISPATCHED: () => 'Pedido despachado con la courier',
  ORDER_DELIVERED_STORE: () => 'Pedido entregado en tienda',
  SHIPPING_FLOW_RESET: (p) =>
    `Flujo de envío reiniciado al paso 1${p.previousGuide ? ` (guía previa ${p.previousGuide})` : ''}`,
  SHIPPING_FLOW_REVERTED: (p) =>
    `Flujo retrocedido a fase inicial${p.previousGuideNumber ? ` (guía previa ${p.previousGuideNumber})` : ''}${p.reason ? ` — ${p.reason}` : ''}`,
  DELIVERY_MODE_CHANGED_TO_PICKUP: (p) =>
    `Cambiado de Envío a Recojo en tienda${p.reason ? ` — ${p.reason}` : ''}`,
  DELIVERY_MODE_CHANGED_TO_SHIPPING: (p) =>
    `Cambiado de Recojo en tienda a Envío${p.reason ? ` — ${p.reason}` : ''}`,
  BSALE_DISPATCH_VOIDED_AND_REVERTED: (p) =>
    `Despacho BSale${p.previousDispatchSerial ? ` ${p.previousDispatchSerial}` : ''} anulado y pedido retrocedido${p.reason ? ` — ${p.reason}` : ''}`,
  ORDER_FRAUD_HELD: (p) =>
    `Pedido retenido por contracargo${p.reason ? ` — ${p.reason}` : ''}`,
  ORDER_FRAUD_RELEASED: () => 'Retención por contracargo liberada',
  CARRIER_SWITCHED: () => 'Courier del envío actualizada',
  ORDER_STOCK_OVERRIDE_APPROVED: () => 'Stock físico confirmado en tienda para emitir en BSale',
  ORDER_VARIANT_REPLACED: () => 'Prenda o talla cambiada antes de emitir en BSale',
  ORDER_CANCELLED_REVIEW: () => 'Pedido cancelado en revisión sin emitir en BSale',
  ORDER_REISSUED_AFTER_VOID: () => 'Pedido habilitado para re-emisión tras anulación en BSale',
  SALE_DOCUMENT_EMITTED: () => 'Comprobante emitido en BSale',
  SALE_EMISSION_FAILED: () => 'Emisión en BSale fallida — la venta local no se ve afectada',
  REFLECTION_PENDING: () => 'Pendiente de reflejar en BSale',
  OBSERVATION_ADDED: () => 'Observación registrada',
  OBSERVATION_DELETED: () => 'Observación eliminada',
  OBSERVATION_MIRRORED_CLIENT: () => 'Observación copiada a BSale',
  OBSERVATION_MIRROR_FAILED: () => 'La observación no se pudo copiar a BSale',
  OBSERVATION_IMPORTED_FROM_BSALE: () => 'Observación importada desde BSale',
  SHALOM_SESSION_IMPORTED: () => 'Sesión de Shalom conectada',
};

/** Texto visible de un evento de auditoría (nunca el código técnico). */
const auditHistoryText = (actionCode: string, payload: Record<string, unknown>): string => {
  if (typeof payload.text === 'string' && payload.text) {
    return prettifyBusinessText(payload.text);
  }
  return AUDIT_TEXT_BY_CODE[actionCode]?.(payload) ?? 'Evento operativo registrado';
};

/**
 * HU-009 — Observaciones de pedido sincronizadas con BSale.
 * Lectura/escritura real sobre order_observations + auditoría en audit_logs
 * + historial fusionado (orden, observaciones, timeline courier, auditoría).
 */
@Injectable()
export class OrderObservationsService {
  private readonly logger = new Logger(OrderObservationsService.name);

  constructor(
    @Inject(ORDER_JOURNAL_READ_PORT)
    private readonly journal: IOrderJournalReadPort,
    @Inject(AUDIT_LOG_PORT)
    private readonly audit: IAuditLogPort,
    @Inject(SHIPPING_QUERY_PORT)
    private readonly shipments: ShippingQueryPort,
    @Inject(ERP_PORT)
    private readonly erp?: IErpPort,
  ) {}

  async list(orderId: string): Promise<ObservationDto[]> {
    const rows = await this.journal.listObservations(orderId);
    return rows.map((r) => ({
      id: r.id,
      text: r.text,
      kind: r.kind,
      authorName: r.authorName,
      createdAt: r.createdAt,
    }));
  }

  async create(
    orderId: string,
    text: string,
    user: AuthUser,
    ipAddress?: string,
  ): Promise<ObservationDto> {
    const trimmed = (text || '').trim();
    if (!trimmed) {
      throw new BadRequestException('La observación no puede estar vacía.');
    }

    const order = await this.journal.findOrderById(orderId);
    if (!order) {
      throw new NotFoundException(`Pedido ${orderId} no encontrado.`);
    }

    const kind = classifyObservationKind(trimmed);

    const created = await this.journal.createObservation({
      orderId,
      authorName: user.fullName,
      authorRole: user.role,
      text: trimmed,
      kind,
    });

    await this.audit.write({
      userId: user.id,
      actorRole: user.role,
      actionCode: 'OBSERVATION_ADDED',
      targetRef: orderId,
      payloadDiff: { text: trimmed, kind },
      ipAddress,
    });

    // Espejo hacia BSale (HU-004/T24): decisión "espejar desde ahora".
    await this.mirrorToBsale(order, trimmed, user, ipAddress);

    return {
      id: created.id,
      text: created.text,
      kind: created.kind,
      authorName: created.authorName,
      createdAt: created.createdAt,
    };
  }

  /**
   * S6 — Registra la nota de Shopify como observación del pedido (idempotente).
   * Nunca se espeja a BSale: la nota ya nace en Shopify.
   */
  async createFromShopify(
    orderId: string,
    text: string,
  ): Promise<{ created: boolean; observationId?: string }> {
    const trimmed = (text || '').trim();
    if (!trimmed) {
      return { created: false };
    }

    const order = await this.journal.findOrderById(orderId);
    if (!order) {
      throw new NotFoundException(`Pedido ${orderId} no encontrado.`);
    }

    const existing = await this.journal.findObservationByContent({
      orderId,
      kind: SHOPIFY_OBSERVATION_KIND,
      text: trimmed,
    });
    if (existing) {
      return { created: false, observationId: existing.id };
    }

    const created = await this.journal.createObservation({
      orderId,
      authorName: SHOPIFY_OBSERVATION_AUTHOR,
      authorRole: SHOPIFY_OBSERVATION_AUTHOR,
      text: trimmed,
      kind: SHOPIFY_OBSERVATION_KIND,
    });

    await this.audit.write({
      userId: null,
      actorRole: 'Sistema',
      actionCode: 'OBSERVATION_ADDED',
      targetRef: orderId,
      payloadDiff: { text: trimmed, kind: SHOPIFY_OBSERVATION_KIND, source: 'SHOPIFY' },
    });

    return { created: true, observationId: created.id };
  }

  /**
   * HU-004 — DELETE de observación (borrado duro; audit_logs conserva la traza).
   */
  async remove(
    orderId: string,
    observationId: string,
    user: AuthUser,
    ipAddress?: string,
  ): Promise<{ id: string; text: string }> {
    const order = await this.journal.findOrderById(orderId);
    if (!order) {
      throw new NotFoundException(`Pedido ${orderId} no encontrado.`);
    }

    const observation = await this.journal.findObservation({ id: observationId, orderId });
    if (!observation) {
      throw new NotFoundException(`Observación ${observationId} no encontrada en el pedido.`);
    }

    await this.journal.deleteObservation(observationId);

    await this.audit.write({
      userId: user.id,
      actorRole: user.role,
      actionCode: 'OBSERVATION_DELETED',
      targetRef: orderId,
      payloadDiff: {
        obsId: observation.id,
        text: observation.text,
        kind: observation.kind,
      },
      ipAddress,
    });

    this.logger.log(
      `[ESPEJO] Observación ${observationId} eliminada del pedido ${orderId} (traza en audit_logs).`,
    );

    return { id: observation.id, text: observation.text };
  }

  /**
   * Espejo de UNA observación hacia BSale (HU-004 / T24).
   *
   * Regla real de BSale (verificada en vivo, instancia 18618): los documentos
   * emitidos NO son editables (`400 The requested document is not editable`) y
   * los sub-recursos comments/attributes responden 404 — por eso:
   * - pedido SIN documento → "espejo pendiente de emisión": la observación
   *   viajará en el `comment` de CREACIÓN (emit-pending, RES-CLI-002);
   * - pedido CON documento ya emitido → la traza se escribe en el REGISTRO
   *   DEL CLIENTE (`PUT /v1/clients/{id}.json` → `note`, sí acepta escritura)
   *   y se audita OBSERVATION_MIRRORED_CLIENT con el `note` resultante.
   * Si también falla → auditoría OBSERVATION_MIRROR_FAILED existente (el
   * payload lleva el error COMMENT_MIRROR_FAILED con el detalle del intento).
   * Invariante: jamás hace fallar el guardado local.
   */
  private async mirrorToBsale(
    order: { id: string; bsaleDocumentId?: number | null; customerDniRuc?: string },
    text: string,
    user?: AuthUser,
    ipAddress?: string,
  ): Promise<void> {
    const orderId = order.id;
    if (!order.bsaleDocumentId) {
      this.logger.log(
        `[ESPEJO] Pedido ${orderId} sin documento BSale: espejo pendiente de emisión («${text.slice(0, 60)}»).`,
      );
      return;
    }

    if (!this.erp) {
      this.logger.warn(
        `[ESPEJO] Pedido ${orderId} con documento ${order.bsaleDocumentId} pero sin puerto ERP inyectado.`,
      );
      return;
    }

    const bsaleDocumentId = order.bsaleDocumentId;
    try {
      // Documento YA emitido → no editable: espejo al note del cliente.
      const result = await this.erp.addClientNote(order.customerDniRuc || '', text);
      await this.audit.write({
        userId: user?.id ?? null,
        actorRole: user?.role || 'Sistema',
        actionCode: 'OBSERVATION_MIRRORED_CLIENT',
        targetRef: orderId,
        payloadDiff: {
          text,
          bsaleDocumentId,
          clientId: result.clientId,
          // `note` resultante verbatim: es la prueba auditable del espejo.
          note: result.note,
        },
        ipAddress,
      });
      this.logger.log(
        `[ESPEJO] ✓ Observación espejada al cliente BSale ${result.clientId} (pedido ${orderId}).`,
      );
    } catch (err: any) {
      const error = String(err?.message || err);
      this.logger.error(
        `[ESPEJO] ✗ No se pudo espejar al cliente del pedido ${orderId}: ${error}. ` +
          'El guardado local NO se ve afectado.',
      );
      await this.audit.write({
        userId: user?.id ?? null,
        actorRole: user?.role || 'Sistema',
        actionCode: 'OBSERVATION_MIRROR_FAILED',
        targetRef: orderId,
        payloadDiff: { text, bsaleDocumentId, error },
        ipAddress,
      });
    }
  }

  /**
   * Historial fusionado y ordenado desc: creación de la orden, observaciones,
   * timeline courier del envío y entradas de audit_logs del pedido.
   */
  /** STUB TEMPORAL (RED) — la lectura desde BSale aún no está implementada. */
  async importFromBsale(
    orderId: string,
    user: AuthUser,
    ipAddress?: string,
  ): Promise<BsaleNoteImportResult> {
    const order = await this.journal.findOrderById(orderId);
    if (!order) {
      throw new NotFoundException(`Pedido ${orderId} no encontrado.`);
    }
    if (!this.erp) {
      throw this.bsaleReadGap('sin adaptador de BSale conectado en el servidor');
    }

    const documentId =
      Number(order.bsaleDocumentId) > 0 ? Number(order.bsaleDocumentId) : null;
    const dni = String(order.customerDniRuc ?? '').trim();
    const hasClient = validateCustomerDocument(dni).valid;
    if (!documentId && !hasClient) {
      throw new BadRequestException(
        'Este pedido no tiene documento ni cliente en BSale: no hay notas que leer.',
      );
    }

    // 1) LECTURAS — todo fresco desde BSale. Ante CUALQUIER fallo de lectura
    //    → estado de hueco honesto (502) y CERO filas nuevas: jamás se copia
    //    algo guardado/leído antes como si fuera una nota nueva.
    let comment: string | null = null;
    let attributes: Array<{ name?: string | null; value?: string | null }> = [];
    if (documentId) {
      try {
        const document = await this.erp.readDocumentObservations(documentId);
        comment = document?.comment ?? null;
        attributes = document?.attributes ?? [];
      } catch (err: any) {
        throw this.bsaleReadGap(`documento ${documentId}: ${String(err?.message || err)}`);
      }
    }

    let note: string | null = null;
    let clientId: number | null = null;
    if (hasClient) {
      try {
        const client = await this.erp.readClientNote(dni);
        note = client?.note ?? null;
        clientId = client?.clientId ?? null;
      } catch (err: any) {
        // Que el cliente aún no exista en BSale NO es un fallo de lectura.
        if (!String(err?.message || '').startsWith('CLIENT_NOT_FOUND')) {
          throw this.bsaleReadGap(`cliente ${dni}: ${String(err?.message || err)}`);
        }
      }
    }

    // 2) Candidatas LEÍDAS (comentario del documento · atributos OBSERVACIONES
    //    · líneas del note del cliente), contra las observaciones locales.
    const localRows: Array<{ text: string; authorName: string }> =
      (await this.journal.listAllObservations(orderId)) ?? [];
    const existingTexts = new Set(localRows.map((row) => String(row.text ?? '').trim()));

    const candidates: string[] = [];
    if (comment) candidates.push(comment);
    for (const attribute of attributes) {
      const name = String(attribute?.name ?? '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase();
      const value = String(attribute?.value ?? '').trim();
      // Solo el atributo de OBSERVACIONES es una nota: los demás (celular,
      // dirección, DNI…) son datos del pedido, no comentarios que importar.
      if (value && name.includes('OBSERVACION')) candidates.push(value);
    }
    if (note) {
      for (const line of note.split('\n')) {
        const text = line.trim();
        if (text) candidates.push(text);
      }
    }

    const isOwnEcho = (raw: string): boolean => {
      const candidate = raw.trim();
      if (!candidate) return true;
      const stripped = candidate.replace(/^\[FUSE \d{2}\/\d{2}\/\d{4}\]\s*/, '');
      // 1) Nuestras propias entradas espejadas: «[FUSE dd/mm/aaaa] texto».
      if (stripped !== candidate) return true;
      // 2) Texto idéntico a una observación ya registrada en FUSE.
      if (existingTexts.has(candidate) || existingTexts.has(stripped)) return true;
      // 3) El comment/atributo de CREACIÓN: «OBSERVACIONES: …» que FUSE armó
      //    con las observaciones locales (eco, no una nota de BSale).
      if (candidate.startsWith('OBSERVACIONES:')) {
        return localRows.some(
          (row) => String(row.text ?? '').trim() && candidate.includes(String(row.text).trim()),
        );
      }
      return false;
    };

    const imported: BsaleNoteImportResult['imported'] = [];
    let skipped = 0;
    const seen = new Set<string>();
    for (const raw of candidates) {
      const text = raw.trim();
      if (!text || seen.has(text)) {
        skipped++;
        continue;
      }
      seen.add(text);
      if (isOwnEcho(text)) {
        skipped++;
        continue;
      }
      const kind =
        classifyObservationKind(text) === 'UNIR_PEDIDOS' ? 'UNIR_PEDIDOS' : 'NOTA_BSALE';
      const created = await this.journal.createObservation({
        orderId,
        authorName: BSALE_OBSERVATION_AUTHOR,
        authorRole: 'BSale',
        text,
        kind,
      });
      imported.push({
        id: created.id,
        text: created.text,
        kind: created.kind,
        createdAt: created.createdAt,
      });
    }

    const sources = {
      documentComment: Boolean(comment),
      documentAttributes: (attributes ?? []).length > 0,
      clientNote: Boolean(note),
    };

    // 3) Auditoría de la importación (QUIÉN y CUÁNDO leyó de BSale).
    if (imported.length > 0) {
      await this.audit.write({
        userId: user?.id ?? null,
        actorRole: user?.role || 'Sistema',
        actionCode: 'OBSERVATION_IMPORTED_FROM_BSALE',
        targetRef: orderId,
        payloadDiff: {
          imported: imported.map((item) => item.text),
          skipped,
          documentId,
          clientId,
          sources,
          text: `Notas leídas de BSale: ${imported.length} nueva(s)`,
        },
        ipAddress,
      });
      this.logger.log(
        `[BSALE-LECTURA] ✓ ${imported.length} nota(s) importada(s) al pedido ${
          order.orderNumber || orderId
        } (${skipped} descartada(s) como eco/local).`,
      );
    } else {
      this.logger.log(
        `[BSALE-LECTURA] Pedido ${order.orderNumber || orderId}: sin notas nuevas en BSale (${
          skipped
        } descartada(s)).`,
      );
    }

    return { imported, skipped, sources, bsale: { documentId, clientId } };
  }

  /** Estado de hueco honesto: BSale no pudo leerse AHORA (nada se importa). */
  private bsaleReadGap(detail: string): HttpException {
    this.logger.error(`[BSALE-LECTURA] No se pudo leer BSale ahora → ${detail}`);
    return new HttpException('No se pudo leer BSale ahora', 502);
  }

  async history(orderId: string): Promise<HistoryEventDto[]> {
    const order = await this.journal.findOrderById(orderId);
    if (!order) {
      throw new NotFoundException(`Pedido ${orderId} no encontrado.`);
    }

    const [observations, auditRows, shipmentData] = await Promise.all([
      this.journal.listObservations(orderId),
      // Join con users (en el adaptador): el «quién» del historial es la
      // persona real de la sesión (fallback: el rol registrado, nunca el
      // código de acción).
      this.journal.listAuditTrail(orderId, HISTORY_PAGE_SIZE),
      this.shipments.listShipments(),
    ]);

    const events: HistoryEventDto[] = [];

    // 1. Creación de la orden en FUSE
    events.push({
      when: order.createdAt.toISOString(),
      what: 'Orden registrada en FUSE',
      who: 'Sistema',
      source: 'Sistema',
    });

    // 2. Observaciones reales del pedido (las importadas desde BSale se
    //    marcan con su origen: «Nota en BSale»)
    for (const obs of observations) {
      const fromBsale =
        obs.authorName === BSALE_OBSERVATION_AUTHOR || obs.kind === 'NOTA_BSALE';
      events.push({
        when: obs.createdAt.toISOString(),
        what: obs.text,
        who: obs.authorName,
        source: fromBsale ? 'BSale' : 'Usuario',
      });
    }

    // 3. Timeline del courier para el orderNumber de esta orden
    const shipment = (shipmentData?.items || []).find(
      (s: { orderNumber: string }) => s.orderNumber === order.orderNumber,
    );
    if (shipment?.timeline?.length) {
      for (const ev of shipment.timeline) {
        events.push({
          when: shipment.updatedAt,
          what: `${ev.title}${ev.detail ? ` — ${ev.detail}` : ''}`,
          who: shipment.carrier || 'Courier',
          source: 'Courier',
        });
      }
    }

    // 4. Auditoría real del pedido (audit_logs.targetRef = orderId)
    for (const row of auditRows) {
      const payload = (row.payloadDiff ?? {}) as Record<string, unknown>;
      events.push({
        when: row.createdAt.toISOString(),
        what: auditHistoryText(row.actionCode, payload),
        who: row.user?.fullName || row.actorRole || 'Sistema',
        source: 'Sistema',
      });
    }

    events.sort((a, b) => (a.when < b.when ? 1 : a.when > b.when ? -1 : 0));
    return events;
  }
}
