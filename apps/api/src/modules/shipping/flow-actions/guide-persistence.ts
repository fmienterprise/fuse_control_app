import { NotFoundException } from '@nestjs/common';
import { writeTypedState, TypedWriteDb } from '../../sales/application/dual-write-orders.service';

/**
 * Persistencia de las columnas shipping_* de orders_journal.
 *
 * Fase 3 (T5/S2): las LECTURAS de courier/tier salen del modelo tipado
 * (`order_shipments.carrier` / `quote.bulto`) y se proyectan a la MISMA
 * forma. Dos lecturas permanecen en el legado a propósito:
 *  · `loadPersistedGuideState` — conserva `shipping_document_url`, que puede
 *    guardar `data:`/URL courier irrecoverables (DATA LOSS #1731; el modelo
 *    tipado solo tiene referencias `shipping-docs/`);
 *  · `persistGuideRecord` — lectura de vuelta INMEDIATAMENTE después del
 *    UPDATE en el mismo flujo, ANTES del espejo (mismo motivo que
 *    prepare/emit-guide). Las escrituras siguen en SQL plano hasta la Fase 4.
 * Solo se agregan columnas; no se modifica nada existente.
 */
export interface GuidePersistenceRow {
  shipping_carrier?: string | null;
  shipping_guide_number?: string | null;
  shipping_security_code?: string | null;
  shipping_shalom_clave?: string | null;
  shipping_document_url?: string | null;
  shipping_emitted_at?: Date | string | null;
  shipping_emission_source?: string | null;
  /** OSE id real devuelto por la courier (Shalom: envia_ya/service_order/save). */
  shipping_ose_id?: number | null;
}

export interface GuideRecord {
  orderId: string;
  carrier: 'shalom' | 'olva';
  guideNumber: string;
  securityCode?: string | null;
  /** Clave manual de 4 dígitos que el operador registra al emitir el envío en
   * Shalom (distinta del código de guía). La exige la courier para cerrar el
   * registro. Para Olva no existe (entrega a domicilio): siempre null. */
  shalomClave?: string | null;
  documentUrl?: string | null;
  /** 'courier_api' = emitida por la API real · 'manual_operator' = registrada a mano */
  source: 'courier_api' | 'manual_operator';
  /** OSE id real (para volver a pedir el rótulo/ticket con un token fresco). La columna es TEXT: se envía como texto (nunca como entero) para que el UPDATE no falle. */
  oseId?: number | null;
}

interface PrismaLike {
  orderJournal: {
    findMany(args: any): Promise<any[]>;
    findFirst?(args: any): Promise<any | null>;
    findUnique?(args: any): Promise<any | null>;
  };
  /** Fase 3: modelo tipado `orders` + satélite `order_shipments`. */
  order?: {
    findUnique?(args: any): Promise<any | null>;
    findMany?(args?: any): Promise<any[]>;
    update?(args: any): Promise<any>;
    upsert?(args: any): Promise<any>;
  };
  /** Fase 4: escritura tipada del espejo §4.2 (writeTypedState). */
  orderShipment?: {
    findUnique?(args: any): Promise<any | null>;
    update?(args: any): Promise<any>;
    upsert?(args: any): Promise<any>;
  };
  $executeRaw(...args: any[]): Promise<number>;
  $queryRaw(...args: any[]): Promise<any[]>;
  queryRaw?(...args: any[]): Promise<any[]>;
}

/**
 * Busca la orden primero en la ventana de 50 recientes (mismo orden que el
 * listado) y, si está en página 2+ (p. ej. tras ingesta multi-canal BSale),
 * hace fallback directo por `orderNumber` o `bsaleSerialNumber`.
 */
