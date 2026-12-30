import { NotFoundException } from '@nestjs/common';
import {
  documentRefFacts,
  emptyToNull,
  inverseCourierCodes,
  mapCourierCodes,
  writeTypedState,
  TypedWriteDb,
  TypedWriteRequest,
} from '../../sales/application/dual-write-orders.service';

/**
 * Persistencia de las guías/emisiones.
 *
 * Fase 3 (T5/S2): las LECTURAS de courier/tier salen del modelo tipado
 * (`order_shipments.carrier` / `quote.bulto`) y se proyectan a la MISMA
 * forma. Fase 4 (contract §4.2): las ESCRITURAS son 100% tipadas — las 8
 * columnas del UPDATE retirado (`shipping_*`) son de la lista dropeada.
 * `loadPersistedGuideState` y `persistGuideRecord` conservan la referencia
 * del documento: primero `documentStorageKey` tipado y, para valores
 * históricos que solo viven en la columna vieja (DB-02), respaldo
 * best-effort `shipping_document_url` (ausente en un esquema post-DROP).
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
  /**
   * T60 (R2.14): runner de transacción del cliente RAÍZ. Ausente en los
   * dobles de test y en los handles de transacción (que ya están dentro de
   * una): en ambos casos la escritura corre directa, como siempre.
   */
  $transaction?<R>(fn: (tx: any) => Promise<R>): Promise<R>;
}

/**
 * T60 (R2.14) — `persistGuideRecord` (`guide-persistence.ts:289`) pasaba el
 * cliente RAÍZ en autocommit: el `SELECT … FOR UPDATE` de la relectura de
 * `writeTypedState` se liberaba al terminar el statement y el
 * read-modify-write tipado quedaba sin la protección de lost updates que
 * R2.14 estableció. Ahora corre dentro de UNA `$transaction` (mismo guard que
 * `runWithTransactionalAudit`): el bloqueo por pedido se retiene hasta el
 * commit. Sin `$transaction` (dobles de test / handle de tx) se ejecuta
 * directo — mismo comportamiento y mismos errores de siempre.
 */
async function writeTypedStateTx(
  prisma: PrismaLike,
  orderId: string,
  req: TypedWriteRequest,
): Promise<void> {
  if (typeof prisma.$transaction === 'function') {
    await prisma.$transaction((tx: any) =>
      writeTypedState(tx as unknown as TypedWriteDb, orderId, req),
    );
    return;
  }
  await writeTypedState(prisma as unknown as TypedWriteDb, orderId, req);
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
  const absent = { carrier: null, guideNumber: null, documentUrl: null, deliveryMode: null };
  try {
    const journal = await prisma.orderJournal.findFirst({
      where: { id: orderId },
      select: { salesId: true },
    });
    if (!journal) return absent;
    const typed = await prisma.order?.findUnique({
      where: { salesId: journal.salesId },
      select: {
        shipment: {
          select: { carrier: true, guideNumber: true, documentStorageKey: true, deliveryMode: true },
        },
      },
    });
    const shipment = typed?.shipment ?? null;
    return {
      carrier: shipment?.carrier ?? null,
      guideNumber: shipment?.guideNumber ?? null,
      documentUrl:
        shipment?.documentStorageKey ?? (await loadLegacyDocumentUrl(prisma, orderId)),
      deliveryMode: shipment?.deliveryMode ?? null,
    };
  } catch {
    return absent;
  }
}

/** DB-02: respaldo de la referencia documental histórica que solo vive en
 * `shipping_document_url` (data:/URL courier sin migrar). Best-effort: en un
 * esquema post-DROP la columna ya no existe y responde NULL. */
async function loadLegacyDocumentUrl(
  prisma: PrismaLike,
  orderId: string,
): Promise<string | null> {
  try {
    const rows: any[] = await prisma.$queryRaw`
      SELECT shipping_document_url
        FROM orders_journal
       WHERE id = ${orderId}::uuid
    `;
    return rows?.[0]?.shipping_document_url ?? null;
  } catch {
    return null;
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
 *
 * Fase 4/contract §4.2: la escritura y la lectura de vuelta son 100%
 * tipadas (las 8 columnas del UPDATE retirado son dropeadas); la forma
 * `GuidePersistenceRow` no cambia byte a byte, así que los consumidores
 * (emit-guide/register-guide) siguen igual.
 */
export async function persistGuideRecord(
  prisma: PrismaLike,
  record: GuideRecord,
): Promise<GuidePersistenceRow | null> {
  // §2.2: los códigos courier se consolidan igual que el mapa §4.2
  // (security/clave → courierVerificationCode/pickupPin según carrier).
  const codes = mapCourierCodes({
    shipping_security_code: record.securityCode ?? null,
    shipping_shalom_clave: record.shalomClave ?? null,
    shipping_carrier: record.carrier,
  } as any);
  const document = documentRefFacts(record.documentUrl);
  await writeTypedStateTx(prisma, record.orderId, {
    groups: ['carrier', 'guide', 'codes', 'document', 'emission'],
    values: {
      carrier: record.carrier,
      guideNumber: record.guideNumber,
      courierVerificationCode: codes.courierVerificationCode,
      pickupPin: codes.pickupPin,
      documentStorageKey: document.storageKey,
      documentSha256: document.sha256,
      courierOseId:
        record.oseId === null || record.oseId === undefined ? null : String(record.oseId),
      emissionSource: record.source,
      // `shipping_emitted_at = NOW()` de antes: instante de la emisión.
      emittedAt: new Date(),
    },
  });

  // Read-back tipado: el valor REAL persistido (mismo shape legado).
  const journal = await prisma.orderJournal.findFirst({
    where: { id: record.orderId },
    select: { salesId: true },
  });
  if (!journal) return null;
  const typed = await prisma.order?.findUnique({
    where: { salesId: journal.salesId },
    select: {
      shipment: {
        select: {
          carrier: true,
          guideNumber: true,
          courierVerificationCode: true,
          pickupPin: true,
          documentStorageKey: true,
          emittedAt: true,
          emissionSource: true,
          courierOseId: true,
        },
      },
    },
  });
  const shipment = typed?.shipment ?? null;
  const inverse = inverseCourierCodes(shipment);
  // Documento: primero el tipado; si la ruta intentó persistir algo que el
  // tipado no almacena (`data:` — invariante DB-02), el valor sigue vivo en
  // la columna legada (read-back honesto). Con `documentUrl` null (guía
  // distinta → limpiar) NO se cae al legado: jamás se sirve el PDF de otra
  // guía.
  const persistedDocument =
    shipment?.documentStorageKey ??
    (record.documentUrl ? await loadLegacyDocumentUrl(prisma, record.orderId) : null);
  return {
    shipping_carrier: shipment?.carrier ?? null,
    shipping_guide_number: shipment?.guideNumber ?? null,
    shipping_security_code: inverse.security,
    shipping_shalom_clave: inverse.clave,
    shipping_document_url: persistedDocument,
    shipping_emitted_at: shipment?.emittedAt ?? null,
    shipping_emission_source: shipment?.emissionSource ?? null,
    shipping_ose_id: shipment?.courierOseId ?? null,
  };
}