export async function findOrderInWindow(
  prisma: PrismaLike,
  orderNumber: string,
): Promise<{ order: any; idx: number }> {
  const orders = await prisma.orderJournal.findMany({
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  const idx = orders.findIndex(
    (o) => o.orderNumber === orderNumber || o.bsaleSerialNumber === orderNumber,
  );
  if (idx >= 0) {
    return { order: orders[idx], idx };
  }

  let found: any = null;
  if (typeof prisma.orderJournal.findFirst === 'function') {
    found = await prisma.orderJournal.findFirst({
      where: { orderNumber },
      orderBy: { createdAt: 'desc' },
    });
    if (!found) {
      found = await prisma.orderJournal.findFirst({
        where: { bsaleSerialNumber: orderNumber },
        orderBy: { createdAt: 'desc' },
      });
    }
  } else if (typeof prisma.orderJournal.findUnique === 'function') {
    found = await prisma.orderJournal.findUnique({
      where: { orderNumber },
    });
  }

  if (!found) {
    throw new NotFoundException(`Orden ${orderNumber} no encontrada en el journal de pedidos`);
  }
  return { order: found, idx: orders.length };
}

/**
 * Courier ya elegido/confirmado del pedido (Fase 3: `order_shipments.carrier`
 * del modelo tipado, cruzado por `salesId`). Es la fuente de verdad de la
 * resolución T19b de emit-guide/register-guide y se lee ANTES de cualquier
 * escritura del flujo (el espejo está sincronizado). Sin fila → null.
 */
export async function loadPersistedCarrier(
  prisma: PrismaLike,
  orderId: string,
): Promise<string | null> {
  try {
    const journal = await prisma.orderJournal.findFirst({
      where: { id: orderId },
      select: { salesId: true },
    });
    if (!journal) return null;
    const typed = await prisma.order?.findUnique({
      where: { salesId: journal.salesId },
      select: { shipment: { select: { carrier: true } } },
    });
    return typed?.shipment?.carrier ?? null;
  } catch {
    return null;
  }
}

/**
 * Estado REAL de la guía persistido (una sola lectura): courier, número de
 * guía y DOCUMENTO de la courier.
 *
 * Prevención de pérdida de datos (DATA LOSS #1731, 2026-11-24): el PDF que
 * Olva devuelve en la emisión es IRRECUPERABLE (no existe endpoint público
 * para re-descargarlo por número de guía — ver apps/api/docs/
 * olva-endpoints-evidencia.json), así que quien re-escribe la guía debe
 * conocer el documento antes de decidir si conservarlo o sustituirlo.
 */
export interface PersistedGuideState {
  carrier: string | null;
  guideNumber: string | null;
  documentUrl: string | null;
  /** Modalidad operativa persistida (shipping_override/courier_branch/…). */
  deliveryMode?: string | null;
}

export async function loadPersistedGuideState(
  prisma: PrismaLike,
  orderId: string,
): Promise<PersistedGuideState> {
  try {
    const rows: any[] = await prisma.$queryRaw`
      SELECT shipping_carrier, shipping_guide_number, shipping_document_url, delivery_mode
        FROM orders_journal
       WHERE id = ${orderId}::uuid
    `;
    const row = rows?.[0];
    return {
      carrier: row?.shipping_carrier ?? null,
      guideNumber: row?.shipping_guide_number ?? null,
      documentUrl: row?.shipping_document_url ?? null,
      deliveryMode: row?.delivery_mode ?? null,
    };
  } catch {
    return { carrier: null, guideNumber: null, documentUrl: null, deliveryMode: null };
  }
}

/**
 * Modalidad operativa persistida del pedido (delivery_mode). Fuente de verdad
 * para assignCarrier cuando el request no la trae: un RT (49/51) cambiado
 * operativamente a envío (shipping_override) ya no clasifica como recojo.
 * (Portado de main 91033bf; lectura TIPADA Fase 3 — order_shipments.deliveryMode
 * vía salesId, sin SQL crudo. Sin fila → null.)
 */
export async function loadPersistedDeliveryMode(
  prisma: PrismaLike,
  orderId: string,
): Promise<string | null> {
  try {
    const journal = await prisma.orderJournal.findFirst({
      where: { id: orderId },
      select: { salesId: true },
    });
    if (!journal) return null;
    const typed = await prisma.order?.findUnique({
      where: { salesId: journal.salesId },
      select: { shipment: { select: { deliveryMode: true } } },
    });
    return typed?.shipment?.deliveryMode ?? null;
  } catch {
    return null;
  }
}

/**
 * Tier de bulto COTIZADA del pedido (Fase 3: `order_shipments.quote.bulto`
 * del modelo tipado). «Caja XS» / «caja_m» / … Null cuando nunca se cotizó.
 * La emisión usa esa caja (bulto POR ENVÍO, T26); sin tier → el adaptador
 * cae en su constante actual. Se lee ANTES de cualquier escritura.
 */
export async function loadQuoteBulto(
  prisma: PrismaLike,
  orderId: string,
): Promise<string | null> {
  try {
    const journal = await prisma.orderJournal.findFirst({
      where: { id: orderId },
      select: { salesId: true },
    });
    if (!journal) return null;
    const typed = await prisma.order?.findUnique({
      where: { salesId: journal.salesId },
      select: { shipment: { select: { quote: true } } },
    });
    return typed?.shipment?.quote?.bulto ?? null;
  } catch {
    return null;
  }
}

/**
 * Escribe lo que devolvió la courier y lo LEE DE VUELTA para responder con
 * el valor realmente persistido (nunca con el eco del request).
 */
export async function persistGuideRecord(
  prisma: PrismaLike,
  record: GuideRecord,
): Promise<GuidePersistenceRow | null> {
  // Nota: `orders_journal.id` es uuid en Postgres — el parámetro se envía como
  // text, por eso se necesita el cast explícito (::uuid) en ambas consultas.
  await prisma.$executeRaw`
    UPDATE orders_journal
       SET shipping_carrier = ${record.carrier},
           shipping_guide_number = ${record.guideNumber},
           shipping_security_code = ${record.securityCode ?? null},
           shipping_shalom_clave = ${record.shalomClave ?? null},
           shipping_document_url = ${record.documentUrl ?? null},
           shipping_emitted_at = NOW(),
           shipping_emission_source = ${record.source},
           shipping_ose_id = ${
             record.oseId === null || record.oseId === undefined ? null : String(record.oseId)
           }
     WHERE id = ${record.orderId}::uuid
  `;
  // Fase 4: la MISMA guía en el modelo tipado (espejo §4.2); la lectura de
  // vuelta de abajo sigue en el legado (kept: shipping_document_url conserva
  // data:/URL courier que el tipado no almacena — DB-02).
  await writeTypedState(prisma as unknown as TypedWriteDb, record.orderId, {
    groups: ['carrier', 'guide', 'codes', 'document', 'emission'],
  });
  const rows = await prisma.$queryRaw`
    SELECT shipping_carrier, shipping_guide_number, shipping_security_code,
           shipping_shalom_clave, shipping_document_url, shipping_emitted_at,
           shipping_emission_source, shipping_ose_id
      FROM orders_journal
     WHERE id = ${record.orderId}::uuid
  `;
  return rows?.[0] ?? null;
}
